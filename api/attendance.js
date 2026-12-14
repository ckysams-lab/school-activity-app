const { db, createNotification } = require('../db/database');
const { sendJson, parseBody, requireAuth } = require('./helpers');

async function handleAttendanceRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/attendance/session/:sessionId — roster + attendance status for a session
  const sessionMatch = pathname.match(/^\/api\/attendance\/session\/(\d+)$/);
  if (sessionMatch && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const sessionId = Number(sessionMatch[1]);
    const session = db.prepare(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s
      JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `).get(sessionId);

    if (!session) return sendJson(res, 404, { error: '课次不存在' });

    const roster = db.prepare(`
      SELECT r.student_id, r.student_name, r.grade_class, r.parent_contact,
             ar.status AS attendance_status, ar.leave_reason, ar.updated_at
      FROM registrations r
      LEFT JOIN attendance_records ar
        ON ar.session_id = ? AND ar.student_id = r.student_id
      WHERE r.activity_id = ? AND r.status = 'approved'
      ORDER BY r.id ASC
    `).all(sessionId, session.activity_id);

    return sendJson(res, 200, { session, roster });
  }

  // POST /api/attendance/session/:sessionId — batch mark attendance (teacher/admin)
  if (sessionMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const sessionId = Number(sessionMatch[1]);
    const session = db.prepare(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `).get(sessionId);

    if (!session) return sendJson(res, 404, { error: '课次不存在' });
    if (user.role === 'teacher' && session.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能为自己负责的课程记录考勤' });
    }

    const body = await parseBody(req);
    const records = Array.isArray(body.records) ? body.records : [];
    const validStatuses = ['present', 'late', 'leave', 'absent'];

    const upsert = db.prepare(`
      INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      ON CONFLICT(session_id, student_id)
      DO UPDATE SET status = excluded.status, leave_reason = excluded.leave_reason,
                    marked_by = excluded.marked_by, updated_at = datetime('now', 'localtime')
    `);

    let saved = 0;
    for (const item of records) {
      if (!item.student_id || !validStatuses.includes(item.status)) continue;
      upsert.run(sessionId, session.activity_id, Number(item.student_id), item.status, (item.leave_reason || '').trim(), user.id);
      saved++;
      if (item.status === 'absent') {
        createNotification(
          Number(item.student_id),
          '课程缺勤提醒',
          `您在《${session.activity_title}》${session.session_date}（${session.topic}）中被记为缺勤，如有特殊情况请联系任课老师。`
        );
      }
    }

    return sendJson(res, 200, { ok: true, saved });
  }

  // POST /api/attendance/leave-request — student submits leave for a session
  if (pathname === '/api/attendance/leave-request' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['student']);
    if (!user) return;

    const body = await parseBody(req);
    const sessionId = Number(body.session_id);
    const leaveReason = (body.leave_reason || '').trim();
    if (!sessionId || !leaveReason) {
      return sendJson(res, 400, { error: '请选择课次并填写请假原因' });
    }

    const session = db.prepare(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `).get(sessionId);
    if (!session) return sendJson(res, 404, { error: '课次不存在' });

    const approved = db.prepare(`
      SELECT id FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status = 'approved'
    `).get(session.activity_id, user.id);
    if (!approved) {
      return sendJson(res, 403, { error: '仅已录取该课程的学生可提交请假申请' });
    }

    db.prepare(`
      INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by, updated_at)
      VALUES (?, ?, ?, 'leave', ?, ?, datetime('now', 'localtime'))
      ON CONFLICT(session_id, student_id)
      DO UPDATE SET status = 'leave', leave_reason = excluded.leave_reason, updated_at = datetime('now', 'localtime')
    `).run(sessionId, session.activity_id, user.id, `学生/家长请假：${leaveReason}`, user.id);

    createNotification(
      session.teacher_id,
      '学生请假通知',
      `${user.grade_class} ${user.name} 申请《${session.activity_title}》${session.session_date} 请假，原因：${leaveReason}`
    );

    return sendJson(res, 200, { ok: true });
  }

  // GET /api/attendance/summary — attendance stats per activity & student
  if (pathname === '/api/attendance/summary' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const activityId = urlObj.searchParams.get('activity_id');

    if (user.role === 'student') {
      const myRecords = db.prepare(`
        SELECT s.id AS session_id, s.activity_id, s.session_no, s.session_date, s.topic,
               a.title AS activity_title, a.schedule_text, a.location,
               ar.status AS attendance_status, ar.leave_reason
        FROM registrations r
        JOIN activities a ON a.id = r.activity_id
        JOIN class_sessions s ON s.activity_id = a.id
        LEFT JOIN attendance_records ar ON ar.session_id = s.id AND ar.student_id = r.student_id
        WHERE r.student_id = ? AND r.status = 'approved'
        ORDER BY s.session_date DESC, s.session_no DESC
      `).all(user.id);

      const marked = myRecords.filter((r) => r.attendance_status);
      const attended = marked.filter((r) => r.attendance_status === 'present' || r.attendance_status === 'late').length;
      const rate = marked.length ? Math.round((attended / marked.length) * 100) : 100;

      return sendJson(res, 200, { myRecords, stats: { totalMarked: marked.length, attended, rate } });
    }

    let sql = `
      SELECT r.activity_id, a.title AS activity_title, r.student_id, r.student_name, r.grade_class,
             COUNT(ar.id) AS total_marked,
             SUM(CASE WHEN ar.status = 'present' THEN 1 ELSE 0 END) AS present_cnt,
             SUM(CASE WHEN ar.status = 'late' THEN 1 ELSE 0 END) AS late_cnt,
             SUM(CASE WHEN ar.status = 'leave' THEN 1 ELSE 0 END) AS leave_cnt,
             SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent_cnt
      FROM registrations r
      JOIN activities a ON a.id = r.activity_id
      LEFT JOIN attendance_records ar ON ar.activity_id = r.activity_id AND ar.student_id = r.student_id
      WHERE r.status = 'approved'
    `;
    const params = [];
    if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }
    if (activityId) {
      sql += ' AND r.activity_id = ?';
      params.push(Number(activityId));
    }
    sql += ' GROUP BY r.activity_id, r.student_id ORDER BY r.activity_id ASC, r.student_name ASC';

    const rows = db.prepare(sql).all(...params).map((row) => {
      const attended = (row.present_cnt || 0) + (row.late_cnt || 0);
      const rate = row.total_marked > 0 ? Math.round((attended / row.total_marked) * 100) : null;
      return { ...row, attendance_rate: rate };
    });

    return sendJson(res, 200, { summary: rows });
  }

  return false;
}

module.exports = { handleAttendanceRoutes };

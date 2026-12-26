const { db, createNotification } = require('../../db/database');
const { STAFF_ROLES, sendJson, parseBody, requireAuth } = require('./helpers');

async function handleAttendanceRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/attendance/sheet/:activityId — 取得整門課的課次、錄取名單與全部考勤矩陣（用於列印 A4 課堂點名紙）
  const sheetMatch = pathname.match(/^\/api\/attendance\/sheet\/(\d+)$/);
  if (sheetMatch && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const activityId = Number(sheetMatch[1]);
    const activity = await db.get(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id
      WHERE a.id = ?
    `, [activityId]);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && Number(activity.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能列印自己負責課程的點名紙' });
    }

    const [sessions, roster, records] = await Promise.all([
      db.all('SELECT * FROM class_sessions WHERE activity_id = ? ORDER BY session_no ASC, session_date ASC', [activityId]),
      db.all(`
        SELECT student_id, student_name, grade_class, parent_contact
        FROM registrations
        WHERE activity_id = ? AND status = 'approved'
        ORDER BY grade_class ASC, student_name ASC
      `, [activityId]),
      db.all('SELECT session_id, student_id, status FROM attendance_records WHERE activity_id = ?', [activityId]),
    ]);

    return sendJson(res, 200, { activity, sessions, roster, records });
  }

  const sessionMatch = pathname.match(/^\/api\/attendance\/session\/(\d+)$/);
  if (sessionMatch && req.method === 'GET') {
    // 僅限管理員及該課程授課老師查閱點名名單（防止學生取得他班同學與家長聯絡電話）
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const sessionId = Number(sessionMatch[1]);
    const session = await db.get(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s
      JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `, [sessionId]);

    if (!session) return sendJson(res, 404, { error: '課次不存在' });
    if (user.role === 'teacher' && Number(session.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能查看自己負責課程的考勤名單' });
    }

    const roster = await db.all(`
      SELECT r.student_id, r.student_name, r.grade_class, r.parent_contact,
             ar.status AS attendance_status, ar.leave_reason, ar.updated_at
      FROM registrations r
      LEFT JOIN attendance_records ar
        ON ar.session_id = ? AND ar.student_id = r.student_id
      WHERE r.activity_id = ? AND r.status = 'approved'
      ORDER BY r.id ASC
    `, [sessionId, session.activity_id]);

    return sendJson(res, 200, { session, roster });
  }

  if (sessionMatch && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const sessionId = Number(sessionMatch[1]);
    const session = await db.get(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `, [sessionId]);

    if (!session) return sendJson(res, 404, { error: '課次不存在' });
    if (user.role === 'teacher' && Number(session.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能為自己負責的課程紀錄考勤' });
    }

    const body = await parseBody(req);
    const records = Array.isArray(body.records) ? body.records : [];
    const validStatuses = ['present', 'late', 'leave', 'absent'];
    const now = db.now();

    let saved = 0;
    for (const item of records) {
      if (!item.student_id || !validStatuses.includes(item.status)) continue;
      await db.run(`
        INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, student_id)
        DO UPDATE SET status = excluded.status, leave_reason = excluded.leave_reason,
                      marked_by = excluded.marked_by, updated_at = excluded.updated_at
      `, [sessionId, session.activity_id, Number(item.student_id), item.status, (item.leave_reason || '').trim(), user.id, now]);
      saved++;
      if (item.status === 'absent') {
        await createNotification(
          Number(item.student_id),
          '課程缺勤提醒',
          `您在《${session.activity_title}》${session.session_date}（${session.topic}）中被記為缺勤，如有特殊情況請聯絡任課老師。`
        );
      }
    }

    return sendJson(res, 200, { ok: true, saved });
  }

  if (pathname === '/api/attendance/leave-request' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ['student']);
    if (!user) return;

    const body = await parseBody(req);
    const sessionId = Number(body.session_id);
    const leaveReason = (body.leave_reason || '').trim();
    if (!sessionId || !leaveReason) {
      return sendJson(res, 400, { error: '請選擇課次並填寫請假原因' });
    }

    const session = await db.get(`
      SELECT s.*, a.title AS activity_title, a.teacher_id
      FROM class_sessions s JOIN activities a ON a.id = s.activity_id
      WHERE s.id = ?
    `, [sessionId]);
    if (!session) return sendJson(res, 404, { error: '課次不存在' });

    const approved = await db.get(`
      SELECT id FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status = 'approved'
    `, [session.activity_id, user.id]);
    if (!approved) {
      return sendJson(res, 403, { error: '僅已錄取該課程的學生可提交請假申請' });
    }

    await db.run(`
      INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by, updated_at)
      VALUES (?, ?, ?, 'leave', ?, ?, ?)
      ON CONFLICT(session_id, student_id)
      DO UPDATE SET status = 'leave', leave_reason = excluded.leave_reason, updated_at = excluded.updated_at
    `, [sessionId, session.activity_id, user.id, `學生／家長請假：${leaveReason}`, user.id, db.now()]);

    await createNotification(
      session.teacher_id,
      '學生請假通知',
      `${user.grade_class} ${user.name} 申請《${session.activity_title}》${session.session_date} 請假，原因：${leaveReason}`
    );

    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/attendance/summary' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;
    const activityId = urlObj.searchParams.get('activity_id');

    if (user.role === 'student') {
      const myRecords = await db.all(`
        SELECT s.id AS session_id, s.activity_id, s.session_no, s.session_date, s.topic,
               a.title AS activity_title, a.schedule_text, a.location,
               ar.status AS attendance_status, ar.leave_reason
        FROM registrations r
        JOIN activities a ON a.id = r.activity_id
        JOIN class_sessions s ON s.activity_id = a.id
        LEFT JOIN attendance_records ar ON ar.session_id = s.id AND ar.student_id = r.student_id
        WHERE r.student_id = ? AND r.status = 'approved'
        ORDER BY s.session_date DESC, s.session_no DESC
      `, [user.id]);

      const marked = myRecords.filter((r) => r.attendance_status);
      const attended = marked.filter((r) => r.attendance_status === 'present' || r.attendance_status === 'late').length;
      const rate = marked.length ? Math.round((attended / marked.length) * 100) : 100;

      return sendJson(res, 200, { myRecords, stats: { totalMarked: marked.length, attended, rate } });
    }

    let sql = `
      SELECT r.activity_id, a.title AS activity_title, r.student_id, r.student_name, r.grade_class,
             CAST(COUNT(ar.id) AS INTEGER) AS total_marked,
             CAST(COALESCE(SUM(CASE WHEN ar.status = 'present' THEN 1 ELSE 0 END), 0) AS INTEGER) AS present_cnt,
             CAST(COALESCE(SUM(CASE WHEN ar.status = 'late' THEN 1 ELSE 0 END), 0) AS INTEGER) AS late_cnt,
             CAST(COALESCE(SUM(CASE WHEN ar.status = 'leave' THEN 1 ELSE 0 END), 0) AS INTEGER) AS leave_cnt,
             CAST(COALESCE(SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END), 0) AS INTEGER) AS absent_cnt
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
    sql += ' GROUP BY r.activity_id, a.title, r.student_id, r.student_name, r.grade_class ORDER BY r.activity_id ASC, r.student_name ASC';

    const rows = (await db.all(sql, params)).map((row) => {
      const totalMarked = Number(row.total_marked) || 0;
      const presentCnt = Number(row.present_cnt) || 0;
      const lateCnt = Number(row.late_cnt) || 0;
      const leaveCnt = Number(row.leave_cnt) || 0;
      const absentCnt = Number(row.absent_cnt) || 0;
      const attended = presentCnt + lateCnt;
      const rate = totalMarked > 0 ? Math.round((attended / totalMarked) * 100) : null;
      return {
        ...row,
        total_marked: totalMarked,
        present_cnt: presentCnt,
        late_cnt: lateCnt,
        leave_cnt: leaveCnt,
        absent_cnt: absentCnt,
        attendance_rate: rate,
      };
    });

    return sendJson(res, 200, { summary: rows });
  }

  return false;
}

module.exports = { handleAttendanceRoutes };

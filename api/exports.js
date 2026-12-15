const { db } = require('../db/database');
const { sendJson, sendCsv, escapeCsvCell, requireAuth } = require('./helpers');
const { detectAllStudentClashes } = require('./schedule');

async function handleExportRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/reports/overview' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const teacherFilter = user.role === 'teacher' ? 'WHERE teacher_id = ?' : '';
    const params = user.role === 'teacher' ? [user.id] : [];

    const activities = db.prepare(`SELECT id, title, category, capacity, status FROM activities ${teacherFilter}`).all(...params);
    const actIds = activities.map((a) => a.id);
    const { clashPairs } = detectAllStudentClashes(db, user.role === 'teacher' ? user.id : null);

    if (actIds.length === 0) {
      return sendJson(res, 200, {
        kpis: {
          totalActivities: 0,
          openActivities: 0,
          approvedCount: 0,
          pendingCount: 0,
          waitlistedCount: 0,
          overallAttendanceRate: 100,
          openFollowups: 0,
          clashCount: 0,
        },
        activityBreakdown: [],
        clashPairs: [],
      });
    }

    const placeholders = actIds.map(() => '?').join(',');
    const regStats = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved_cnt,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
        SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted_cnt
      FROM registrations WHERE activity_id IN (${placeholders})
    `).get(...actIds);

    const attStats = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END) AS attended
      FROM attendance_records WHERE activity_id IN (${placeholders})
    `).get(...actIds);

    const openFollowups = db.prepare(`
      SELECT COUNT(*) AS cnt FROM followups WHERE activity_id IN (${placeholders}) AND status = 'open'
    `).get(...actIds).cnt;

    const breakdown = db.prepare(`
      SELECT a.id, a.title, a.category, a.schedule_text, a.capacity, a.status, u.name AS teacher_name,
        (SELECT COUNT(*) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'approved') AS approved_count,
        (SELECT COUNT(*) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'pending') AS pending_count,
        (SELECT COUNT(*) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'waitlisted') AS waitlisted_count,
        (SELECT COUNT(*) FROM class_sessions cs WHERE cs.activity_id = a.id) AS session_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.activity_id = a.id) AS att_total,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.activity_id = a.id AND ar.status IN ('present', 'late')) AS att_attended
      FROM activities a
      JOIN users u ON u.id = a.teacher_id
      WHERE a.id IN (${placeholders})
      ORDER BY a.id DESC
    `).all(...actIds).map((row) => ({
      ...row,
      attendance_rate: row.att_total > 0 ? Math.round((row.att_attended / row.att_total) * 100) : null,
    }));

    return sendJson(res, 200, {
      kpis: {
        totalActivities: activities.length,
        openActivities: activities.filter((a) => a.status === 'open').length,
        approvedCount: regStats.approved_cnt || 0,
        pendingCount: regStats.pending_cnt || 0,
        waitlistedCount: regStats.waitlisted_cnt || 0,
        overallAttendanceRate: attStats.total > 0 ? Math.round((attStats.attended / attStats.total) * 100) : 100,
        openFollowups,
        clashCount: clashPairs.length,
      },
      activityBreakdown: breakdown,
      clashPairs,
    });
  }

  if (pathname === '/api/exports/registrations.csv' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const activityId = urlObj.searchParams.get('activity_id');
    let sql = `
      SELECT r.id AS registration_id, a.title AS activity_title, a.category, a.schedule_text, t.name AS teacher_name,
             r.student_name, r.grade_class, r.parent_contact, r.status,
             r.note, r.review_comment, r.created_at
      FROM registrations r
      JOIN activities a ON a.id = r.activity_id
      JOIN users t ON t.id = a.teacher_id
      WHERE 1=1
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
    sql += ' ORDER BY a.id ASC, r.created_at ASC';

    const statusMap = {
      approved: '已錄取',
      pending: '待審核',
      waitlisted: '候補中',
      rejected: '未通過',
      cancelled: '已取消',
    };

    const { clashesByRegId } = detectAllStudentClashes(db);
    const rows = db.prepare(sql).all(...params);
    const headers = ['活動課程', '類別', '上課時間', '負責老師', '學生姓名', '年級班別', '家長聯絡方式', '報名狀態', '時間衝突（撞堂）', '報名備註', '審核說明', '報名時間'];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      const clashes = clashesByRegId.get(r.registration_id) || [];
      const clashDesc = clashes.length > 0
        ? `撞堂：${clashes.map((c) => c.activity_title).join(' / ')}`
        : '無';
      lines.push([
        r.activity_title,
        r.category,
        r.schedule_text,
        r.teacher_name,
        r.student_name,
        r.grade_class,
        r.parent_contact,
        statusMap[r.status] || r.status,
        clashDesc,
        r.note,
        r.review_comment,
        r.created_at,
      ].map(escapeCsvCell).join(','));
    }

    return sendCsv(res, '學校活動課程報名名單.csv', lines.join('\r\n'));
  }

  if (pathname === '/api/exports/attendance.csv' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const activityId = urlObj.searchParams.get('activity_id');
    let sql = `
      SELECT a.title AS activity_title, s.session_no, s.session_date, s.topic,
             u.name AS student_name, u.grade_class, ar.status, ar.leave_reason, ar.updated_at
      FROM attendance_records ar
      JOIN class_sessions s ON s.id = ar.session_id
      JOIN activities a ON a.id = ar.activity_id
      JOIN users u ON u.id = ar.student_id
      WHERE 1=1
    `;
    const params = [];
    if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }
    if (activityId) {
      sql += ' AND ar.activity_id = ?';
      params.push(Number(activityId));
    }
    sql += ' ORDER BY a.id ASC, s.session_no ASC, u.name ASC';

    const statusMap = { present: '出席', late: '遲到', leave: '請假', absent: '缺席' };
    const rows = db.prepare(sql).all(...params);
    const headers = ['活動課程', '課次', '上課日期', '課程主題', '學生姓名', '年級班別', '考勤狀態', '請假／備註說明', '紀錄時間'];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.activity_title,
        `第${r.session_no}課`,
        r.session_date,
        r.topic,
        r.student_name,
        r.grade_class,
        statusMap[r.status] || r.status,
        r.leave_reason,
        r.updated_at,
      ].map(escapeCsvCell).join(','));
    }

    return sendCsv(res, '學校活動課程考勤紀錄.csv', lines.join('\r\n'));
  }

  return false;
}

module.exports = { handleExportRoutes };

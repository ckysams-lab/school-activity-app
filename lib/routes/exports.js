const { db } = require('../../db/database');
const { STAFF_ROLES, sendJson, sendCsv, escapeCsvCell, requireAuth } = require('./helpers');
const { detectAllStudentClashes } = require('./schedule');

async function handleExportRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/reports/overview' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    const teacherFilter = user.role === 'teacher' ? 'WHERE teacher_id = ?' : '';
    const params = user.role === 'teacher' ? [user.id] : [];

    const activities = await db.all(`SELECT id, title, category, capacity, status FROM activities ${teacherFilter}`, params);
    const actIds = activities.map((a) => a.id);
    const { clashPairs } = await detectAllStudentClashes(db, user.role === 'teacher' ? user.id : null);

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
    const [regStats, attStats, openFuRow, breakdownRows] = await Promise.all([
      db.get(`
        SELECT
          CAST(COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS INTEGER) AS approved_cnt,
          CAST(COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS INTEGER) AS pending_cnt,
          CAST(COALESCE(SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END), 0) AS INTEGER) AS waitlisted_cnt
        FROM registrations WHERE activity_id IN (${placeholders})
      `, actIds),
      db.get(`
        SELECT
          CAST(COUNT(*) AS INTEGER) AS total,
          CAST(COALESCE(SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END), 0) AS INTEGER) AS attended
        FROM attendance_records WHERE activity_id IN (${placeholders})
      `, actIds),
      db.get(`
        SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM followups WHERE activity_id IN (${placeholders}) AND status = 'open'
      `, actIds),
      db.all(`
        SELECT a.id, a.title, a.category, a.schedule_text, a.capacity, a.status, u.name AS teacher_name,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'approved') AS approved_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'pending') AS pending_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM registrations r WHERE r.activity_id = a.id AND r.status = 'waitlisted') AS waitlisted_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM class_sessions cs WHERE cs.activity_id = a.id) AS session_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.activity_id = a.id) AS att_total,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.activity_id = a.id AND ar.status IN ('present', 'late')) AS att_attended
        FROM activities a
        JOIN users u ON u.id = a.teacher_id
        WHERE a.id IN (${placeholders})
        ORDER BY a.id DESC
      `, actIds),
    ]);

    const breakdown = breakdownRows.map((row) => ({
      ...row,
      approved_count: Number(row.approved_count) || 0,
      pending_count: Number(row.pending_count) || 0,
      waitlisted_count: Number(row.waitlisted_count) || 0,
      session_count: Number(row.session_count) || 0,
      att_total: Number(row.att_total) || 0,
      att_attended: Number(row.att_attended) || 0,
      attendance_rate: Number(row.att_total) > 0 ? Math.round((Number(row.att_attended) / Number(row.att_total)) * 100) : null,
    }));

    const attTotal = Number(attStats?.total || 0);
    const attAttended = Number(attStats?.attended || 0);

    return sendJson(res, 200, {
      kpis: {
        totalActivities: activities.length,
        openActivities: activities.filter((a) => a.status === 'open').length,
        approvedCount: Number(regStats?.approved_cnt || 0),
        pendingCount: Number(regStats?.pending_cnt || 0),
        waitlistedCount: Number(regStats?.waitlisted_cnt || 0),
        overallAttendanceRate: attTotal > 0 ? Math.round((attAttended / attTotal) * 100) : 100,
        openFollowups: Number(openFuRow?.cnt || 0),
        clashCount: clashPairs.length,
      },
      activityBreakdown: breakdown,
      clashPairs,
    });
  }

  if (pathname === '/api/exports/registrations.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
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

    const [{ clashesByRegId }, rows] = await Promise.all([
      detectAllStudentClashes(db),
      db.all(sql, params),
    ]);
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
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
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
    const rows = await db.all(sql, params);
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

  // GET /api/exports/class-roster.csv — 按「班別」排序匯出各班錄取結果總表（方便交給班主任或上載 eClass）
  if (pathname === '/api/exports/class-roster.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    let sql = `
      SELECT r.grade_class, r.student_name, r.parent_contact,
             a.title AS activity_title, a.category, a.schedule_text, a.location,
             a.day_of_week, a.start_time, t.name AS teacher_name
      FROM registrations r
      JOIN activities a ON a.id = r.activity_id
      JOIN users t ON t.id = a.teacher_id
      WHERE r.status = 'approved'
    `;
    const params = [];
    if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }
    sql += ' ORDER BY r.grade_class ASC, r.student_name ASC, a.day_of_week ASC, a.start_time ASC';

    const rows = await db.all(sql, params);
    const headers = ['班別', '學生姓名', '家長聯絡電話', '已錄取活動課程', '類別', '上課時間', '上課地點', '負責老師'];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.grade_class || '未填班別',
        r.student_name,
        r.parent_contact,
        r.activity_title,
        r.category,
        r.schedule_text,
        r.location,
        r.teacher_name,
      ].map(escapeCsvCell).join(','));
    }

    return sendCsv(res, '各班活動錄取名單總表.csv', lines.join('\r\n'));
  }

  return false;
}

module.exports = { handleExportRoutes };

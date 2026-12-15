const { db } = require('../db/database');
const { sendJson, parseBody, requireAuth } = require('./helpers');
const { formatScheduleText, findStudentClashesForActivity } = require('./schedule');

function enrichActivity(row, currentUserId) {
  const counts = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved_count,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
      SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted_count
    FROM registrations
    WHERE activity_id = ?
  `).get(row.id);

  const sessionCount = db.prepare('SELECT COUNT(*) AS cnt FROM class_sessions WHERE activity_id = ?').get(row.id).cnt;

  let myRegistration = null;
  let myClashes = [];
  if (currentUserId) {
    myRegistration = db.prepare(`
      SELECT id, status, review_comment, created_at
      FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status != 'cancelled'
      ORDER BY id DESC LIMIT 1
    `).get(row.id, currentUserId) || null;

    myClashes = findStudentClashesForActivity(db, currentUserId, row);
  }

  return {
    ...row,
    approved_count: counts.approved_count || 0,
    pending_count: counts.pending_count || 0,
    waitlisted_count: counts.waitlisted_count || 0,
    remaining_spots: Math.max(0, row.capacity - (counts.approved_count || 0)),
    session_count: sessionCount,
    my_registration: myRegistration,
    my_clashes: myClashes,
  };
}

async function handleActivityRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/activities' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;

    const category = urlObj.searchParams.get('category') || '';
    const keyword = (urlObj.searchParams.get('q') || '').trim();
    const mineOnly = urlObj.searchParams.get('mine') === '1';

    let sql = `
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a
      JOIN users u ON u.id = a.teacher_id
      WHERE 1=1
    `;
    const params = [];

    if (category && category !== 'all') {
      sql += ' AND a.category = ?';
      params.push(category);
    }
    if (keyword) {
      sql += ' AND (a.title LIKE ? OR a.description LIKE ? OR u.name LIKE ?)';
      const like = `%${keyword}%`;
      params.push(like, like, like);
    }
    if (mineOnly && user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }
    sql += ' ORDER BY a.id DESC';

    const rows = db.prepare(sql).all(...params);
    const activities = rows.map((r) => enrichActivity(r, user.role === 'student' ? user.id : null));
    return sendJson(res, 200, { activities });
  }

  if (pathname === '/api/activities' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const body = await parseBody(req);
    const title = (body.title || '').trim();
    const category = (body.category || '社團拓展').trim();
    const description = (body.description || '').trim();
    const teacher_id = user.role === 'teacher' ? user.id : Number(body.teacher_id || user.id);
    const location = (body.location || '').trim();
    const day_of_week = body.day_of_week ? Number(body.day_of_week) : null;
    const start_time = (body.start_time || '').trim();
    const end_time = (body.end_time || '').trim();
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text || '').trim());
    const start_date = (body.start_date || '').trim();
    const end_date = (body.end_date || '').trim();
    const capacity = Math.max(1, Number(body.capacity) || 20);
    const require_approval = body.require_approval ? 1 : 0;

    if (!title) {
      return sendJson(res, 400, { error: '請輸入活動課程名稱' });
    }
    if (start_time && end_time && start_time >= end_time) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    const result = db.prepare(`
      INSERT INTO activities (
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, require_approval, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `).run(
      title, category, description, teacher_id, location, schedule_text,
      day_of_week, start_time, end_time,
      start_date, end_date, capacity, require_approval, user.id
    );

    const newId = Number(result.lastInsertRowid);
    if (start_date) {
      db.prepare(`
        INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
        VALUES (?, 1, ?, '第1課：開班導學與基礎入門')
      `).run(newId, start_date);
    }

    const created = db.prepare(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `).get(newId);

    return sendJson(res, 201, { activity: enrichActivity(created, null) });
  }

  const actMatch = pathname.match(/^\/api\/activities\/(\d+)$/);
  if (actMatch && req.method === 'PUT') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const id = Number(actMatch[1]);
    const existing = db.prepare('SELECT * FROM activities WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && existing.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能編輯自己負責的活動課程' });
    }

    const body = await parseBody(req);
    const title = (body.title ?? existing.title).trim();
    const category = (body.category ?? existing.category).trim();
    const description = (body.description ?? existing.description).trim();
    const teacher_id = user.role === 'admin' && body.teacher_id ? Number(body.teacher_id) : existing.teacher_id;
    const location = (body.location ?? existing.location).trim();
    const day_of_week = body.day_of_week !== undefined ? (body.day_of_week ? Number(body.day_of_week) : null) : existing.day_of_week;
    const start_time = (body.start_time ?? existing.start_time ?? '').trim();
    const end_time = (body.end_time ?? existing.end_time ?? '').trim();
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text ?? existing.schedule_text).trim());
    const start_date = (body.start_date ?? existing.start_date).trim();
    const end_date = (body.end_date ?? existing.end_date).trim();
    const capacity = body.capacity !== undefined ? Math.max(1, Number(body.capacity)) : existing.capacity;
    const require_approval = body.require_approval !== undefined ? (body.require_approval ? 1 : 0) : existing.require_approval;
    const status = ['open', 'closed', 'completed'].includes(body.status) ? body.status : existing.status;

    if (start_time && end_time && start_time >= end_time) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    db.prepare(`
      UPDATE activities
      SET title = ?, category = ?, description = ?, teacher_id = ?, location = ?,
          schedule_text = ?, day_of_week = ?, start_time = ?, end_time = ?,
          start_date = ?, end_date = ?, capacity = ?,
          require_approval = ?, status = ?
      WHERE id = ?
    `).run(
      title, category, description, teacher_id, location,
      schedule_text, day_of_week, start_time, end_time,
      start_date, end_date, capacity, require_approval, status, id
    );

    const updated = db.prepare(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `).get(id);
    return sendJson(res, 200, { activity: enrichActivity(updated, null) });
  }

  if (actMatch && req.method === 'DELETE') {
    const user = requireAuth(req, res, urlObj, ['admin']);
    if (!user) return;
    const id = Number(actMatch[1]);
    db.prepare('DELETE FROM activities WHERE id = ?').run(id);
    return sendJson(res, 200, { ok: true });
  }

  const sessMatch = pathname.match(/^\/api\/activities\/(\d+)\/sessions$/);
  if (sessMatch && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const sessions = db.prepare(`
      SELECT s.*,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'present') AS present_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'late') AS late_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'leave') AS leave_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'absent') AS absent_count
      FROM class_sessions s
      WHERE s.activity_id = ?
      ORDER BY s.session_no ASC, s.session_date ASC
    `).all(activityId);
    return sendJson(res, 200, { sessions });
  }

  if (sessMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && activity.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能為自己負責的課程新增課次' });
    }

    const body = await parseBody(req);
    const session_date = (body.session_date || '').trim();
    const topic = (body.topic || '').trim();
    if (!session_date) return sendJson(res, 400, { error: '請選擇上課日期' });

    const maxNo = db.prepare('SELECT COALESCE(MAX(session_no), 0) AS m FROM class_sessions WHERE activity_id = ?').get(activityId).m;
    const nextNo = Number(body.session_no) || maxNo + 1;

    const result = db.prepare(`
      INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
      VALUES (?, ?, ?, ?)
    `).run(activityId, nextNo, session_date, topic || `第${nextNo}課`);

    const created = db.prepare('SELECT * FROM class_sessions WHERE id = ?').get(Number(result.lastInsertRowid));
    return sendJson(res, 201, { session: created });
  }

  return false;
}

module.exports = { handleActivityRoutes };

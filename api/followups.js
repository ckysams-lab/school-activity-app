const { db, createNotification } = require('../db/database');
const { sendJson, parseBody, requireAuth } = require('./helpers');

async function handleFollowupRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/followups
  if (pathname === '/api/followups' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;

    const activityId = urlObj.searchParams.get('activity_id');

    let sql = `
      SELECT f.*, a.title AS activity_title,
             au.name AS author_name,
             st.name AS student_name, st.grade_class AS student_grade_class
      FROM followups f
      JOIN activities a ON a.id = f.activity_id
      JOIN users au ON au.id = f.author_id
      LEFT JOIN users st ON st.id = f.student_id
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'student') {
      // Students see whole-class follow-ups for their approved activities OR personal follow-ups for them
      sql += `
        AND f.activity_id IN (
          SELECT activity_id FROM registrations WHERE student_id = ? AND status = 'approved'
        )
        AND (f.student_id IS NULL OR f.student_id = ?)
      `;
      params.push(user.id, user.id);
    } else if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }

    if (activityId) {
      sql += ' AND f.activity_id = ?';
      params.push(Number(activityId));
    }

    sql += " ORDER BY CASE f.status WHEN 'open' THEN 1 ELSE 2 END, f.created_at DESC";
    const followups = db.prepare(sql).all(...params);
    return sendJson(res, 200, { followups });
  }

  // POST /api/followups (teacher/admin creates follow-up record & optional notification)
  if (pathname === '/api/followups' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const body = await parseBody(req);
    const activity_id = Number(body.activity_id);
    const student_id = body.student_id ? Number(body.student_id) : null;
    const followup_type = ['progress', 'homework', 'parent_contact', 'reminder'].includes(body.followup_type)
      ? body.followup_type
      : 'progress';
    const title = (body.title || '').trim();
    const content = (body.content || '').trim();
    const due_date = (body.due_date || '').trim();
    const notify_students = body.notify_students !== false;

    if (!activity_id || !title || !content) {
      return sendJson(res, 400, { error: '请选择课程并填写跟进标题与具体内容' });
    }

    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activity_id);
    if (!activity) return sendJson(res, 404, { error: '活动课程不存在' });
    if (user.role === 'teacher' && activity.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能为自己负责的课程添加跟进记录' });
    }

    const result = db.prepare(`
      INSERT INTO followups (activity_id, student_id, author_id, followup_type, title, content, status, due_date)
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
    `).run(activity_id, student_id, user.id, followup_type, title, content, due_date);

    if (notify_students) {
      if (student_id) {
        createNotification(
          student_id,
          `课程跟进通知：${title}`,
          `《${activity.title}》${user.name} 发布了个人跟进：${content}`
        );
      } else {
        const enrolled = db.prepare(
          "SELECT student_id FROM registrations WHERE activity_id = ? AND status = 'approved'"
        ).all(activity_id);
        for (const row of enrolled) {
          createNotification(
            row.student_id,
            `班级通知：${title}`,
            `《${activity.title}》${user.name}：${content}`
          );
        }
      }
    }

    const created = db.prepare('SELECT * FROM followups WHERE id = ?').get(Number(result.lastInsertRowid));
    return sendJson(res, 201, { followup: created });
  }

  // PATCH /api/followups/:id/toggle
  const toggleMatch = pathname.match(/^\/api\/followups\/(\d+)\/toggle$/);
  if (toggleMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const id = Number(toggleMatch[1]);
    const existing = db.prepare(`
      SELECT f.*, a.teacher_id FROM followups f JOIN activities a ON a.id = f.activity_id WHERE f.id = ?
    `).get(id);
    if (!existing) return sendJson(res, 404, { error: '跟进记录不存在' });
    if (user.role === 'teacher' && existing.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '无权修改此跟进记录' });
    }
    const nextStatus = existing.status === 'open' ? 'done' : 'open';
    db.prepare('UPDATE followups SET status = ? WHERE id = ?').run(nextStatus, id);
    return sendJson(res, 200, { ok: true, status: nextStatus });
  }

  // GET /api/notifications
  if (pathname === '/api/notifications' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const notifications = db.prepare(`
      SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50
    `).all(user.id);
    return sendJson(res, 200, { notifications });
  }

  // POST /api/notifications/read-all
  if (pathname === '/api/notifications/read-all' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(user.id);
    return sendJson(res, 200, { ok: true });
  }

  return false;
}

module.exports = { handleFollowupRoutes };

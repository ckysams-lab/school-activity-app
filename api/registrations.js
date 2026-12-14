const { db, createNotification } = require('../db/database');
const { sendJson, parseBody, requireAuth } = require('./helpers');

function promoteNextWaitlisted(activityId) {
  const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
  if (!activity) return null;

  const approvedCount = db.prepare(
    "SELECT COUNT(*) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'"
  ).get(activityId).cnt;

  if (approvedCount >= activity.capacity) return null;

  const nextWait = db.prepare(`
    SELECT * FROM registrations
    WHERE activity_id = ? AND status = 'waitlisted'
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  `).get(activityId);

  if (!nextWait) return null;

  const targetStatus = activity.require_approval ? 'pending' : 'approved';
  const comment = activity.require_approval
    ? '名额空出，已从候补自动递补至待审核队列'
    : '名额空出，已从候补自动递补并通过报名';

  db.prepare(`
    UPDATE registrations
    SET status = ?, review_comment = ?, reviewed_at = CASE WHEN ? = 'approved' THEN datetime('now', 'localtime') ELSE reviewed_at END
    WHERE id = ?
  `).run(targetStatus, comment, targetStatus, nextWait.id);

  createNotification(
    nextWait.student_id,
    '候补自动递补通知',
    `《${activity.title}》出现空余名额，您已从候补名单自动递补，当前状态：${targetStatus === 'approved' ? '已正式录取' : '待老师审核'}。`
  );

  if (targetStatus === 'pending') {
    createNotification(
      activity.teacher_id,
      '候补递补待审核',
      `《${activity.title}》候补学生 ${nextWait.student_name} 已自动递补进入待审核列表，请及时处理。`
    );
  }

  return { registrationId: nextWait.id, studentName: nextWait.student_name, newStatus: targetStatus };
}

async function handleRegistrationRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/registrations
  if (pathname === '/api/registrations' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;

    const activityId = urlObj.searchParams.get('activity_id');
    const status = urlObj.searchParams.get('status');

    let sql = `
      SELECT r.*, a.title AS activity_title, a.category AS activity_category,
             a.schedule_text, a.location, a.capacity, a.require_approval,
             t.name AS teacher_name,
             rv.name AS reviewer_name
      FROM registrations r
      JOIN activities a ON a.id = r.activity_id
      JOIN users t ON t.id = a.teacher_id
      LEFT JOIN users rv ON rv.id = r.reviewed_by
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'student') {
      sql += ' AND r.student_id = ?';
      params.push(user.id);
    } else if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }

    if (activityId) {
      sql += ' AND r.activity_id = ?';
      params.push(Number(activityId));
    }
    if (status && status !== 'all') {
      sql += ' AND r.status = ?';
      params.push(status);
    }

    sql += `
      ORDER BY CASE r.status
        WHEN 'pending' THEN 1
        WHEN 'waitlisted' THEN 2
        WHEN 'approved' THEN 3
        WHEN 'rejected' THEN 4
        ELSE 5
      END, r.created_at ASC
    `;

    const rows = db.prepare(sql).all(...params);

    // Compute waitlist rank for waitlisted rows
    const waitlistRanks = new Map();
    const allWaitlisted = db.prepare(`
      SELECT id, activity_id FROM registrations
      WHERE status = 'waitlisted'
      ORDER BY activity_id ASC, created_at ASC, id ASC
    `).all();
    const perActCounter = {};
    for (const w of allWaitlisted) {
      perActCounter[w.activity_id] = (perActCounter[w.activity_id] || 0) + 1;
      waitlistRanks.set(w.id, perActCounter[w.activity_id]);
    }

    const registrations = rows.map((r) => ({
      ...r,
      waitlist_rank: r.status === 'waitlisted' ? waitlistRanks.get(r.id) || null : null,
    }));

    return sendJson(res, 200, { registrations });
  }

  // POST /api/registrations (student registers for an activity)
  if (pathname === '/api/registrations' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['student', 'admin']);
    if (!user) return;

    const body = await parseBody(req);
    const activity_id = Number(body.activity_id);
    const student_id = user.role === 'student' ? user.id : Number(body.student_id || user.id);
    const student_name = (body.student_name || user.name).trim();
    const grade_class = (body.grade_class || user.grade_class || '').trim();
    const parent_contact = (body.parent_contact || user.phone || '').trim();
    const note = (body.note || '').trim();

    if (!activity_id || !student_name) {
      return sendJson(res, 400, { error: '请选择活动课程并填写学生姓名' });
    }

    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activity_id);
    if (!activity) return sendJson(res, 404, { error: '活动课程不存在' });
    if (activity.status !== 'open') {
      return sendJson(res, 400, { error: '该活动当前未开放报名' });
    }

    const existing = db.prepare(`
      SELECT id, status FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status IN ('pending', 'approved', 'waitlisted')
    `).get(activity_id, student_id);

    if (existing) {
      return sendJson(res, 409, { error: '您已报名该课程，无需重复提交' });
    }

    const approvedCount = db.prepare(
      "SELECT COUNT(*) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'"
    ).get(activity_id).cnt;

    let initialStatus;
    let reviewComment = '';
    if (approvedCount >= activity.capacity) {
      initialStatus = 'waitlisted';
      reviewComment = '名额已满，系统自动排入候补队列';
    } else if (activity.require_approval) {
      initialStatus = 'pending';
    } else {
      initialStatus = 'approved';
      reviewComment = '免审核自动录取';
    }

    const result = db.prepare(`
      INSERT INTO registrations (
        activity_id, student_id, student_name, grade_class, parent_contact,
        note, status, review_comment, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'approved' THEN datetime('now', 'localtime') ELSE NULL END)
    `).run(
      activity_id, student_id, student_name, grade_class, parent_contact,
      note, initialStatus, reviewComment, initialStatus
    );

    if (initialStatus === 'approved') {
      createNotification(
        student_id,
        '报名成功通知',
        `您已成功报名《${activity.title}》（${activity.schedule_text}，${activity.location}）。`
      );
    } else if (initialStatus === 'waitlisted') {
      createNotification(
        student_id,
        '已进入候补队列',
        `《${activity.title}》当前名额已满，您已进入候补队列，若有名额空出将自动为您递补。`
      );
    } else {
      createNotification(
        activity.teacher_id,
        '收到新的课程报名申请',
        `${grade_class} ${student_name} 报名了《${activity.title}》，请前往报名管理页面审核。`
      );
    }

    const created = db.prepare('SELECT * FROM registrations WHERE id = ?').get(Number(result.lastInsertRowid));
    return sendJson(res, 201, { registration: created, status: initialStatus });
  }

  // POST /api/registrations/:id/review (teacher or admin approves/rejects/waitlists)
  const reviewMatch = pathname.match(/^\/api\/registrations\/(\d+)\/review$/);
  if (reviewMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const regId = Number(reviewMatch[1]);
    const reg = db.prepare(`
      SELECT r.*, a.title AS activity_title, a.teacher_id, a.capacity
      FROM registrations r JOIN activities a ON a.id = r.activity_id
      WHERE r.id = ?
    `).get(regId);

    if (!reg) return sendJson(res, 404, { error: '报名记录不存在' });
    if (user.role === 'teacher' && reg.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能审核自己负责课程的报名' });
    }

    const body = await parseBody(req);
    const action = body.action; // 'approve' | 'reject' | 'waitlist'
    const review_comment = (body.review_comment || '').trim();

    if (!['approve', 'reject', 'waitlist'].includes(action)) {
      return sendJson(res, 400, { error: '不支持的审核操作' });
    }

    let nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'waitlisted';
    const wasApproved = reg.status === 'approved';

    if (nextStatus === 'approved' && !wasApproved) {
      const approvedCount = db.prepare(
        "SELECT COUNT(*) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'"
      ).get(reg.activity_id).cnt;

      if (approvedCount >= reg.capacity) {
        return sendJson(res, 400, {
          error: `该课程已达名额上限（${reg.capacity}人），无法直接通过。可先将其保留在候补队列或提高课程名额。`,
        });
      }
    }

    db.prepare(`
      UPDATE registrations
      SET status = ?, review_comment = ?, reviewed_by = ?, reviewed_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(nextStatus, review_comment, user.id, regId);

    const statusLabel = {
      approved: '已通过录取',
      rejected: '未通过审核',
      waitlisted: '已调整至候补队列',
    }[nextStatus];

    createNotification(
      reg.student_id,
      `报名审核结果：${statusLabel}`,
      `您报名的《${reg.activity_title}》审核结果为：${statusLabel}。${review_comment ? `审核说明：${review_comment}` : ''}`
    );

    let promoted = null;
    if (wasApproved && nextStatus !== 'approved') {
      promoted = promoteNextWaitlisted(reg.activity_id);
    }

    return sendJson(res, 200, { ok: true, status: nextStatus, promoted });
  }

  // POST /api/registrations/:id/cancel (student cancels own, or admin/teacher cancels)
  const cancelMatch = pathname.match(/^\/api\/registrations\/(\d+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const regId = Number(cancelMatch[1]);
    const reg = db.prepare(`
      SELECT r.*, a.title AS activity_title, a.teacher_id
      FROM registrations r JOIN activities a ON a.id = r.activity_id
      WHERE r.id = ?
    `).get(regId);

    if (!reg) return sendJson(res, 404, { error: '报名记录不存在' });
    if (user.role === 'student' && reg.student_id !== user.id) {
      return sendJson(res, 403, { error: '无权取消他人的报名' });
    }
    if (user.role === 'teacher' && reg.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '无权操作非本人负责的课程报名' });
    }

    const wasApproved = reg.status === 'approved';
    db.prepare(`
      UPDATE registrations SET status = 'cancelled', review_comment = '已取消报名' WHERE id = ?
    `).run(regId);

    let promoted = null;
    if (wasApproved) {
      promoted = promoteNextWaitlisted(reg.activity_id);
    }

    return sendJson(res, 200, { ok: true, promoted });
  }

  return false;
}

module.exports = { handleRegistrationRoutes };

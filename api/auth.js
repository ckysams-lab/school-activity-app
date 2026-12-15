const crypto = require('node:crypto');
const { db, hashPassword } = require('../db/database');
const { sendJson, parseBody, getAuthToken, requireAuth } = require('./helpers');

function issueSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO auth_sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}

async function handleAuthRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/auth/demo-accounts' && req.method === 'GET') {
    if (process.env.DEMO_MODE === 'false') {
      return sendJson(res, 200, { accounts: [] });
    }
    const accounts = db.prepare(`
      SELECT id, username, name, role, grade_class
      FROM users
      ORDER BY CASE role WHEN 'admin' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END, id ASC
    `).all();
    return sendJson(res, 200, { accounts });
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      return sendJson(res, 400, { error: '請輸入帳號與密碼' });
    }
    const user = db.prepare(`
      SELECT id, username, password_hash, name, role, grade_class, phone
      FROM users WHERE username = ?
    `).get(username);

    if (!user || user.password_hash !== hashPassword(password)) {
      return sendJson(res, 401, { error: '帳號或密碼不正確（示範帳號預設密碼均為 123456）' });
    }

    const token = issueSession(user.id);
    const { password_hash, ...safeUser } = user;
    return sendJson(res, 200, { token, user: safeUser });
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const password = String(body.password || '');
    const name = (body.name || '').trim();
    const grade_class = (body.grade_class || '').trim();
    const phone = (body.phone || '').trim();

    if (!username || !password || !name) {
      return sendJson(res, 400, { error: '帳號、密碼及學生姓名為必填項目' });
    }
    if (password.length < 4) {
      return sendJson(res, 400, { error: '密碼長度至少需要 4 個字元' });
    }

    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (exists) {
      return sendJson(res, 409, { error: '此帳號已被註冊，請更換其他用戶名稱' });
    }

    const result = db.prepare(`
      INSERT INTO users (username, password_hash, name, role, grade_class, phone)
      VALUES (?, ?, ?, 'student', ?, ?)
    `).run(username, hashPassword(password), name, grade_class, phone);

    const userId = Number(result.lastInsertRowid);
    const token = issueSession(userId);
    const safeUser = db.prepare('SELECT id, username, name, role, grade_class, phone FROM users WHERE id = ?').get(userId);
    return sendJson(res, 201, { token, user: safeUser });
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const unread = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0').get(user.id).cnt;
    return sendJson(res, 200, { user, unreadNotifications: unread });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getAuthToken(req, urlObj);
    if (token) {
      db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/users/teachers' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const teachers = db.prepare(`
      SELECT id, name, grade_class, phone FROM users WHERE role IN ('teacher', 'admin') ORDER BY id ASC
    `).all();
    return sendJson(res, 200, { teachers });
  }

  return false;
}

module.exports = { handleAuthRoutes };

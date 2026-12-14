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

  // Demo accounts list for quick role switching on login screen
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

  // Login with username & password
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      return sendJson(res, 400, { error: '请输入账号和密码' });
    }
    const user = db.prepare(`
      SELECT id, username, password_hash, name, role, grade_class, phone
      FROM users WHERE username = ?
    `).get(username);

    if (!user || user.password_hash !== hashPassword(password)) {
      return sendJson(res, 401, { error: '账号或密码不正确（演示账号默认密码均为 123456）' });
    }

    const token = issueSession(user.id);
    const { password_hash, ...safeUser } = user;
    return sendJson(res, 200, { token, user: safeUser });
  }

  // Register a new student/parent account
  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const password = String(body.password || '');
    const name = (body.name || '').trim();
    const grade_class = (body.grade_class || '').trim();
    const phone = (body.phone || '').trim();

    if (!username || !password || !name) {
      return sendJson(res, 400, { error: '账号、密码和学生姓名为必填项' });
    }
    if (password.length < 4) {
      return sendJson(res, 400, { error: '密码长度至少为 4 位' });
    }

    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (exists) {
      return sendJson(res, 409, { error: '该账号已被注册，请更换用户名' });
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

  // Current user profile + unread notification count
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const unread = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0').get(user.id).cnt;
    return sendJson(res, 200, { user, unreadNotifications: unread });
  }

  // Logout
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getAuthToken(req, urlObj);
    if (token) {
      db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
    }
    return sendJson(res, 200, { ok: true });
  }

  // List teachers (for admin/teacher activity creation form)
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

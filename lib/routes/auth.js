const crypto = require('node:crypto');
const { db, hashPassword } = require('../../db/database');
const { sendJson, parseBody, getAuthToken, requireAuth } = require('./helpers');

async function issueSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.run('INSERT INTO auth_sessions (token, user_id) VALUES (?, ?)', [token, userId]);
  return token;
}

async function handleAuthRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/auth/demo-accounts' && req.method === 'GET') {
    if (process.env.DEMO_MODE === 'false') {
      return sendJson(res, 200, { accounts: [] });
    }
    const accounts = await db.all(`
      SELECT id, username, name, role, grade_class
      FROM users
      ORDER BY CASE role WHEN 'admin' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END, id ASC
      LIMIT 12
    `);
    return sendJson(res, 200, { accounts });
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      return sendJson(res, 400, { error: '請輸入帳號與密碼' });
    }
    const user = await db.get(`
      SELECT id, username, password_hash, name, role, grade_class, phone
      FROM users WHERE username = ?
    `, [username]);

    if (!user || user.password_hash !== hashPassword(password)) {
      return sendJson(res, 401, { error: '帳號或密碼不正確（示範帳號預設密碼均為 123456）' });
    }

    const token = await issueSession(user.id);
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

    const exists = await db.get('SELECT id FROM users WHERE username = ?', [username]);
    if (exists) {
      return sendJson(res, 409, { error: '此帳號已被註冊，請更換其他用戶名稱' });
    }

    const result = await db.run(`
      INSERT INTO users (username, password_hash, name, role, grade_class, phone)
      VALUES (?, ?, ?, 'student', ?, ?)
    `, [username, hashPassword(password), name, grade_class, phone]);

    const userId = Number(result.lastInsertRowid);
    const token = await issueSession(userId);
    const safeUser = await db.get('SELECT id, username, name, role, grade_class, phone FROM users WHERE id = ?', [userId]);
    return sendJson(res, 201, { token, user: safeUser });
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;
    const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0', [user.id]);
    return sendJson(res, 200, { user, unreadNotifications: Number(row?.cnt || 0) });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getAuthToken(req, urlObj);
    if (token) {
      await db.run('DELETE FROM auth_sessions WHERE token = ?', [token]);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/users/teachers' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;
    const teachers = await db.all(`
      SELECT id, name, grade_class, phone FROM users WHERE role IN ('teacher', 'admin') ORDER BY id ASC
    `);
    return sendJson(res, 200, { teachers });
  }

  return false;
}

module.exports = { handleAuthRoutes };

const { db, hashPassword } = require('../../db/database');
const {
  getClientIp,
  sendJson,
  parseBody,
  getAuthToken,
  signSessionToken,
  requireAuth,
} = require('./helpers');

async function issueSession(userId) {
  const token = signSessionToken(userId);
  await db.run('INSERT INTO auth_sessions (token, user_id) VALUES (?, ?)', [token, userId]);
  return token;
}

async function recordLoginLog({ userId = null, username, userName = '', role = '', status, reason = '', req }) {
  try {
    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || '').slice(0, 240);
    await db.run(`
      INSERT INTO login_logs (user_id, username, user_name, role, status, reason, ip_address, user_agent, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [userId, username, userName, role, status, reason, ip, ua, db.now()]);
  } catch (err) {
    console.error('[LoginLog Error]', err.message);
  }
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
      WHERE is_active = 1
      ORDER BY CASE role
        WHEN 'principal' THEN 1
        WHEN 'admin' THEN 2
        WHEN 'office_staff' THEN 3
        WHEN 'teacher' THEN 4
        ELSE 5
      END, id ASC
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
      SELECT id, username, password_hash, name, role, grade_class, phone, is_active
      FROM users WHERE username = ?
    `, [username]);

    if (user && Number(user.is_active ?? 1) === 0) {
      await recordLoginLog({
        userId: user.id,
        username,
        userName: user.name,
        role: user.role,
        status: 'failed',
        reason: '帳號已被停用',
        req,
      });
      return sendJson(res, 403, { error: '此帳號已被停用，請聯絡系統管理員或校務處' });
    }

    if (!user || user.password_hash !== hashPassword(password)) {
      await recordLoginLog({
        userId: user ? user.id : null,
        username,
        userName: user ? user.name : '',
        role: user ? user.role : '',
        status: 'failed',
        reason: user ? '密碼不正確' : '帳號不存在',
        req,
      });
      const hint = process.env.DEMO_MODE === 'false' ? '' : '（示範帳號預設密碼均為 123456）';
      return sendJson(res, 401, { error: `帳號或密碼不正確${hint}` });
    }

    const token = await issueSession(user.id);
    await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', [db.now(), user.id]);
    await recordLoginLog({
      userId: user.id,
      username: user.username,
      userName: user.name,
      role: user.role,
      status: 'success',
      reason: '正常登入',
      req,
    });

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
      INSERT INTO users (username, password_hash, name, role, grade_class, phone, is_active, last_login_at)
      VALUES (?, ?, ?, 'student', ?, ?, 1, ?)
    `, [username, hashPassword(password), name, grade_class, phone, db.now()]);

    const userId = Number(result.lastInsertRowid);
    const token = await issueSession(userId);
    await recordLoginLog({
      userId,
      username,
      userName: name,
      role: 'student',
      status: 'success',
      reason: '新註冊並登入',
      req,
    });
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
      SELECT id, name, role, grade_class, phone
      FROM users
      WHERE role IN ('admin', 'principal', 'office_staff', 'teacher') AND is_active = 1
      ORDER BY CASE role WHEN 'teacher' THEN 1 WHEN 'principal' THEN 2 WHEN 'office_staff' THEN 3 ELSE 4 END, id ASC
    `);
    return sendJson(res, 200, { teachers });
  }

  return false;
}

module.exports = { handleAuthRoutes };

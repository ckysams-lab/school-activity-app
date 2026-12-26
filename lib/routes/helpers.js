const crypto = require('node:crypto');
const { db } = require('../../db/database');

const TOKEN_SECRET = process.env.AUTH_SECRET || process.env.ADMIN_PASSWORD || 'school-hub-default-token-secret';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const ADMIN_ROLES = ['admin', 'principal', 'office_staff'];
const STAFF_ROLES = ['admin', 'principal', 'office_staff', 'teacher'];

function isAdminRole(role) {
  return ADMIN_ROLES.includes(role);
}

function isStaffRole(role) {
  return STAFF_ROLES.includes(role);
}

function generateUniquePassword(length = 8) {
  // 排除容易混淆字元 (0, O, 1, l, I)
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'] || '';
  if (fwd) return String(fwd).split(',')[0].trim();
  const realIp = req.headers['x-real-ip'] || '';
  if (realIp) return String(realIp).trim();
  return req.socket?.remoteAddress || '';
}

function signSessionToken(userId) {
  const payload = Buffer.from(
    JSON.stringify({ uid: Number(userId), exp: Date.now() + TOKEN_TTL_MS, n: crypto.randomBytes(8).toString('hex') })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `v1.${payload}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || !token.startsWith('v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.uid || !data.exp || Date.now() > Number(data.exp)) return null;
    return Number(data.uid);
  } catch {
    return null;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendCsv(res, filename, csvContent) {
  // 加入 UTF-8 BOM 確保 Microsoft Excel 開啟繁體中文不亂碼
  const bom = '\uFEFF';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  });
  res.end(bom + csvContent);
}

function escapeCsvCell(value) {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseBody(req) {
  // 相容 Vercel Node.js runtime 可能已預先解析 req.body 的情況
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return Promise.resolve(req.body);
    }
    const rawStr = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (!rawStr.trim()) return Promise.resolve({});
    try {
      return Promise.resolve(JSON.parse(rawStr));
    } catch {
      return Promise.reject(new Error('無效的 JSON 請求格式'));
    }
  }

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('請求內容過大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('無效的 JSON 請求格式'));
      }
    });
    req.on('error', reject);
  });
}

function getAuthToken(req, urlObj) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers['cookie'] || '';
  const match = cookieHeader.match(/(?:^|;\s*)school_token=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  if (urlObj && urlObj.searchParams.get('token')) {
    return urlObj.searchParams.get('token');
  }
  return null;
}

async function getCurrentUser(req, urlObj) {
  const token = getAuthToken(req, urlObj);
  if (!token) return null;
  const user = await db.get(`
    SELECT u.id, u.username, u.name, u.role, u.grade_class, u.phone, u.is_active
    FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `, [token]);
  if (user) {
    return Number(user.is_active ?? 1) === 0 ? null : user;
  }

  // 若尚未掛載雲端 Postgres（在 Vercel 暫存 SQLite 多實例環境下），透過 HMAC 簽章驗證維持登入狀態
  if (!db.isPostgres && process.env.VERCEL) {
    const uid = verifySignedToken(token);
    if (uid) {
      const fallbackUser = await db.get(
        'SELECT id, username, name, role, grade_class, phone, is_active FROM users WHERE id = ?',
        [uid]
      );
      if (fallbackUser && Number(fallbackUser.is_active ?? 1) !== 0) return fallbackUser;
    }
  }
  return null;
}

async function requireAuth(req, res, urlObj, roles = null) {
  const user = await getCurrentUser(req, urlObj);
  if (!user) {
    sendJson(res, 401, { error: '請先登入系統' });
    return null;
  }
  if (roles && !roles.includes(user.role)) {
    sendJson(res, 403, { error: '目前帳號角色無權執行此操作' });
    return null;
  }
  return user;
}

module.exports = {
  ADMIN_ROLES,
  STAFF_ROLES,
  isAdminRole,
  isStaffRole,
  generateUniquePassword,
  getClientIp,
  sendJson,
  sendCsv,
  escapeCsvCell,
  parseBody,
  getAuthToken,
  signSessionToken,
  verifySignedToken,
  getCurrentUser,
  requireAuth,
};

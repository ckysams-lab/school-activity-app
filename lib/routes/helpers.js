const { db } = require('../../db/database');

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
    SELECT u.id, u.username, u.name, u.role, u.grade_class, u.phone
    FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `, [token]);
  return user || null;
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
  sendJson,
  sendCsv,
  escapeCsvCell,
  parseBody,
  getAuthToken,
  getCurrentUser,
  requireAuth,
};

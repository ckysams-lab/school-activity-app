const { db } = require('../db/database');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendCsv(res, filename, csvContent) {
  // Add UTF-8 BOM so Microsoft Excel displays Chinese characters cleanly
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
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('无效的 JSON 请求体'));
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

function getCurrentUser(req, urlObj) {
  const token = getAuthToken(req, urlObj);
  if (!token) return null;
  const user = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.grade_class, u.phone
    FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);
  return user || null;
}

function requireAuth(req, res, urlObj, roles = null) {
  const user = getCurrentUser(req, urlObj);
  if (!user) {
    sendJson(res, 401, { error: '请先登录系统' });
    return null;
  }
  if (roles && !roles.includes(user.role)) {
    sendJson(res, 403, { error: '当前账号角色无权执行此操作' });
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

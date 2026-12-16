const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('./db/database');
const { seedIfEmpty } = require('./db/seed');
const { seed700SchoolSimulation } = require('./db/seed-700');
const { sendJson } = require('./api/helpers');
const { handleAuthRoutes } = require('./api/auth');
const { handleActivityRoutes } = require('./api/activities');
const { handleRegistrationRoutes } = require('./api/registrations');
const { handleAttendanceRoutes } = require('./api/attendance');
const { handleFollowupRoutes } = require('./api/followups');
const { handleExportRoutes } = require('./api/exports');

// 首次啟動自動初始化資料（設定 SEED_MODE=700 時自動生成 700 名學生全校實況資料）
const existingUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
if (existingUsers === 0) {
  if (process.env.SEED_MODE === '700') {
    seed700SchoolSimulation();
  } else {
    seedIfEmpty(false);
  }
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3080;
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, urlObj) {
  let reqPath = urlObj.pathname === '/' ? '/index.html' : urlObj.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
  });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (urlObj.pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { status: 'ok', time: new Date().toISOString() });
    }

    if (urlObj.pathname.startsWith('/api/')) {
      const handlers = [
        handleAuthRoutes,
        handleActivityRoutes,
        handleRegistrationRoutes,
        handleAttendanceRoutes,
        handleFollowupRoutes,
        handleExportRoutes,
      ];

      for (const handler of handlers) {
        const handled = await handler(req, res, urlObj);
        if (handled !== false) return;
      }

      return sendJson(res, 404, { error: '介面不存在' });
    }

    serveStatic(req, res, urlObj);
  } catch (err) {
    console.error('[Server Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || '伺服器內部錯誤' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`學校活動課程報名與跟進系統已啟動: http://localhost:${PORT} (監聽 ${HOST}:${PORT})`);
});

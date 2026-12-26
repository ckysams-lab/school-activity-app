const { db, isPostgres } = require('../db/database');
const { seedIfEmpty } = require('../db/seed');
const { seed700SchoolSimulation } = require('../db/seed-700');
const { sendJson } = require('./routes/helpers');
const { handleAuthRoutes } = require('./routes/auth');
const { handleActivityRoutes } = require('./routes/activities');
const { handleRegistrationRoutes } = require('./routes/registrations');
const { handleAttendanceRoutes } = require('./routes/attendance');
const { handleFollowupRoutes } = require('./routes/followups');
const { handleExportRoutes } = require('./routes/exports');
const { handleUserRoutes } = require('./routes/users');

const handlers = [
  handleAuthRoutes,
  handleUserRoutes,
  handleActivityRoutes,
  handleRegistrationRoutes,
  handleAttendanceRoutes,
  handleFollowupRoutes,
  handleExportRoutes,
];

let _seedPromise = null;

async function ensureSeeded() {
  if (_seedPromise) return _seedPromise;
  _seedPromise = (async () => {
    if (process.env.SEED_MODE === 'none') return;
    const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM users');
    if (Number(row?.cnt || 0) === 0) {
      if (process.env.SEED_MODE === '700') {
        await seed700SchoolSimulation();
      } else {
        await seedIfEmpty(false);
      }
    }
  })().catch((err) => {
    _seedPromise = null;
    throw err;
  });
  return _seedPromise;
}

async function handleApiRequest(req, res, urlObj) {
  try {
    if (urlObj.pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        status: 'ok',
        database: isPostgres ? 'postgres' : 'sqlite',
        time: new Date().toISOString(),
      });
    }

    await ensureSeeded();

    for (const handler of handlers) {
      const handled = await handler(req, res, urlObj);
      if (handled !== false) return;
    }

    return sendJson(res, 404, { error: '介面不存在' });
  } catch (err) {
    console.error('[API Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || '伺服器內部錯誤' });
    }
  }
}

module.exports = { handleApiRequest, ensureSeeded, handlers };

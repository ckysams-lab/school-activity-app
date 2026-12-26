const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATABASE_URL =
  process.env.POSTGRES_URL ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  '';
const isPostgres = Boolean(DATABASE_URL);

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
  ? path.join('/tmp', 'school-activity-data')
  : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'school_activities.db');

let _pgPool = null;
let _sqliteDb = null;
let _initPromise = null;

function hashPassword(password) {
  return crypto.createHash('sha256').update(`school-hub-salt:${password}`).digest('hex');
}

function nowTimestamp() {
  const d = new Date();
  // 格式化為本地/香港時間 (UTC+8) YYYY-MM-DD HH:mm:ss
  const utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
  const hk = new Date(utcMs + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${hk.getFullYear()}-${pad(hk.getMonth() + 1)}-${pad(hk.getDate())} ${pad(hk.getHours())}:${pad(hk.getMinutes())}:${pad(hk.getSeconds())}`;
}

function getPgPool() {
  if (!_pgPool) {
    const { Pool } = require('pg');
    const isLocalPg = /localhost|127\.0\.0\.1/.test(DATABASE_URL);
    // 移除 URL 內的 sslmode 參數，改由 ssl 選項統一控制（相容 Supabase Supavisor 憑證）
    const cleanUrl = DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/i, (m, sep) => (sep === '?' && m.endsWith('&') ? '?' : sep === '&' && m.endsWith('&') ? '&' : ''));
    _pgPool = new Pool({
      connectionString: cleanUrl,
      max: 10,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
      ssl: isLocalPg ? false : { rejectUnauthorized: false },
    });
  }
  return _pgPool;
}

function getSqliteClient() {
  if (!_sqliteDb) {
    const { DatabaseSync } = require('node:sqlite');
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    _sqliteDb = new DatabaseSync(DB_PATH);
    _sqliteDb.exec('PRAGMA foreign_keys = ON;');
    _sqliteDb.exec('PRAGMA journal_mode = WAL;');
  }
  return _sqliteDb;
}

// 將 SQLite 的 ? 佔位符安全轉換為 Postgres 的 $1, $2, ...（忽略單引號字串內的 ?）
function toPgPlaceholders(sql) {
  let idx = 0;
  let inSingleQuote = false;
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += sql[i + 1];
        i++;
      } else {
        inSingleQuote = !inSingleQuote;
      }
    } else if (ch === '?' && !inSingleQuote) {
      idx++;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

async function initSchemaPostgres() {
  const pool = getPgPool();

  // 快速檢查：若最新版本資料表與欄位均已存在，直接跳過 18 條 DDL（大幅縮短冷啟動時間）
  try {
    const check = await pool.query(`
      SELECT
        to_regclass('public.login_logs') IS NOT NULL AS has_login_logs,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'last_login_at'
        ) AS has_user_cols
    `);
    if (check.rows[0]?.has_login_logs && check.rows[0]?.has_user_cols) {
      return;
    }
  } catch {
    // 若檢查失敗則照常執行完整建表
  }

  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'principal', 'office_staff', 'teacher', 'student')),
      grade_class TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT DEFAULT '',
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS login_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      username TEXT NOT NULL,
      user_name TEXT DEFAULT '',
      role TEXT DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('success', 'failed')),
      reason TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS activities (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT DEFAULT '',
      teacher_id INTEGER NOT NULL REFERENCES users(id),
      location TEXT DEFAULT '',
      schedule_text TEXT DEFAULT '',
      day_of_week INTEGER,
      start_time TEXT DEFAULT '',
      end_time TEXT DEFAULT '',
      start_date TEXT DEFAULT '',
      end_date TEXT DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 20,
      reserved_spots INTEGER NOT NULL DEFAULT 0,
      require_approval INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed', 'completed')),
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS registrations (
      id SERIAL PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      student_name TEXT NOT NULL,
      grade_class TEXT DEFAULT '',
      parent_contact TEXT DEFAULT '',
      note TEXT DEFAULT '',
      priority_rank INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'waitlisted', 'rejected', 'cancelled')),
      review_comment TEXT DEFAULT '',
      reviewed_by INTEGER REFERENCES users(id),
      reviewed_at TEXT,
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS class_sessions (
      id SERIAL PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      session_no INTEGER NOT NULL,
      session_date TEXT NOT NULL,
      topic TEXT DEFAULT '',
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS attendance_records (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
      activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('present', 'late', 'leave', 'absent')),
      leave_reason TEXT DEFAULT '',
      marked_by INTEGER REFERENCES users(id),
      updated_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'),
      UNIQUE(session_id, student_id)
    )`,
    `CREATE TABLE IF NOT EXISTS followups (
      id SERIAL PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      student_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_id INTEGER NOT NULL REFERENCES users(id),
      followup_type TEXT NOT NULL CHECK(followup_type IN ('progress', 'homework', 'parent_contact', 'reminder')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'done')),
      due_date TEXT DEFAULT '',
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
    )`,
    `CREATE INDEX IF NOT EXISTS idx_reg_activity_status ON registrations(activity_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_reg_student_status ON registrations(student_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_att_activity_student ON attendance_records(activity_id, student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_att_session ON attendance_records(session_id)`,
    `CREATE INDEX IF NOT EXISTS idx_notif_user_read ON notifications(user_id, is_read)`,
    `CREATE INDEX IF NOT EXISTS idx_login_logs_created ON login_logs(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs(user_id)`,
    // 安全遷移既有 Supabase Postgres 資料表（擴充角色與新增欄位）
    `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`,
    `ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'principal', 'office_staff', 'teacher', 'student'))`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TEXT DEFAULT ''`,
  ];

  for (const stmt of statements) {
    await pool.query(stmt);
  }
}

function initSchemaSqlite() {
  const sdb = getSqliteClient();
  sdb.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'principal', 'office_staff', 'teacher', 'student')),
      grade_class TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS login_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL,
      user_name TEXT DEFAULT '',
      role TEXT DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('success', 'failed')),
      reason TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT DEFAULT '',
      teacher_id INTEGER NOT NULL,
      location TEXT DEFAULT '',
      schedule_text TEXT DEFAULT '',
      day_of_week INTEGER,
      start_time TEXT DEFAULT '',
      end_time TEXT DEFAULT '',
      start_date TEXT DEFAULT '',
      end_date TEXT DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 20,
      reserved_spots INTEGER NOT NULL DEFAULT 0,
      require_approval INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed', 'completed')),
      created_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (teacher_id) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      activity_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      grade_class TEXT DEFAULT '',
      parent_contact TEXT DEFAULT '',
      note TEXT DEFAULT '',
      priority_rank INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'waitlisted', 'rejected', 'cancelled')),
      review_comment TEXT DEFAULT '',
      reviewed_by INTEGER,
      reviewed_at TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS class_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      activity_id INTEGER NOT NULL,
      session_no INTEGER NOT NULL,
      session_date TEXT NOT NULL,
      topic TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      activity_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('present', 'late', 'leave', 'absent')),
      leave_reason TEXT DEFAULT '',
      marked_by INTEGER,
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      UNIQUE(session_id, student_id),
      FOREIGN KEY (session_id) REFERENCES class_sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (marked_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      activity_id INTEGER NOT NULL,
      student_id INTEGER,
      author_id INTEGER NOT NULL,
      followup_type TEXT NOT NULL CHECK(followup_type IN ('progress', 'homework', 'parent_contact', 'reminder')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'done')),
      due_date TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (author_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  const cols = sdb.prepare('PRAGMA table_info(activities)').all().map((c) => c.name);
  if (!cols.includes('day_of_week')) sdb.exec('ALTER TABLE activities ADD COLUMN day_of_week INTEGER;');
  if (!cols.includes('start_time')) sdb.exec("ALTER TABLE activities ADD COLUMN start_time TEXT DEFAULT '';");
  if (!cols.includes('end_time')) sdb.exec("ALTER TABLE activities ADD COLUMN end_time TEXT DEFAULT '';");
  if (!cols.includes('reserved_spots')) sdb.exec('ALTER TABLE activities ADD COLUMN reserved_spots INTEGER NOT NULL DEFAULT 0;');

  const regCols = sdb.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name);
  if (!regCols.includes('priority_rank')) sdb.exec('ALTER TABLE registrations ADD COLUMN priority_rank INTEGER NOT NULL DEFAULT 1;');

  const userCols = sdb.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('is_active')) sdb.exec('ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;');
  if (!userCols.includes('last_login_at')) sdb.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT DEFAULT '';");

  sdb.exec(`
    CREATE INDEX IF NOT EXISTS idx_reg_activity_status ON registrations(activity_id, status);
    CREATE INDEX IF NOT EXISTS idx_reg_student_status ON registrations(student_id, status);
    CREATE INDEX IF NOT EXISTS idx_att_activity_student ON attendance_records(activity_id, student_id);
    CREATE INDEX IF NOT EXISTS idx_att_session ON attendance_records(session_id);
    CREATE INDEX IF NOT EXISTS idx_notif_user_read ON notifications(user_id, is_read);
    CREATE INDEX IF NOT EXISTS idx_login_logs_created ON login_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs(user_id);
  `);
}

async function initSchema() {
  if (isPostgres) {
    await initSchemaPostgres();
  } else {
    initSchemaSqlite();
  }
}

async function ensureDbReady() {
  if (!_initPromise) {
    _initPromise = initSchema().catch((err) => {
      _initPromise = null;
      throw err;
    });
  }
  await _initPromise;
}

const db = {
  isPostgres,
  now: nowTimestamp,

  async get(sqlText, params = []) {
    await ensureDbReady();
    if (isPostgres) {
      const pool = getPgPool();
      const { rows } = await pool.query(toPgPlaceholders(sqlText), params);
      return rows[0];
    }
    return getSqliteClient().prepare(sqlText).get(...params);
  },

  async all(sqlText, params = []) {
    await ensureDbReady();
    if (isPostgres) {
      const pool = getPgPool();
      const { rows } = await pool.query(toPgPlaceholders(sqlText), params);
      return rows;
    }
    return getSqliteClient().prepare(sqlText).all(...params);
  },

  async run(sqlText, params = []) {
    await ensureDbReady();
    if (isPostgres) {
      const pool = getPgPool();
      let pgSql = toPgPlaceholders(sqlText).trim();
      const isInsert = /^INSERT\s+INTO\s+/i.test(pgSql);
      const isAuthSessions = /^INSERT\s+INTO\s+auth_sessions\b/i.test(pgSql);
      const hasReturning = /\bRETURNING\b/i.test(pgSql);
      if (isInsert && !isAuthSessions && !hasReturning) {
        pgSql = `${pgSql.replace(/;$/, '')} RETURNING id`;
      }
      const { rows, rowCount } = await pool.query(pgSql, params);
      const lastId = rows && rows[0] && rows[0].id !== undefined ? Number(rows[0].id) : 0;
      return { lastInsertRowid: lastId, changes: Number(rowCount || 0) };
    }
    const info = getSqliteClient().prepare(sqlText).run(...params);
    return {
      lastInsertRowid: Number(info.lastInsertRowid || 0),
      changes: Number(info.changes || 0),
    };
  },

  async batchInsert(table, columns, rows, { returningId = false, chunkSize = 100 } = {}) {
    await ensureDbReady();
    if (!rows.length) return [];
    const ids = [];

    if (isPostgres) {
      const pool = getPgPool();
      const colList = columns.join(', ');
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const params = [];
        const valueGroups = chunk.map((row) => {
          const placeholders = row.map((val) => {
            params.push(val);
            return `$${params.length}`;
          });
          return `(${placeholders.join(', ')})`;
        });
        const query = `INSERT INTO ${table} (${colList}) VALUES ${valueGroups.join(', ')}${returningId ? ' RETURNING id' : ''}`;
        const { rows: resRows } = await pool.query(query, params);
        if (returningId) {
          for (const r of resRows) ids.push(Number(r.id));
        }
      }
      return ids;
    }

    const sdb = getSqliteClient();
    const placeholders = columns.map(() => '?').join(', ');
    const stmt = sdb.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`);
    sdb.exec('BEGIN TRANSACTION;');
    try {
      for (const row of rows) {
        const info = stmt.run(...row);
        if (returningId) ids.push(Number(info.lastInsertRowid));
      }
      sdb.exec('COMMIT;');
    } catch (err) {
      sdb.exec('ROLLBACK;');
      throw err;
    }
    return ids;
  },

  async clearAllTables() {
    await ensureDbReady();
    if (isPostgres) {
      const pool = getPgPool();
      await pool.query(`
        TRUNCATE TABLE
          login_logs,
          notifications,
          followups,
          attendance_records,
          class_sessions,
          registrations,
          activities,
          auth_sessions,
          users
        RESTART IDENTITY CASCADE
      `);
      return;
    }
    getSqliteClient().exec(`
      DELETE FROM login_logs;
      DELETE FROM notifications;
      DELETE FROM followups;
      DELETE FROM attendance_records;
      DELETE FROM class_sessions;
      DELETE FROM registrations;
      DELETE FROM activities;
      DELETE FROM auth_sessions;
      DELETE FROM users;
      DELETE FROM sqlite_sequence;
    `);
  },
};

async function createNotification(userId, title, content) {
  await db.run(
    'INSERT INTO notifications (user_id, title, content) VALUES (?, ?, ?)',
    [userId, title, content]
  );
}

module.exports = {
  db,
  DB_PATH,
  isPostgres,
  hashPassword,
  nowTimestamp,
  initSchema,
  ensureDbReady,
  createNotification,
};

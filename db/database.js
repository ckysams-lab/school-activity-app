const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'school_activities.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function hashPassword(password) {
  return crypto.createHash('sha256').update(`school-hub-salt:${password}`).digest('hex');
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'teacher', 'student')),
      grade_class TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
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

  // Safe migration for existing databases missing structured schedule columns
  const cols = db.prepare('PRAGMA table_info(activities)').all().map((c) => c.name);
  if (!cols.includes('day_of_week')) {
    db.exec('ALTER TABLE activities ADD COLUMN day_of_week INTEGER;');
  }
  if (!cols.includes('start_time')) {
    db.exec("ALTER TABLE activities ADD COLUMN start_time TEXT DEFAULT '';");
  }
  if (!cols.includes('end_time')) {
    db.exec("ALTER TABLE activities ADD COLUMN end_time TEXT DEFAULT '';");
  }
  if (!cols.includes('reserved_spots')) {
    db.exec('ALTER TABLE activities ADD COLUMN reserved_spots INTEGER NOT NULL DEFAULT 0;');
  }
  const regCols = db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name);
  if (!regCols.includes('priority_rank')) {
    db.exec('ALTER TABLE registrations ADD COLUMN priority_rank INTEGER NOT NULL DEFAULT 1;');
  }

  // Indexes for fast queries with 700+ students & thousands of registrations
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reg_activity_status ON registrations(activity_id, status);
    CREATE INDEX IF NOT EXISTS idx_reg_student_status ON registrations(student_id, status);
    CREATE INDEX IF NOT EXISTS idx_att_activity_student ON attendance_records(activity_id, student_id);
    CREATE INDEX IF NOT EXISTS idx_att_session ON attendance_records(session_id);
    CREATE INDEX IF NOT EXISTS idx_notif_user_read ON notifications(user_id, is_read);
  `);
}

function createNotification(userId, title, content) {
  const stmt = db.prepare(
    'INSERT INTO notifications (user_id, title, content) VALUES (?, ?, ?)'
  );
  stmt.run(userId, title, content);
}

initSchema();

module.exports = {
  db,
  DB_PATH,
  hashPassword,
  initSchema,
  createNotification,
};

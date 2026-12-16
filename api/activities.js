const { db } = require('../db/database');
const { sendJson, sendCsv, escapeCsvCell, parseBody, requireAuth } = require('./helpers');
const { formatScheduleText, normalizeSchedule, findStudentClashesForActivity } = require('./schedule');

function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function parseWeekdayCell(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  if (/^[1-7]$/.test(s)) return Number(s);
  const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
  for (const [k, v] of Object.entries(map)) {
    if (s.includes(k)) return v;
  }
  const eng = s.toLowerCase();
  if (eng.startsWith('mon')) return 1;
  if (eng.startsWith('tue')) return 2;
  if (eng.startsWith('wed')) return 3;
  if (eng.startsWith('thu')) return 4;
  if (eng.startsWith('fri')) return 5;
  if (eng.startsWith('sat')) return 6;
  if (eng.startsWith('sun')) return 7;
  return null;
}

function parseApprovalCell(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return 1;
  if (['否', '免審核', '免', '不需', '不需要', '0', 'false', 'no', 'n'].includes(s)) return 0;
  return 1;
}

function enrichActivity(row, currentUserId) {
  const counts = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved_count,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
      SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted_count
    FROM registrations
    WHERE activity_id = ?
  `).get(row.id);

  const sessionCount = db.prepare('SELECT COUNT(*) AS cnt FROM class_sessions WHERE activity_id = ?').get(row.id).cnt;

  let myRegistration = null;
  let myClashes = [];
  if (currentUserId) {
    myRegistration = db.prepare(`
      SELECT id, status, review_comment, created_at
      FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status != 'cancelled'
      ORDER BY id DESC LIMIT 1
    `).get(row.id, currentUserId) || null;

    myClashes = findStudentClashesForActivity(db, currentUserId, row);
  }

  const approvedCount = counts.approved_count || 0;
  const reservedSpots = Math.min(Math.max(0, Number(row.reserved_spots) || 0), Math.max(0, row.capacity - 1));
  const generalCapacity = Math.max(0, row.capacity - reservedSpots);
  const generalRemaining = Math.max(0, generalCapacity - approvedCount);
  const reservedRemaining = Math.max(0, row.capacity - Math.max(approvedCount, generalCapacity));

  return {
    ...row,
    reserved_spots: reservedSpots,
    general_capacity: generalCapacity,
    approved_count: approvedCount,
    pending_count: counts.pending_count || 0,
    waitlisted_count: counts.waitlisted_count || 0,
    remaining_spots: Math.max(0, row.capacity - approvedCount),
    general_remaining: generalRemaining,
    reserved_remaining: reservedRemaining,
    session_count: sessionCount,
    my_registration: myRegistration,
    my_clashes: myClashes,
  };
}

async function handleActivityRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/activities/import-template.csv — 下載繁體中文課程匯入 CSV 範本
  if (pathname === '/api/activities/import-template.csv' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const headers = ['課程名稱', '類別', '授課老師', '每週上課日', '開始時間', '結束時間', '上課地點', '開課日期', '結課日期', '名額上限', '零錄取預留名額', '是否需審核', '課程簡介'];
    const sampleRows = [
      ['校園合唱團與聲樂訓練', '藝術美術', '蘇婉清老師', '星期二', '16:00', '17:30', '音樂室 102', '2026-12-22', '2027-01-26', '25', '2', '是', '訓練發聲技巧與多聲部合唱，參加校際音樂節演出。'],
      ['趣味奧數與邏輯思維班', '學科競賽', '林明遠老師', '星期四', '16:00', '17:15', '教學樓 305', '2026-12-24', '2027-01-28', '18', '2', '否', '透過趣味數學遊戲培養解題思維與邏輯能力。'],
    ];
    const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    return sendCsv(res, '活動課程匯入範本.csv', csv);
  }

  // POST /api/activities/import-csv — 批次匯入活動課程
  if (pathname === '/api/activities/import-csv' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const body = await parseBody(req);
    const csvText = String(body.csvText || '');
    if (!csvText.trim()) {
      return sendJson(res, 400, { error: '請上傳或貼上 CSV 內容' });
    }

    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return sendJson(res, 400, { error: 'CSV 檔案至少需要包含 1 列標題及 1 列課程資料' });
    }

    const headerAliases = {
      title: ['課程名稱', '活動課程', '活動名稱', '名稱', 'title', 'name'],
      category: ['類別', '課程類別', '分類', 'category'],
      teacher: ['授課老師', '負責老師', '老師', '導師', 'teacher', 'teacher_name'],
      day_of_week: ['每週上課日', '上課日', '星期', 'day_of_week', 'weekday'],
      start_time: ['開始時間', '上課時間(起)', 'start_time'],
      end_time: ['結束時間', '下課時間', 'end_time'],
      schedule_text: ['上課時間', '上課時段', '時間安排', 'schedule_text', 'schedule'],
      location: ['上課地點', '活動地點', '地點', 'location'],
      start_date: ['開課日期', '開始日期', 'start_date'],
      end_date: ['結課日期', '結束日期', 'end_date'],
      capacity: ['名額上限', '名額', '人數上限', 'capacity'],
      reserved_spots: ['零錄取預留名額', '彈性預留名額', '預留名額', 'reserved_spots'],
      require_approval: ['是否需審核', '需審核', '審核', 'require_approval'],
      description: ['課程簡介', '簡介', '說明', '備註', 'description'],
    };

    const rawHeaders = rows[0].map((h) => h.trim().toLowerCase());
    const colIndex = {};
    for (const [field, aliases] of Object.entries(headerAliases)) {
      const idx = rawHeaders.findIndex((h) => aliases.some((a) => a.toLowerCase() === h));
      if (idx !== -1) colIndex[field] = idx;
    }

    if (colIndex.title === undefined) {
      return sendJson(res, 400, { error: 'CSV 標題列缺少必要欄位「課程名稱」（可先下載範本查看格式）' });
    }

    const allTeachers = db.prepare("SELECT id, username, name FROM users WHERE role IN ('teacher', 'admin')").all();
    const insertAct = db.prepare(`
      INSERT INTO activities (
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `);
    const insertSession = db.prepare(`
      INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
      VALUES (?, 1, ?, '第1課：開班導學與基礎入門')
    `);

    const imported = [];
    const errors = [];

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const getVal = (field) => (colIndex[field] !== undefined ? (r[colIndex[field]] || '').trim() : '');

      const title = getVal('title');
      if (!title) {
        errors.push({ row: rowNum, message: '課程名稱為空，已跳過' });
        continue;
      }

      const category = getVal('category') || '社團拓展';
      const description = getVal('description');
      const location = getVal('location');
      const start_date = getVal('start_date');
      const end_date = getVal('end_date');
      const capRaw = getVal('capacity');
      const capacity = capRaw ? Math.max(1, Number(capRaw) || 20) : 20;
      const resRaw = getVal('reserved_spots');
      const reserved_spots = resRaw !== '' ? Math.min(Math.max(0, Number(resRaw) || 0), Math.max(0, capacity - 1)) : 0;
      const require_approval = parseApprovalCell(getVal('require_approval'));

      let day_of_week = parseWeekdayCell(getVal('day_of_week'));
      let start_time = getVal('start_time');
      let end_time = getVal('end_time');
      const rawSchedule = getVal('schedule_text');

      if ((!day_of_week || !start_time || !end_time) && rawSchedule) {
        const parsed = normalizeSchedule({ schedule_text: rawSchedule, day_of_week, start_time, end_time });
        day_of_week = day_of_week || parsed.day_of_week;
        start_time = start_time || parsed.start_time;
        end_time = end_time || parsed.end_time;
      }

      if (start_time && end_time && start_time >= end_time) {
        errors.push({ row: rowNum, message: `《${title}》結束時間必須晚於開始時間，已跳過` });
        continue;
      }

      const schedule_text = formatScheduleText(day_of_week, start_time, end_time, rawSchedule);

      let teacher_id = user.id;
      if (user.role === 'admin') {
        const teacherVal = getVal('teacher');
        if (teacherVal) {
          const matched = allTeachers.find(
            (t) => t.name === teacherVal || t.username === teacherVal || t.name.includes(teacherVal)
          );
          if (matched) teacher_id = matched.id;
        }
      }

      const resInsert = insertAct.run(
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, user.id
      );
      const newId = Number(resInsert.lastInsertRowid);
      if (start_date) {
        insertSession.run(newId, start_date);
      }

      const created = db.prepare(`
        SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
        FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
      `).get(newId);
      imported.push(enrichActivity(created, null));
    }

    return sendJson(res, 200, {
      importedCount: imported.length,
      skippedCount: errors.length,
      errors,
      activities: imported,
    });
  }

  if (pathname === '/api/activities' && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;

    const category = urlObj.searchParams.get('category') || '';
    const keyword = (urlObj.searchParams.get('q') || '').trim();
    const mineOnly = urlObj.searchParams.get('mine') === '1';

    let sql = `
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a
      JOIN users u ON u.id = a.teacher_id
      WHERE 1=1
    `;
    const params = [];

    if (category && category !== 'all') {
      sql += ' AND a.category = ?';
      params.push(category);
    }
    if (keyword) {
      sql += ' AND (a.title LIKE ? OR a.description LIKE ? OR u.name LIKE ?)';
      const like = `%${keyword}%`;
      params.push(like, like, like);
    }
    if (mineOnly && user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }
    sql += ' ORDER BY a.id DESC';

    const rows = db.prepare(sql).all(...params);
    const activities = rows.map((r) => enrichActivity(r, user.role === 'student' ? user.id : null));
    return sendJson(res, 200, { activities });
  }

  if (pathname === '/api/activities' && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;

    const body = await parseBody(req);
    const title = (body.title || '').trim();
    const category = (body.category || '社團拓展').trim();
    const description = (body.description || '').trim();
    const teacher_id = user.role === 'teacher' ? user.id : Number(body.teacher_id || user.id);
    const location = (body.location || '').trim();
    const day_of_week = body.day_of_week ? Number(body.day_of_week) : null;
    const start_time = (body.start_time || '').trim();
    const end_time = (body.end_time || '').trim();
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text || '').trim());
    const start_date = (body.start_date || '').trim();
    const end_date = (body.end_date || '').trim();
    const capacity = Math.max(1, Number(body.capacity) || 20);
    const reserved_spots = Math.min(Math.max(0, Number(body.reserved_spots) || 0), Math.max(0, capacity - 1));
    const require_approval = body.require_approval ? 1 : 0;

    if (!title) {
      return sendJson(res, 400, { error: '請輸入活動課程名稱' });
    }
    if (start_time && end_time && start_time >= end_time) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    const result = db.prepare(`
      INSERT INTO activities (
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `).run(
      title, category, description, teacher_id, location, schedule_text,
      day_of_week, start_time, end_time,
      start_date, end_date, capacity, reserved_spots, require_approval, user.id
    );

    const newId = Number(result.lastInsertRowid);
    if (start_date) {
      db.prepare(`
        INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
        VALUES (?, 1, ?, '第1課：開班導學與基礎入門')
      `).run(newId, start_date);
    }

    const created = db.prepare(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `).get(newId);

    return sendJson(res, 201, { activity: enrichActivity(created, null) });
  }

  const actMatch = pathname.match(/^\/api\/activities\/(\d+)$/);
  if (actMatch && req.method === 'PUT') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const id = Number(actMatch[1]);
    const existing = db.prepare('SELECT * FROM activities WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && existing.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能編輯自己負責的活動課程' });
    }

    const body = await parseBody(req);
    const title = (body.title ?? existing.title).trim();
    const category = (body.category ?? existing.category).trim();
    const description = (body.description ?? existing.description).trim();
    const teacher_id = user.role === 'admin' && body.teacher_id ? Number(body.teacher_id) : existing.teacher_id;
    const location = (body.location ?? existing.location).trim();
    const day_of_week = body.day_of_week !== undefined ? (body.day_of_week ? Number(body.day_of_week) : null) : existing.day_of_week;
    const start_time = (body.start_time ?? existing.start_time ?? '').trim();
    const end_time = (body.end_time ?? existing.end_time ?? '').trim();
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text ?? existing.schedule_text).trim());
    const start_date = (body.start_date ?? existing.start_date).trim();
    const end_date = (body.end_date ?? existing.end_date).trim();
    const capacity = body.capacity !== undefined ? Math.max(1, Number(body.capacity)) : existing.capacity;
    const rawReserved = body.reserved_spots !== undefined ? Number(body.reserved_spots) : (existing.reserved_spots || 0);
    const reserved_spots = Math.min(Math.max(0, rawReserved || 0), Math.max(0, capacity - 1));
    const require_approval = body.require_approval !== undefined ? (body.require_approval ? 1 : 0) : existing.require_approval;
    const status = ['open', 'closed', 'completed'].includes(body.status) ? body.status : existing.status;

    if (start_time && end_time && start_time >= end_time) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    db.prepare(`
      UPDATE activities
      SET title = ?, category = ?, description = ?, teacher_id = ?, location = ?,
          schedule_text = ?, day_of_week = ?, start_time = ?, end_time = ?,
          start_date = ?, end_date = ?, capacity = ?, reserved_spots = ?,
          require_approval = ?, status = ?
      WHERE id = ?
    `).run(
      title, category, description, teacher_id, location,
      schedule_text, day_of_week, start_time, end_time,
      start_date, end_date, capacity, reserved_spots, require_approval, status, id
    );

    const updated = db.prepare(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `).get(id);
    return sendJson(res, 200, { activity: enrichActivity(updated, null) });
  }

  if (actMatch && req.method === 'DELETE') {
    const user = requireAuth(req, res, urlObj, ['admin']);
    if (!user) return;
    const id = Number(actMatch[1]);
    db.prepare('DELETE FROM activities WHERE id = ?').run(id);
    return sendJson(res, 200, { ok: true });
  }

  const sessMatch = pathname.match(/^\/api\/activities\/(\d+)\/sessions$/);
  if (sessMatch && req.method === 'GET') {
    const user = requireAuth(req, res, urlObj);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const sessions = db.prepare(`
      SELECT s.*,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'present') AS present_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'late') AS late_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'leave') AS leave_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'absent') AS absent_count
      FROM class_sessions s
      WHERE s.activity_id = ?
      ORDER BY s.session_no ASC, s.session_date ASC
    `).all(activityId);
    return sendJson(res, 200, { sessions });
  }

  if (sessMatch && req.method === 'POST') {
    const user = requireAuth(req, res, urlObj, ['admin', 'teacher']);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && activity.teacher_id !== user.id) {
      return sendJson(res, 403, { error: '只能為自己負責的課程新增課次' });
    }

    const body = await parseBody(req);
    const session_date = (body.session_date || '').trim();
    const topic = (body.topic || '').trim();
    if (!session_date) return sendJson(res, 400, { error: '請選擇上課日期' });

    const maxNo = db.prepare('SELECT COALESCE(MAX(session_no), 0) AS m FROM class_sessions WHERE activity_id = ?').get(activityId).m;
    const nextNo = Number(body.session_no) || maxNo + 1;

    const result = db.prepare(`
      INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
      VALUES (?, ?, ?, ?)
    `).run(activityId, nextNo, session_date, topic || `第${nextNo}課`);

    const created = db.prepare('SELECT * FROM class_sessions WHERE id = ?').get(Number(result.lastInsertRowid));
    return sendJson(res, 201, { session: created });
  }

  return false;
}

module.exports = { handleActivityRoutes };

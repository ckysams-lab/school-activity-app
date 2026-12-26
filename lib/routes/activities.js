const { db } = require('../../db/database');
const { ADMIN_ROLES, STAFF_ROLES, isAdminRole, sendJson, sendCsv, escapeCsvCell, parseBody, requireAuth } = require('./helpers');
const {
  formatScheduleText,
  normalizeSchedule,
  normalizeTimeString,
  parseTimeToMinutes,
  activitiesClash,
  findStudentClashesForActivity,
} = require('./schedule');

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

function isInvalidTimeRange(startTime, endTime) {
  if (!startTime || !endTime) return false;
  const sMin = parseTimeToMinutes(startTime);
  const eMin = parseTimeToMinutes(endTime);
  if (sMin === null || eMin === null) return true;
  return sMin >= eMin;
}

function addDaysToIsoDate(isoDate, days) {
  const m = String(isoDate || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

async function createWeeklySessions(activityId, startDate, totalSessions = 1) {
  if (!startDate) return;
  const count = Math.min(30, Math.max(1, Number(totalSessions) || 1));
  const rows = [];
  for (let i = 0; i < count; i++) {
    const no = i + 1;
    const dateStr = addDaysToIsoDate(startDate, i * 7);
    const topic = no === 1 ? '第1課：開班導學與基礎入門' : `第${no}課`;
    rows.push([activityId, no, dateStr, topic]);
  }
  await db.batchInsert('class_sessions', ['activity_id', 'session_no', 'session_date', 'topic'], rows);
}

async function enrichActivity(row, currentUserId) {
  const counts = await db.get(`
    SELECT
      CAST(COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS INTEGER) AS approved_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS INTEGER) AS pending_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END), 0) AS INTEGER) AS waitlisted_count
    FROM registrations
    WHERE activity_id = ?
  `, [row.id]);

  const sessRow = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM class_sessions WHERE activity_id = ?', [row.id]);
  const sessionCount = Number(sessRow?.cnt || 0);

  let myRegistration = null;
  let myClashes = [];
  if (currentUserId) {
    myRegistration = (await db.get(`
      SELECT id, status, review_comment, created_at
      FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status != 'cancelled'
      ORDER BY id DESC LIMIT 1
    `, [row.id, currentUserId])) || null;

    myClashes = await findStudentClashesForActivity(db, currentUserId, row);
  }

  const capacity = Number(row.capacity) || 0;
  const approvedCount = Number(counts?.approved_count || 0);
  const reservedSpots = Math.min(Math.max(0, Number(row.reserved_spots) || 0), Math.max(0, capacity - 1));
  const generalCapacity = Math.max(0, capacity - reservedSpots);
  const generalRemaining = Math.max(0, generalCapacity - approvedCount);
  const reservedRemaining = Math.max(0, capacity - Math.max(approvedCount, generalCapacity));

  return {
    ...row,
    capacity,
    reserved_spots: reservedSpots,
    general_capacity: generalCapacity,
    approved_count: approvedCount,
    pending_count: Number(counts?.pending_count || 0),
    waitlisted_count: Number(counts?.waitlisted_count || 0),
    remaining_spots: Math.max(0, capacity - approvedCount),
    general_remaining: generalRemaining,
    reserved_remaining: reservedRemaining,
    session_count: sessionCount,
    my_registration: myRegistration,
    my_clashes: myClashes,
  };
}

async function handleActivityRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/activities/import-template.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const headers = ['課程名稱', '類別', '授課老師', '每週上課日', '開始時間', '結束時間', '上課地點', '開課日期', '結課日期', '總堂數', '名額上限', '零錄取預留名額', '是否需審核', '課程簡介'];
    const sampleRows = [
      ['校園合唱團與聲樂訓練', '藝術美術', '蘇婉清老師', '星期二', '16:00', '17:30', '音樂室 102', '2026-12-22', '2027-01-26', '6', '25', '2', '是', '訓練發聲技巧與多聲部合唱，參加校際音樂節演出。'],
      ['趣味奧數與邏輯思維班', '學科競賽', '林明遠老師', '星期四', '16:00', '17:15', '教學樓 305', '2026-12-24', '2027-01-28', '6', '18', '2', '否', '透過趣味數學遊戲培養解題思維與邏輯能力。'],
    ];
    const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    return sendCsv(res, '活動課程匯入範本.csv', csv);
  }

  if (pathname === '/api/activities/import-csv' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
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
      total_sessions: ['總堂數', '堂數', '課次數', 'total_sessions', 'sessions'],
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

    const allTeachers = await db.all("SELECT id, username, name FROM users WHERE role IN ('admin', 'principal', 'office_staff', 'teacher')");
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
      let start_time = normalizeTimeString(getVal('start_time'));
      let end_time = normalizeTimeString(getVal('end_time'));
      const rawSchedule = getVal('schedule_text');

      if ((!day_of_week || !start_time || !end_time) && rawSchedule) {
        const parsed = normalizeSchedule({ schedule_text: rawSchedule, day_of_week, start_time, end_time });
        day_of_week = day_of_week || parsed.day_of_week;
        start_time = start_time || parsed.start_time;
        end_time = end_time || parsed.end_time;
      }

      if (isInvalidTimeRange(start_time, end_time)) {
        errors.push({ row: rowNum, message: `《${title}》結束時間必須晚於開始時間，已跳過` });
        continue;
      }

      const schedule_text = formatScheduleText(day_of_week, start_time, end_time, rawSchedule);

      let teacher_id = user.id;
      if (isAdminRole(user.role)) {
        const teacherVal = getVal('teacher');
        if (teacherVal) {
          const matched = allTeachers.find(
            (t) => t.name === teacherVal || t.username === teacherVal || t.name.includes(teacherVal)
          );
          if (matched) teacher_id = matched.id;
        }
      }

      const resInsert = await db.run(`
        INSERT INTO activities (
          title, category, description, teacher_id, location, schedule_text,
          day_of_week, start_time, end_time,
          start_date, end_date, capacity, reserved_spots, require_approval, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
      `, [
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, user.id,
      ]);
      const newId = Number(resInsert.lastInsertRowid);
      if (start_date) {
        const totalSessions = Number(getVal('total_sessions')) || 1;
        await createWeeklySessions(newId, start_date, totalSessions);
      }

      const created = await db.get(`
        SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
        FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
      `, [newId]);
      imported.push(await enrichActivity(created, null));
    }

    return sendJson(res, 200, {
      importedCount: imported.length,
      skippedCount: errors.length,
      errors,
      activities: imported,
    });
  }

  if (pathname === '/api/activities' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;

    const category = urlObj.searchParams.get('category') || '';
    const keyword = (urlObj.searchParams.get('q') || '').trim();
    const mineOnly = urlObj.searchParams.get('mine') === '1';

    // 單一聚合查詢取代 N+1（原本 22 門課會發出 45+ 條 SQL，現在僅需 1 條！）
    let sql = `
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone,
             COALESCE(rc.approved_count, 0) AS approved_count,
             COALESCE(rc.pending_count, 0) AS pending_count,
             COALESCE(rc.waitlisted_count, 0) AS waitlisted_count,
             COALESCE(sc.session_count, 0) AS session_count
      FROM activities a
      JOIN users u ON u.id = a.teacher_id
      LEFT JOIN (
        SELECT activity_id,
          CAST(COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS INTEGER) AS approved_count,
          CAST(COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS INTEGER) AS pending_count,
          CAST(COALESCE(SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END), 0) AS INTEGER) AS waitlisted_count
        FROM registrations
        GROUP BY activity_id
      ) rc ON rc.activity_id = a.id
      LEFT JOIN (
        SELECT activity_id, CAST(COUNT(*) AS INTEGER) AS session_count
        FROM class_sessions
        GROUP BY activity_id
      ) sc ON sc.activity_id = a.id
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

    const studentRegsPromise = user.role === 'student'
      ? db.all(`
          SELECT r.id, r.activity_id, r.status, r.review_comment, r.created_at,
                 a.title, a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.start_date, a.end_date
          FROM registrations r
          JOIN activities a ON a.id = r.activity_id
          WHERE r.student_id = ? AND r.status != 'cancelled'
          ORDER BY r.id DESC
        `, [user.id])
      : Promise.resolve([]);

    const [rows, studentRegs] = await Promise.all([db.all(sql, params), studentRegsPromise]);

    const myRegByActId = new Map();
    const activeStudentRegs = [];
    for (const sr of studentRegs) {
      if (!myRegByActId.has(sr.activity_id)) {
        myRegByActId.set(sr.activity_id, {
          id: sr.id,
          status: sr.status,
          review_comment: sr.review_comment,
          created_at: sr.created_at,
        });
      }
      if (['approved', 'pending', 'waitlisted'].includes(sr.status)) {
        activeStudentRegs.push(sr);
      }
    }

    const activities = rows.map((row) => {
      const capacity = Number(row.capacity) || 0;
      const approvedCount = Number(row.approved_count) || 0;
      const reservedSpots = Math.min(Math.max(0, Number(row.reserved_spots) || 0), Math.max(0, capacity - 1));
      const generalCapacity = Math.max(0, capacity - reservedSpots);
      const generalRemaining = Math.max(0, generalCapacity - approvedCount);
      const reservedRemaining = Math.max(0, capacity - Math.max(approvedCount, generalCapacity));

      let myClashes = [];
      if (user.role === 'student' && activeStudentRegs.length > 0) {
        myClashes = activeStudentRegs
          .filter((other) => Number(other.activity_id) !== Number(row.id) && activitiesClash(row, { ...other, id: other.activity_id }))
          .map((other) => ({
            registration_id: other.id,
            activity_id: other.activity_id,
            activity_title: other.title,
            registration_status: other.status,
            schedule_text: other.schedule_text,
          }));
      }

      return {
        ...row,
        capacity,
        reserved_spots: reservedSpots,
        general_capacity: generalCapacity,
        approved_count: approvedCount,
        pending_count: Number(row.pending_count) || 0,
        waitlisted_count: Number(row.waitlisted_count) || 0,
        remaining_spots: Math.max(0, capacity - approvedCount),
        general_remaining: generalRemaining,
        reserved_remaining: reservedRemaining,
        session_count: Number(row.session_count) || 0,
        my_registration: user.role === 'student' ? (myRegByActId.get(row.id) || null) : null,
        my_clashes: myClashes,
      };
    });

    return sendJson(res, 200, { activities });
  }

  if (pathname === '/api/activities' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const title = (body.title || '').trim();
    const category = (body.category || '社團拓展').trim();
    const description = (body.description || '').trim();
    const teacher_id = user.role === 'teacher' ? user.id : Number(body.teacher_id || user.id);
    const location = (body.location || '').trim();
    const day_of_week = body.day_of_week ? Number(body.day_of_week) : null;
    const start_time = normalizeTimeString(body.start_time || '');
    const end_time = normalizeTimeString(body.end_time || '');
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text || '').trim());
    const start_date = (body.start_date || '').trim();
    const end_date = (body.end_date || '').trim();
    const capacity = Math.max(1, Number(body.capacity) || 20);
    const reserved_spots = Math.min(Math.max(0, Number(body.reserved_spots) || 0), Math.max(0, capacity - 1));
    const require_approval = body.require_approval ? 1 : 0;

    if (!title) {
      return sendJson(res, 400, { error: '請輸入活動課程名稱' });
    }
    if (isInvalidTimeRange(start_time, end_time)) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    const result = await db.run(`
      INSERT INTO activities (
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `, [
      title, category, description, teacher_id, location, schedule_text,
      day_of_week, start_time, end_time,
      start_date, end_date, capacity, reserved_spots, require_approval, user.id,
    ]);

    const newId = Number(result.lastInsertRowid);
    if (start_date) {
      const totalSessions = Math.min(30, Math.max(1, Number(body.total_sessions) || 1));
      await createWeeklySessions(newId, start_date, totalSessions);
    }

    const created = await db.get(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `, [newId]);

    return sendJson(res, 201, { activity: await enrichActivity(created, null) });
  }

  const actMatch = pathname.match(/^\/api\/activities\/(\d+)$/);
  if (actMatch && req.method === 'PUT') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const id = Number(actMatch[1]);
    const existing = await db.get('SELECT * FROM activities WHERE id = ?', [id]);
    if (!existing) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && Number(existing.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能編輯自己負責的活動課程' });
    }

    const body = await parseBody(req);
    const title = (body.title ?? existing.title).trim();
    const category = (body.category ?? existing.category).trim();
    const description = (body.description ?? existing.description).trim();
    const teacher_id = isAdminRole(user.role) && body.teacher_id ? Number(body.teacher_id) : existing.teacher_id;
    const location = (body.location ?? existing.location).trim();
    const day_of_week = body.day_of_week !== undefined ? (body.day_of_week ? Number(body.day_of_week) : null) : existing.day_of_week;
    const start_time = normalizeTimeString(body.start_time ?? existing.start_time ?? '');
    const end_time = normalizeTimeString(body.end_time ?? existing.end_time ?? '');
    const schedule_text = formatScheduleText(day_of_week, start_time, end_time, (body.schedule_text ?? existing.schedule_text).trim());
    const start_date = (body.start_date ?? existing.start_date).trim();
    const end_date = (body.end_date ?? existing.end_date).trim();
    const capacity = body.capacity !== undefined ? Math.max(1, Number(body.capacity)) : existing.capacity;
    const rawReserved = body.reserved_spots !== undefined ? Number(body.reserved_spots) : (existing.reserved_spots || 0);
    const reserved_spots = Math.min(Math.max(0, rawReserved || 0), Math.max(0, capacity - 1));
    const require_approval = body.require_approval !== undefined ? (body.require_approval ? 1 : 0) : existing.require_approval;
    const status = ['open', 'closed', 'completed'].includes(body.status) ? body.status : existing.status;

    if (isInvalidTimeRange(start_time, end_time)) {
      return sendJson(res, 400, { error: '下課時間必須晚於上課時間' });
    }

    await db.run(`
      UPDATE activities
      SET title = ?, category = ?, description = ?, teacher_id = ?, location = ?,
          schedule_text = ?, day_of_week = ?, start_time = ?, end_time = ?,
          start_date = ?, end_date = ?, capacity = ?, reserved_spots = ?,
          require_approval = ?, status = ?
      WHERE id = ?
    `, [
      title, category, description, teacher_id, location,
      schedule_text, day_of_week, start_time, end_time,
      start_date, end_date, capacity, reserved_spots, require_approval, status, id,
    ]);

    const updated = await db.get(`
      SELECT a.*, u.name AS teacher_name, u.phone AS teacher_phone
      FROM activities a JOIN users u ON u.id = a.teacher_id WHERE a.id = ?
    `, [id]);
    return sendJson(res, 200, { activity: await enrichActivity(updated, null) });
  }

  if (actMatch && req.method === 'DELETE') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;
    const id = Number(actMatch[1]);
    await db.run('DELETE FROM activities WHERE id = ?', [id]);
    return sendJson(res, 200, { ok: true });
  }

  const sessMatch = pathname.match(/^\/api\/activities\/(\d+)\/sessions$/);
  if (sessMatch && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const sessions = await db.all(`
      SELECT s.*,
        (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'present') AS present_count,
        (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'late') AS late_count,
        (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'leave') AS leave_count,
        (SELECT CAST(COUNT(*) AS INTEGER) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status = 'absent') AS absent_count
      FROM class_sessions s
      WHERE s.activity_id = ?
      ORDER BY s.session_no ASC, s.session_date ASC
    `, [activityId]);
    return sendJson(res, 200, { sessions });
  }

  if (sessMatch && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const activityId = Number(sessMatch[1]);
    const activity = await db.get('SELECT * FROM activities WHERE id = ?', [activityId]);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && Number(activity.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能為自己負責的課程新增課次' });
    }

    const body = await parseBody(req);
    const session_date = (body.session_date || '').trim();
    const topic = (body.topic || '').trim();
    if (!session_date) return sendJson(res, 400, { error: '請選擇上課日期' });

    const maxRow = await db.get('SELECT CAST(COALESCE(MAX(session_no), 0) AS INTEGER) AS m FROM class_sessions WHERE activity_id = ?', [activityId]);
    const nextNo = Number(body.session_no) || Number(maxRow?.m || 0) + 1;

    const result = await db.run(`
      INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
      VALUES (?, ?, ?, ?)
    `, [activityId, nextNo, session_date, topic || `第${nextNo}課`]);

    const created = await db.get('SELECT * FROM class_sessions WHERE id = ?', [Number(result.lastInsertRowid)]);
    return sendJson(res, 201, { session: created });
  }

  const sessDeleteMatch = pathname.match(/^\/api\/activities\/(\d+)\/sessions\/(\d+)$/);
  if (sessDeleteMatch && req.method === 'DELETE') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const activityId = Number(sessDeleteMatch[1]);
    const sessionId = Number(sessDeleteMatch[2]);
    const activity = await db.get('SELECT * FROM activities WHERE id = ?', [activityId]);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (user.role === 'teacher' && Number(activity.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能刪除自己負責課程的課次' });
    }
    await db.run('DELETE FROM class_sessions WHERE id = ? AND activity_id = ?', [sessionId, activityId]);
    return sendJson(res, 200, { ok: true });
  }

  return false;
}

module.exports = { handleActivityRoutes };

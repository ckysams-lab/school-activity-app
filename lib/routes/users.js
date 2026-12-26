const { db, hashPassword } = require('../../db/database');
const {
  ADMIN_ROLES,
  STAFF_ROLES,
  generateUniquePassword,
  sendJson,
  sendCsv,
  escapeCsvCell,
  parseBody,
  requireAuth,
} = require('./helpers');

const ROLE_LABELS_ZH = {
  admin: '系統管理員',
  principal: '校長',
  office_staff: '校務處職員',
  teacher: '授課老師',
  student: '學生／家長',
};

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

function parseStaffRole(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return 'teacher';
  if (['principal', '校長', '正校長', '副校長'].includes(s) || s.includes('校長')) return 'principal';
  if (['office_staff', 'office', 'staff', '校務處', '校務處職員', '書記', '文員', '行政'].includes(s) || s.includes('校務處')) {
    return 'office_staff';
  }
  if (['admin', '管理員', '系統管理員', '教務處', '科主任'].includes(s)) return 'admin';
  if (['teacher', '老師', '教師', '授課老師', '帶隊老師', '導師'].includes(s) || s.includes('老師')) return 'teacher';
  return null;
}

async function handleUserRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/admin/students/import-template.csv — 下載 WebSAMS 學生名單匯入 CSV 範本
  if (pathname === '/api/admin/students/import-template.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const headers = ['班別', '學號', '學生姓名', '登入帳號(留空自動產生)', '家長聯絡電話', '初始密碼(留空自動產生)'];
    const sampleRows = [
      ['1A', '01', '陳小明', '', '陳媽媽 91234567', ''],
      ['1A', '02', '林詩雅', '', '林爸爸 92345678', ''],
      ['5B', '12', '黃梓軒', 'stu_5b12', '黃媽媽 93456789', ''],
    ];
    const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    return sendCsv(res, '全校學生名單匯入範本_WebSAMS.csv', csv);
  }

  // POST /api/admin/students/import-csv — CSV 批次匯入全校學生名單（相容 WebSAMS 欄位）
  if (pathname === '/api/admin/students/import-csv' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const csvText = String(body.csvText || '');
    if (!csvText.trim()) {
      return sendJson(res, 400, { error: '請上傳或貼上學生名單 CSV 內容' });
    }

    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return sendJson(res, 400, { error: 'CSV 檔案至少需要包含 1 列標題及 1 列學生資料' });
    }

    const headerAliases = {
      grade_class: ['班別', '年級班別', '班級', 'class', 'class_name', 'grade_class'],
      class_no: ['學號', '班號', '座號', 'class_no', 'classno', 'student_no', 'no'],
      name: ['學生姓名', '中文姓名', '姓名', 'name', 'ch_name', 'chinese_name'],
      username: ['登入帳號(留空自動產生)', '登入帳號', '用戶名稱', '帳號', 'username', 'strn', 'regno'],
      phone: ['家長聯絡電話', '聯絡電話', '家長電話', '電話', 'phone', 'mobile', 'tel'],
      password: ['初始密碼(留空自動產生)', '初始密碼', '密碼', 'password'],
    };

    const rawHeaders = rows[0].map((h) => h.trim().toLowerCase());
    const colIndex = {};
    for (const [field, aliases] of Object.entries(headerAliases)) {
      const idx = rawHeaders.findIndex((h) => aliases.some((a) => a.toLowerCase() === h));
      if (idx !== -1) colIndex[field] = idx;
    }

    if (colIndex.name === undefined) {
      return sendJson(res, 400, { error: 'CSV 標題列缺少必要欄位「學生姓名／姓名」（可先下載範本查看格式）' });
    }

    const existingRows = await db.all('SELECT username FROM users');
    const existingSet = new Set(existingRows.map((r) => String(r.username).toLowerCase()));

    const toInsert = [];
    const credentials = [];
    const errors = [];
    let autoCounter = 1;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const getVal = (field) => (colIndex[field] !== undefined ? (r[colIndex[field]] || '').trim() : '');

      const name = getVal('name');
      if (!name) {
        errors.push({ row: rowNum, message: '學生姓名為空，已跳過' });
        continue;
      }

      const grade_class = getVal('grade_class');
      const class_no = getVal('class_no');
      const phone = getVal('phone');
      const rawPassword = getVal('password');
      let username = getVal('username');

      if (!username) {
        const cleanClass = grade_class.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        const cleanNo = class_no.replace(/[^a-zA-Z0-9]/g, '').padStart(2, '0');
        let base = cleanClass && cleanNo ? `${cleanClass}${cleanNo}` : `stu_${String(autoCounter++).padStart(4, '0')}`;
        let candidate = base;
        let suffix = 1;
        while (existingSet.has(candidate.toLowerCase())) {
          candidate = `${base}_${suffix++}`;
        }
        username = candidate;
      } else if (existingSet.has(username.toLowerCase())) {
        errors.push({ row: rowNum, message: `學生「${name}」的帳號「${username}」已存在，已跳過` });
        continue;
      }

      const initialPassword = rawPassword.length >= 4 ? rawPassword : generateUniquePassword(6);
      const displayClass = grade_class && class_no && !grade_class.includes(class_no)
        ? `${grade_class} (${class_no})`
        : grade_class;

      existingSet.add(username.toLowerCase());
      toInsert.push([username, hashPassword(initialPassword), name, 'student', displayClass, phone, 1]);
      credentials.push({
        username,
        name,
        role: 'student',
        role_label: '學生／家長',
        grade_class: displayClass,
        phone,
        initialPassword,
      });
    }

    if (toInsert.length > 0) {
      await db.batchInsert(
        'users',
        ['username', 'password_hash', 'name', 'role', 'grade_class', 'phone', 'is_active'],
        toInsert,
        { chunkSize: 150 }
      );
    }

    return sendJson(res, 200, {
      importedCount: credentials.length,
      skippedCount: errors.length,
      errors,
      credentials,
    });
  }

  // POST /api/admin/system/reset-data — 一鍵清除 700 筆模擬資料或開啟新學期
  if (pathname === '/api/admin/system/reset-data' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const mode = body.mode === 'new_term' ? 'new_term' : 'demo_cleanup';

    await db.run('DELETE FROM notifications');
    await db.run('DELETE FROM followups');
    await db.run('DELETE FROM attendance_records');
    await db.run('DELETE FROM class_sessions');
    await db.run('DELETE FROM registrations');
    await db.run('DELETE FROM activities');

    let removedUsers = 0;
    if (mode === 'demo_cleanup') {
      const demoTeachers = [
        'teacher_lin', 'teacher_su', 'teacher_zhou', 'teacher_ho',
        'teacher_wong', 'teacher_chan', 'teacher_cheung', 'teacher_lau',
        'teacher_ng', 'teacher_tsang', 'teacher_leung', 'teacher_kwok',
      ];
      const placeholders = demoTeachers.map(() => '?').join(',');
      const resDel = await db.run(
        `DELETE FROM users WHERE id != ? AND (role = 'student' OR username IN (${placeholders}))`,
        [user.id, ...demoTeachers]
      );
      removedUsers = Number(resDel.changes || 0);
    }

    return sendJson(res, 200, {
      ok: true,
      mode,
      removedUsers,
      message: mode === 'demo_cleanup'
        ? '已清除所有模擬課程、報名、考勤、學生及預設示範老師資料（已保留你的管理員與自建教職員帳號）。'
        : '已清空舊學期課程、報名、考勤與跟進紀錄（已保留全部教職員與學生帳號）。',
    });
  }

  // GET /api/admin/users/import-template.csv — 下載教職員批次匯入 CSV 範本
  if (pathname === '/api/admin/users/import-template.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const headers = ['用戶名稱', '姓名', '角色', '部門／職銜', '聯絡電話', '初始密碼(留空自動產生)'];
    const sampleRows = [
      ['principal_chan', '陳校長', '校長', '校長室', '91000000', ''],
      ['office_wong', '黃書記', '校務處職員', '校務處', '91000010', ''],
      ['teacher_lee', '李老師', '授課老師', '體育科組', '91001020', ''],
    ];
    const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    return sendCsv(res, '教職員帳號匯入範本.csv', csv);
  }

  // POST /api/admin/users/import-csv — CSV 批次匯入教職員並自動產生獨立初始密碼
  if (pathname === '/api/admin/users/import-csv' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const csvText = String(body.csvText || '');
    if (!csvText.trim()) {
      return sendJson(res, 400, { error: '請上傳或貼上 CSV 內容' });
    }

    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return sendJson(res, 400, { error: 'CSV 檔案至少需要包含 1 列標題及 1 列教職員資料' });
    }

    const headerAliases = {
      username: ['用戶名稱', '帳號', '登入帳號', 'username', 'account'],
      name: ['姓名', '名稱', '老師姓名', 'name'],
      role: ['角色', '身份', '職位角色', 'role'],
      grade_class: ['部門／職銜', '部門', '職銜', '科組', 'grade_class', 'department'],
      phone: ['聯絡電話', '電話', 'phone'],
      password: ['初始密碼(留空自動產生)', '初始密碼', '密碼', 'password'],
    };

    const rawHeaders = rows[0].map((h) => h.trim().toLowerCase());
    const colIndex = {};
    for (const [field, aliases] of Object.entries(headerAliases)) {
      const idx = rawHeaders.findIndex((h) => aliases.some((a) => a.toLowerCase() === h));
      if (idx !== -1) colIndex[field] = idx;
    }

    if (colIndex.username === undefined || colIndex.name === undefined) {
      return sendJson(res, 400, { error: 'CSV 標題列缺少必要欄位「用戶名稱」或「姓名」（可先下載範本查看格式）' });
    }

    const existingRows = await db.all('SELECT username FROM users');
    const existingSet = new Set(existingRows.map((r) => String(r.username).toLowerCase()));

    const credentials = [];
    const errors = [];

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const getVal = (field) => (colIndex[field] !== undefined ? (r[colIndex[field]] || '').trim() : '');

      const username = getVal('username');
      const name = getVal('name');
      if (!username || !name) {
        errors.push({ row: rowNum, message: '用戶名稱或姓名為空，已跳過' });
        continue;
      }
      if (existingSet.has(username.toLowerCase())) {
        errors.push({ row: rowNum, message: `帳號「${username}」已存在，已跳過` });
        continue;
      }

      const role = parseStaffRole(getVal('role'));
      if (!role || !STAFF_ROLES.includes(role)) {
        errors.push({ row: rowNum, message: `帳號「${username}」的角色無效（請填：校長／校務處職員／授課老師／系統管理員），已跳過` });
        continue;
      }

      const grade_class = getVal('grade_class');
      const phone = getVal('phone');
      const rawPassword = getVal('password');
      const initialPassword = rawPassword.length >= 4 ? rawPassword : generateUniquePassword(8);

      await db.run(`
        INSERT INTO users (username, password_hash, name, role, grade_class, phone, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `, [username, hashPassword(initialPassword), name, role, grade_class, phone]);

      existingSet.add(username.toLowerCase());
      credentials.push({
        username,
        name,
        role,
        role_label: ROLE_LABELS_ZH[role] || role,
        grade_class,
        phone,
        initialPassword,
      });
    }

    return sendJson(res, 200, {
      importedCount: credentials.length,
      skippedCount: errors.length,
      errors,
      credentials,
    });
  }

  // GET /api/admin/users — 教職員帳號列表
  if (pathname === '/api/admin/users' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const roleFilter = urlObj.searchParams.get('role') || 'staff';
    const keyword = (urlObj.searchParams.get('q') || '').trim().toLowerCase();

    let sql = `
      SELECT id, username, name, role, grade_class, phone, is_active, last_login_at, created_at
      FROM users
      WHERE 1=1
    `;
    const params = [];

    if (roleFilter === 'staff') {
      sql += " AND role IN ('admin', 'principal', 'office_staff', 'teacher')";
    } else if (roleFilter && roleFilter !== 'all') {
      sql += ' AND role = ?';
      params.push(roleFilter);
    }

    sql += `
      ORDER BY CASE role
        WHEN 'principal' THEN 1
        WHEN 'admin' THEN 2
        WHEN 'office_staff' THEN 3
        WHEN 'teacher' THEN 4
        ELSE 5
      END, id ASC
    `;

    const [rawUsers, allStaff] = await Promise.all([
      db.all(sql, params),
      db.all(`SELECT role, is_active FROM users WHERE role IN ('admin', 'principal', 'office_staff', 'teacher')`),
    ]);
    let users = rawUsers;
    const summary = {
      totalStaff: allStaff.length,
      principalCount: allStaff.filter((u) => u.role === 'principal').length,
      officeStaffCount: allStaff.filter((u) => u.role === 'office_staff').length,
      teacherCount: allStaff.filter((u) => u.role === 'teacher').length,
      adminCount: allStaff.filter((u) => u.role === 'admin').length,
      activeCount: allStaff.filter((u) => Number(u.is_active ?? 1) === 1).length,
    };

    if (keyword) {
      users = users.filter(
        (u) =>
          String(u.name || '').toLowerCase().includes(keyword) ||
          String(u.username || '').toLowerCase().includes(keyword) ||
          String(u.grade_class || '').toLowerCase().includes(keyword)
      );
    }

    return sendJson(res, 200, { users, summary });
  }

  // POST /api/admin/users — 新增單一教職員帳號（留空密碼自動產生獨立密碼）
  if (pathname === '/api/admin/users' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const username = (body.username || '').trim();
    const name = (body.name || '').trim();
    const role = STAFF_ROLES.includes(body.role) ? body.role : '';
    const grade_class = (body.grade_class || '').trim();
    const phone = (body.phone || '').trim();
    const rawPassword = String(body.password || '').trim();

    if (!username || !name || !role) {
      return sendJson(res, 400, { error: '用戶名稱、姓名及角色為必填項目' });
    }
    if (rawPassword && rawPassword.length < 4) {
      return sendJson(res, 400, { error: '密碼長度至少需要 4 個字元' });
    }

    const exists = await db.get('SELECT id FROM users WHERE username = ?', [username]);
    if (exists) {
      return sendJson(res, 409, { error: '此用戶名稱已存在，請更換其他帳號名稱' });
    }

    const initialPassword = rawPassword || generateUniquePassword(8);
    const result = await db.run(`
      INSERT INTO users (username, password_hash, name, role, grade_class, phone, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `, [username, hashPassword(initialPassword), name, role, grade_class, phone]);

    const created = await db.get(
      'SELECT id, username, name, role, grade_class, phone, is_active, last_login_at, created_at FROM users WHERE id = ?',
      [Number(result.lastInsertRowid)]
    );
    return sendJson(res, 201, { user: created, initialPassword });
  }

  // PUT /api/admin/users/:id — 編輯教職員角色／資料／停用或啟用
  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userMatch && req.method === 'PUT') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const targetId = Number(userMatch[1]);
    const existing = await db.get('SELECT * FROM users WHERE id = ?', [targetId]);
    if (!existing) return sendJson(res, 404, { error: '找不到此帳號' });

    const body = await parseBody(req);
    const name = (body.name ?? existing.name).trim();
    const role = body.role && [...STAFF_ROLES, 'student'].includes(body.role) ? body.role : existing.role;
    const grade_class = (body.grade_class ?? existing.grade_class ?? '').trim();
    const phone = (body.phone ?? existing.phone ?? '').trim();
    const is_active = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);

    if (Number(targetId) === Number(user.id) && is_active === 0) {
      return sendJson(res, 400, { error: '無法停用目前正在登入的帳號' });
    }

    await db.run(`
      UPDATE users
      SET name = ?, role = ?, grade_class = ?, phone = ?, is_active = ?
      WHERE id = ?
    `, [name, role, grade_class, phone, is_active, targetId]);

    if (is_active === 0) {
      await db.run('DELETE FROM auth_sessions WHERE user_id = ?', [targetId]);
    }

    const updated = await db.get(
      'SELECT id, username, name, role, grade_class, phone, is_active, last_login_at, created_at FROM users WHERE id = ?',
      [targetId]
    );
    return sendJson(res, 200, { user: updated });
  }

  // POST /api/admin/users/:id/reset-password — 重設單一教職員獨立密碼
  const resetMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
  if (resetMatch && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const targetId = Number(resetMatch[1]);
    const existing = await db.get('SELECT id, username, name FROM users WHERE id = ?', [targetId]);
    if (!existing) return sendJson(res, 404, { error: '找不到此帳號' });

    const body = await parseBody(req);
    const customPass = String(body.password || '').trim();
    if (customPass && customPass.length < 4) {
      return sendJson(res, 400, { error: '新密碼長度至少需要 4 個字元' });
    }

    const newPassword = customPass || generateUniquePassword(8);
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), targetId]);
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', [targetId]);

    return sendJson(res, 200, {
      ok: true,
      username: existing.username,
      name: existing.name,
      newPassword,
    });
  }

  // POST /api/admin/users/batch-reset-passwords — 一鍵為所有現有教職員（除目前登入者）重新產生獨立隨機密碼
  if (pathname === '/api/admin/users/batch-reset-passwords' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const staffList = await db.all(`
      SELECT id, username, name, role, grade_class, phone
      FROM users
      WHERE role IN ('principal', 'office_staff', 'teacher') AND is_active = 1
      ORDER BY CASE role WHEN 'principal' THEN 1 WHEN 'office_staff' THEN 2 ELSE 3 END, id ASC
    `);

    const credentials = [];
    for (const s of staffList) {
      if (Number(s.id) === Number(user.id)) continue;
      const newPassword = generateUniquePassword(8);
      await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), s.id]);
      await db.run('DELETE FROM auth_sessions WHERE user_id = ?', [s.id]);
      credentials.push({
        username: s.username,
        name: s.name,
        role: s.role,
        role_label: ROLE_LABELS_ZH[s.role] || s.role,
        grade_class: s.grade_class || '',
        phone: s.phone || '',
        initialPassword: newPassword,
      });
    }

    return sendJson(res, 200, { ok: true, count: credentials.length, credentials });
  }

  // GET /api/admin/login-logs — 查詢系統登入紀錄
  if (pathname === '/api/admin/login-logs' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const roleFilter = urlObj.searchParams.get('role') || 'all';
    const statusFilter = urlObj.searchParams.get('status') || 'all';
    const keyword = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
    const limit = Math.min(500, Math.max(20, Number(urlObj.searchParams.get('limit')) || 200));

    let sql = 'SELECT * FROM login_logs WHERE 1=1';
    const params = [];
    if (roleFilter && roleFilter !== 'all') {
      sql += ' AND role = ?';
      params.push(roleFilter);
    }
    if (statusFilter && statusFilter !== 'all') {
      sql += ' AND status = ?';
      params.push(statusFilter);
    }
    sql += ' ORDER BY id DESC LIMIT ?';
    params.push(limit);

    const todayPrefix = `${db.now().slice(0, 10)}%`;
    const [rawLogs, statsRow] = await Promise.all([
      db.all(sql, params),
      db.get(`
        SELECT
          CAST(COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS INTEGER) AS total_logins,
          CAST(COALESCE(SUM(CASE WHEN status = 'success' AND created_at LIKE ? THEN 1 ELSE 0 END), 0) AS INTEGER) AS today_logins,
          CAST(COUNT(DISTINCT CASE WHEN status = 'success' AND created_at LIKE ? THEN user_id ELSE NULL END) AS INTEGER) AS unique_today,
          CAST(COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS INTEGER) AS failed_logins
        FROM login_logs
      `, [todayPrefix, todayPrefix]),
    ]);

    let logs = rawLogs;
    if (keyword) {
      logs = logs.filter(
        (l) =>
          String(l.username || '').toLowerCase().includes(keyword) ||
          String(l.user_name || '').toLowerCase().includes(keyword) ||
          String(l.ip_address || '').toLowerCase().includes(keyword)
      );
    }

    const summary = {
      totalLogins: Number(statsRow?.total_logins || 0),
      todayLogins: Number(statsRow?.today_logins || 0),
      uniqueUsersToday: Number(statsRow?.unique_today || 0),
      failedLogins: Number(statsRow?.failed_logins || 0),
    };

    return sendJson(res, 200, { logs, summary });
  }

  // GET /api/exports/login-logs.csv — 匯出系統登入紀錄 CSV
  if (pathname === '/api/exports/login-logs.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, ADMIN_ROLES);
    if (!user) return;

    const rows = await db.all('SELECT * FROM login_logs ORDER BY id DESC LIMIT 1000');
    const headers = ['登入時間', '用戶名稱', '姓名', '角色', '登入結果', '說明', 'IP 位址', '裝置／瀏覽器'];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.created_at,
        r.username,
        r.user_name,
        ROLE_LABELS_ZH[r.role] || r.role || '-',
        r.status === 'success' ? '成功' : '失敗',
        r.reason,
        r.ip_address,
        r.user_agent,
      ].map(escapeCsvCell).join(','));
    }

    return sendCsv(res, '系統登入紀錄.csv', lines.join('\r\n'));
  }

  return false;
}

module.exports = { handleUserRoutes };

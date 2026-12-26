const { db, hashPassword, createNotification } = require('../../db/database');
const {
  ADMIN_ROLES,
  STAFF_ROLES,
  isAdminRole,
  generateUniquePassword,
  sendJson,
  sendCsv,
  escapeCsvCell,
  parseBody,
  requireAuth,
} = require('./helpers');
const { findStudentClashesForActivity, detectAllStudentClashes, normalizeSchedule } = require('./schedule');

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

function isBlankOrDeclineChoice(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return true;
  return [
    '無', '沒有', '不參加', '不報讀', '不報名', '不同意', '否', '拒絕', '略過',
    'n/a', 'na', 'none', 'no', 'disagree', 'decline', 'not join', '-', '--', 'nil',
  ].includes(s) || s.includes('不參加') || s.includes('不同意') || s.includes('不報讀');
}

function matchActivityByText(rawChoice, activities) {
  const clean = String(rawChoice || '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  // 1. 完全符合課程名稱
  let found = activities.find((a) => a.title.trim().toLowerCase() === lower);
  if (found) return found;
  // 2. eClass 選項文字包含完整課程名稱（例如「A1 週六羽毛球興趣班 (09:00-10:30)」）
  found = activities.find((a) => lower.includes(a.title.trim().toLowerCase()));
  if (found) return found;
  // 3. 課程名稱包含選項關鍵字（至少 2 字）
  if (lower.length >= 2) {
    found = activities.find((a) => a.title.trim().toLowerCase().includes(lower));
  }
  return found || null;
}

function extractPriorityFromHeader(header) {
  const h = String(header || '').trim().toLowerCase();
  const zhNum = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8 };
  const mZh = h.match(/(?:第)?([一二三四五六七八])(?:志願|選擇|選項|活動)/);
  if (mZh) return zhNum[mZh[1]] || null;
  const mNum = h.match(/(?:志願|選擇|選項|活動|choice|option|priority|pref)\s*#?\s*([1-9])/i);
  if (mNum) return Number(mNum[1]);
  return null;
}

async function getStudentStatsMap() {
  const rows = await db.all(`
    SELECT student_id,
      CAST(COUNT(*) AS INTEGER) AS total_applied,
      CAST(COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS INTEGER) AS approved_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS INTEGER) AS pending_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END), 0) AS INTEGER) AS waitlisted_count,
      CAST(COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS INTEGER) AS rejected_count
    FROM registrations
    WHERE status != 'cancelled'
    GROUP BY student_id
  `);
  const map = new Map();
  for (const r of rows) {
    map.set(r.student_id, {
      total_applied: Number(r.total_applied) || 0,
      approved_count: Number(r.approved_count) || 0,
      pending_count: Number(r.pending_count) || 0,
      waitlisted_count: Number(r.waitlisted_count) || 0,
      rejected_count: Number(r.rejected_count) || 0,
    });
  }
  return map;
}

async function promoteNextWaitlisted(activityId) {
  const activity = await db.get('SELECT * FROM activities WHERE id = ?', [activityId]);
  if (!activity) return null;

  const approvedRow = await db.get(
    "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'",
    [activityId]
  );
  const approvedCount = Number(approvedRow?.cnt || 0);

  if (approvedCount >= Number(activity.capacity)) return null;

  const reservedSpots = Math.min(Math.max(0, Number(activity.reserved_spots) || 0), Math.max(0, Number(activity.capacity) - 1));
  const generalCapacity = Math.max(0, Number(activity.capacity) - reservedSpots);
  const inReservedZone = approvedCount >= generalCapacity;

  let nextWait = null;
  if (inReservedZone) {
    nextWait = await db.get(`
      SELECT r.* FROM registrations r
      WHERE r.activity_id = ? AND r.status = 'waitlisted'
        AND NOT EXISTS (
          SELECT 1 FROM registrations r2 WHERE r2.student_id = r.student_id AND r2.status = 'approved'
        )
      ORDER BY r.priority_rank ASC, r.created_at ASC, r.id ASC
      LIMIT 1
    `, [activityId]);
  } else {
    nextWait = await db.get(`
      SELECT * FROM registrations
      WHERE activity_id = ? AND status = 'waitlisted'
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `, [activityId]);
  }

  if (!nextWait) return null;

  const targetStatus = activity.require_approval ? 'pending' : 'approved';
  const comment = activity.require_approval
    ? '名額空出，已從候補自動遞補至待審核隊列'
    : '名額空出，已從候補自動遞補並正式錄取';
  const reviewedAt = targetStatus === 'approved' ? db.now() : nextWait.reviewed_at;

  await db.run(`
    UPDATE registrations
    SET status = ?, review_comment = ?, reviewed_at = ?
    WHERE id = ?
  `, [targetStatus, comment, reviewedAt, nextWait.id]);

  await createNotification(
    nextWait.student_id,
    '候補自動遞補通知',
    `《${activity.title}》出現空餘名額，您已從候補名單自動遞補，目前狀態：${targetStatus === 'approved' ? '已正式錄取' : '待老師審核'}。`
  );

  if (targetStatus === 'pending') {
    await createNotification(
      activity.teacher_id,
      '候補遞補待審核',
      `《${activity.title}》候補學生 ${nextWait.student_name} 已自動遞補進入待審核清單，請及時處理。`
    );
  }

  return { registrationId: nextWait.id, studentName: nextWait.student_name, newStatus: targetStatus };
}

async function handleRegistrationRoutes(req, res, urlObj) {
  const { pathname } = urlObj;

  // GET /api/registrations/import-template.csv — 下載 eClass / Excel 報名名單匯入範本
  if (pathname === '/api/registrations/import-template.csv' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const singleMode = urlObj.searchParams.get('mode') === 'single';
    if (singleMode) {
      const headers = ['班別', '學號', '學生姓名', '家長聯絡電話', '簽署狀態', '參加意願', '備註'];
      const sampleRows = [
        ['5A', '01', '陳小明', '陳媽媽 91234567', '已簽署', '參加', '自備球拍'],
        ['5A', '02', '林詩雅', '林爸爸 92345678', '已簽署', '不參加', ''],
        ['5B', '08', '黃梓軒', '黃媽媽 93456789', '未簽署', '', ''],
      ];
      const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
      return sendCsv(res, 'eClass單一課程報名名單範本.csv', csv);
    }
    const headers = ['班別', '學號', '學生姓名', '家長聯絡電話', '活動課程', '備註'];
    const sampleRows = [
      ['5A', '01', '陳小明', '陳媽媽 91234567', '週六羽毛球興趣與雙打班', '希望安排星期六上午'],
      ['5A', '02', '林詩雅', '林爸爸 92345678', '水彩風景與繪本創作工坊', ''],
    ];
    const csv = [headers, ...sampleRows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    return sendCsv(res, 'eClass多課程報名名單範本.csv', csv);
  }

  // POST /api/registrations/import-csv — 智能匯入 eClass 電子通告回覆／Excel 報名名單 CSV
  if (pathname === '/api/registrations/import-csv' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const csvText = String(body.csvText || '');
    const defaultMode = ['auto', 'pending', 'approved'].includes(body.default_mode) ? body.default_mode : 'auto';
    const targetActivityId = body.activity_id ? Number(body.activity_id) : null;
    if (!csvText.trim()) {
      return sendJson(res, 400, { error: '請選擇 eClass 回覆 CSV 檔案或貼上內容' });
    }

    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return sendJson(res, 400, { error: 'CSV 檔案至少需要包含 1 列標題及 1 列學生報名回覆' });
    }

    const rawHeaders = rows[0].map((h) => h.trim());
    const lowerHeaders = rawHeaders.map((h) => h.toLowerCase());

    const headerAliases = {
      grade_class: ['班別', '年級班別', '班級', 'class', 'class name', 'class_name', 'grade_class'],
      class_no: ['學號', '班號', '座號', 'class number', 'class no.', 'class no', 'class_no', 'student_no', 'no'],
      student_name: ['學生姓名', '中文姓名', '姓名', 'student name', 'student_name', 'name', 'ch_name'],
      username: ['登入帳號', '用戶名稱', '帳號', 'username', 'strn', 'regno'],
      parent_contact: ['家長聯絡電話', '聯絡電話', '家長電話', '電話', 'parent_contact', 'phone', 'mobile', 'tel'],
      signed_status: ['簽署狀態', '回覆狀態', 'signed status', 'sign status', 'reply status'],
      consent: ['參加意願', '是否參加', '同意參加', '回覆', '家長回覆', 'reply', 'answer', 'consent', 'join'],
      activity: ['活動課程', '課程名稱', '報名項目', '擬參加活動', '參加活動', '活動名稱', '回覆內容', 'activity', 'course', 'activity_title'],
      priority_rank: ['志願序', '志願', '優先次序', 'priority', 'priority_rank'],
      status: ['報名狀態', '指定狀態', '錄取狀態', 'status'],
      note: ['報名備註', '備註', '家長備註', 'note', 'remarks', 'remark'],
    };

    const colIndex = {};
    for (const [field, aliases] of Object.entries(headerAliases)) {
      const idx = lowerHeaders.findIndex((h) => aliases.some((a) => a.toLowerCase() === h));
      if (idx !== -1) colIndex[field] = idx;
    }

    // 偵測 eClass 橫向多志願欄位（例如：第一志願、第二志願、第三志願、Choice 1、選擇 2...）
    const priorityCols = [];
    rawHeaders.forEach((h, idx) => {
      if (idx === colIndex.priority_rank) return;
      const p = extractPriorityFromHeader(h);
      if (p) priorityCols.push({ idx, priority: p, header: h });
    });

    if (colIndex.student_name === undefined) {
      return sendJson(res, 400, { error: 'CSV 標題列缺少「學生姓名／Student Name」欄位，請檢查檔案或先下載範本。' });
    }
    if (!targetActivityId && colIndex.activity === undefined && priorityCols.length === 0) {
      return sendJson(res, 400, {
        error: '請先在上方下拉選單「指定要匯入的活動課程」，或在 CSV 內包含「活動課程」欄位。',
      });
    }

    const teacherScopeSql = user.role === 'teacher' ? 'WHERE teacher_id = ?' : '';
    const teacherScopeParams = user.role === 'teacher' ? [user.id] : [];

    const [activities, existingStudents, existingRegs] = await Promise.all([
      db.all(`SELECT * FROM activities ${teacherScopeSql}`, teacherScopeParams),
      db.all("SELECT id, username, name, grade_class, phone FROM users WHERE role = 'student'"),
      db.all("SELECT activity_id, student_id, status FROM registrations WHERE status IN ('pending', 'approved', 'waitlisted')"),
    ]);

    if (!activities.length) {
      return sendJson(res, 400, { error: '系統內目前沒有任何活動課程，請先到「活動課程」建立或匯入課程，再匯入學生報名名單。' });
    }

    let targetActivity = null;
    if (targetActivityId) {
      targetActivity = activities.find((a) => Number(a.id) === targetActivityId) || null;
      if (!targetActivity) {
        return sendJson(res, 404, { error: '找不到指定的活動課程，或你無權管理該課程' });
      }
    }

    // 建立快速查詢索引
    const byUsername = new Map();
    const byClassAndName = new Map();
    const byName = new Map();
    for (const s of existingStudents) {
      byUsername.set(String(s.username).toLowerCase(), s);
      const clsKey = `${String(s.grade_class || '').trim().toLowerCase()}|${String(s.name).trim().toLowerCase()}`;
      byClassAndName.set(clsKey, s);
      const nKey = String(s.name).trim().toLowerCase();
      if (!byName.has(nKey)) byName.set(nKey, []);
      byName.get(nKey).push(s);
    }

    const allExistingUsernames = new Set(
      (await db.all('SELECT username FROM users')).map((u) => String(u.username).toLowerCase())
    );

    const activePairSet = new Set(existingRegs.map((r) => `${r.student_id}:${r.activity_id}`));
    const approvedCountByAct = new Map();
    for (const r of existingRegs) {
      if (r.status === 'approved') {
        approvedCountByAct.set(r.activity_id, (approvedCountByAct.get(r.activity_id) || 0) + 1);
      }
    }

    const statusParseMap = {
      '已錄取': 'approved', approved: 'approved', '錄取': 'approved',
      '待審核': 'pending', pending: 'pending',
      '候補中': 'waitlisted', '候補': 'waitlisted', waitlisted: 'waitlisted',
    };

    const regsToInsert = [];
    const errors = [];
    let newStudentsCreated = 0;
    let skippedCount = 0;
    let autoStuCounter = 1;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const getVal = (field) => (colIndex[field] !== undefined ? (r[colIndex[field]] || '').trim() : '');

      // 若為 eClass 電子通告匯出檔且標記為「未簽署」，自動略過
      const signedStatus = getVal('signed_status').toLowerCase();
      if (signedStatus && ['未簽署', 'unsigned', 'not signed', '待簽署'].includes(signedStatus)) {
        skippedCount++;
        continue;
      }

      const studentName = getVal('student_name');
      if (!studentName) {
        errors.push({ row: rowNum, message: '學生姓名為空，已略過' });
        skippedCount++;
        continue;
      }

      const rawClass = getVal('grade_class');
      const classNo = getVal('class_no');
      const displayClass = rawClass && classNo && !rawClass.includes(classNo) ? `${rawClass} (${classNo})` : rawClass;
      const parentContact = getVal('parent_contact');
      const note = getVal('note');
      const explicitStatus = statusParseMap[getVal('status').toLowerCase()] || null;
      const explicitPriority = Math.min(10, Math.max(1, Number(getVal('priority_rank')) || 1));

      // 收集本列所有報讀課程（支援：1. 指定單一課程模式；2. 多志願／單欄多選模式）
      const choices = [];
      if (targetActivity) {
        // 單一活動課程獨立 eClass 通告模式：若有「參加意願／回覆」欄且為不參加，則自動略過
        const consentVal = getVal('consent');
        if (consentVal && isBlankOrDeclineChoice(consentVal)) {
          skippedCount++;
          continue;
        }
        choices.push({ activityObj: targetActivity, text: targetActivity.title, priority: explicitPriority });
      } else {
        if (priorityCols.length > 0) {
          for (const pc of priorityCols) {
            const cellVal = (r[pc.idx] || '').trim();
            if (isBlankOrDeclineChoice(cellVal)) continue;
            choices.push({ text: cellVal, priority: pc.priority });
          }
        }
        if (colIndex.activity !== undefined) {
          const cellVal = getVal('activity');
          if (!isBlankOrDeclineChoice(cellVal)) {
            const parts = cellVal.split(/[;；、|\r\n]+/).map((p) => p.trim()).filter(Boolean);
            const expanded = [];
            for (const part of parts) {
              if (matchActivityByText(part, activities)) {
                expanded.push(part);
              } else if (part.includes(',')) {
                const sub = part.split(',').map((x) => x.trim()).filter(Boolean);
                if (sub.some((x) => matchActivityByText(x, activities))) {
                  expanded.push(...sub);
                } else {
                  expanded.push(part);
                }
              } else {
                expanded.push(part);
              }
            }
            expanded.forEach((txt, idx) => {
              if (!isBlankOrDeclineChoice(txt)) {
                choices.push({ text: txt, priority: expanded.length > 1 ? idx + 1 : explicitPriority });
              }
            });
          }
        }
      }

      if (!choices.length) {
        // 家長回覆「不參加」或未選班別，屬正常略過
        skippedCount++;
        continue;
      }

      // 配對或自動建立學生帳號
      const reqUsername = getVal('username');
      let student = null;
      if (reqUsername) student = byUsername.get(reqUsername.toLowerCase());
      if (!student && displayClass) {
        student = byClassAndName.get(`${displayClass.toLowerCase()}|${studentName.toLowerCase()}`) ||
          byClassAndName.get(`${rawClass.toLowerCase()}|${studentName.toLowerCase()}`);
      }
      if (!student) {
        const sameNameList = byName.get(studentName.toLowerCase()) || [];
        if (sameNameList.length === 1) {
          student = sameNameList[0];
        } else if (sameNameList.length > 1 && rawClass) {
          student = sameNameList.find((s) => String(s.grade_class || '').toLowerCase().includes(rawClass.toLowerCase())) || null;
        }
      }

      if (!student) {
        let username = reqUsername;
        if (!username || allExistingUsernames.has(username.toLowerCase())) {
          const cleanClass = rawClass.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
          const cleanNo = classNo.replace(/[^a-zA-Z0-9]/g, '').padStart(2, '0');
          const base = cleanClass && cleanNo ? `${cleanClass}${cleanNo}` : `eclass_stu_${String(autoStuCounter++).padStart(4, '0')}`;
          let cand = base;
          let sfx = 1;
          while (allExistingUsernames.has(cand.toLowerCase())) {
            cand = `${base}_${sfx++}`;
          }
          username = cand;
        }
        const pass = generateUniquePassword(6);
        const ins = await db.run(`
          INSERT INTO users (username, password_hash, name, role, grade_class, phone, is_active)
          VALUES (?, ?, ?, 'student', ?, ?, 1)
        `, [username, hashPassword(pass), studentName, displayClass, parentContact]);
        student = {
          id: Number(ins.lastInsertRowid),
          username,
          name: studentName,
          grade_class: displayClass,
          phone: parentContact,
        };
        allExistingUsernames.add(username.toLowerCase());
        byUsername.set(username.toLowerCase(), student);
        if (displayClass) byClassAndName.set(`${displayClass.toLowerCase()}|${studentName.toLowerCase()}`, student);
        if (!byName.has(studentName.toLowerCase())) byName.set(studentName.toLowerCase(), []);
        byName.get(studentName.toLowerCase()).push(student);
        newStudentsCreated++;
      }

      for (const ch of choices) {
        const act = ch.activityObj || matchActivityByText(ch.text, activities);
        if (!act) {
          errors.push({ row: rowNum, message: `學生「${studentName}」報讀之「${ch.text}」找不到對應課程，已略過` });
          skippedCount++;
          continue;
        }

        const pairKey = `${student.id}:${act.id}`;
        if (activePairSet.has(pairKey)) {
          skippedCount++;
          continue;
        }

        const currentApproved = approvedCountByAct.get(act.id) || 0;
        const capacity = Number(act.capacity) || 0;
        const reservedSpots = Math.min(Math.max(0, Number(act.reserved_spots) || 0), Math.max(0, capacity - 1));
        const generalCap = Math.max(0, capacity - reservedSpots);

        let regStatus;
        let reviewComment = '經 eClass CSV 批次匯入';
        if (explicitStatus) {
          regStatus = explicitStatus;
        } else if (defaultMode === 'pending') {
          regStatus = 'pending';
        } else if (defaultMode === 'approved') {
          regStatus = currentApproved < capacity ? 'approved' : 'waitlisted';
        } else {
          if (currentApproved >= generalCap) {
            regStatus = 'waitlisted';
            reviewComment = '經 eClass CSV 匯入（公開名額已滿，自動排入候補）';
          } else if (act.require_approval) {
            regStatus = 'pending';
          } else {
            regStatus = 'approved';
            reviewComment = '經 eClass CSV 匯入（免審核自動錄取）';
          }
        }

        if (regStatus === 'approved') {
          approvedCountByAct.set(act.id, currentApproved + 1);
        }
        activePairSet.add(pairKey);

        regsToInsert.push([
          act.id,
          student.id,
          student.name,
          displayClass || student.grade_class || '',
          parentContact || student.phone || '',
          note,
          ch.priority,
          regStatus,
          reviewComment,
          regStatus === 'approved' ? user.id : null,
          regStatus === 'approved' ? db.now() : null,
        ]);
      }
    }

    if (regsToInsert.length > 0) {
      await db.batchInsert(
        'registrations',
        [
          'activity_id', 'student_id', 'student_name', 'grade_class', 'parent_contact',
          'note', 'priority_rank', 'status', 'review_comment', 'reviewed_by', 'reviewed_at',
        ],
        regsToInsert,
        { chunkSize: 150 }
      );
    }

    const { clashPairs } = await detectAllStudentClashes(db, user.role === 'teacher' ? user.id : null);

    return sendJson(res, 200, {
      importedCount: regsToInsert.length,
      skippedCount,
      newStudentsCreated,
      clashCount: clashPairs.length,
      errors,
    });
  }

  if (pathname === '/api/registrations/student-overview' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    const weekdayParam = urlObj.searchParams.get('weekday');
    const weekdayFilter = weekdayParam && weekdayParam !== 'all' ? Number(weekdayParam) : null;
    const filter = urlObj.searchParams.get('filter') || 'all';
    const keyword = (urlObj.searchParams.get('q') || '').trim().toLowerCase();

    const [rows, { clashesByRegId }] = await Promise.all([
      db.all(`
        SELECT r.id AS registration_id, r.student_id, r.student_name, r.grade_class, r.parent_contact,
               r.status, r.priority_rank, r.note, r.review_comment, r.created_at,
               a.id AS activity_id, a.title AS activity_title, a.category, a.teacher_id,
               a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.capacity, a.reserved_spots,
               COALESCE(ac.act_approved_count, 0) AS act_approved_count,
               t.name AS teacher_name
        FROM registrations r
        JOIN activities a ON a.id = r.activity_id
        JOIN users t ON t.id = a.teacher_id
        LEFT JOIN (
          SELECT activity_id, CAST(COUNT(*) AS INTEGER) AS act_approved_count
          FROM registrations WHERE status = 'approved' GROUP BY activity_id
        ) ac ON ac.activity_id = a.id
        WHERE r.status != 'cancelled'
        ORDER BY r.student_id ASC, r.priority_rank ASC, r.created_at ASC
      `),
      detectAllStudentClashes(db),
    ]);

    const byStudent = new Map();
    for (const r of rows) {
      const norm = normalizeSchedule(r);
      if (weekdayFilter && norm.day_of_week !== weekdayFilter) continue;

      if (!byStudent.has(r.student_id)) {
        byStudent.set(r.student_id, {
          student_id: r.student_id,
          student_name: r.student_name,
          grade_class: r.grade_class,
          parent_contact: r.parent_contact,
          total_applied: 0,
          approved_count: 0,
          pending_count: 0,
          waitlisted_count: 0,
          rejected_count: 0,
          clash_count: 0,
          applications: [],
        });
      }
      const st = byStudent.get(r.student_id);
      const clashes = clashesByRegId.get(r.registration_id) || [];
      st.total_applied++;
      if (r.status === 'approved') st.approved_count++;
      else if (r.status === 'pending') st.pending_count++;
      else if (r.status === 'waitlisted') st.waitlisted_count++;
      else if (r.status === 'rejected') st.rejected_count++;
      if (clashes.length > 0) st.clash_count++;

      const capacity = Number(r.capacity) || 0;
      const reservedSpots = Math.min(Math.max(0, Number(r.reserved_spots) || 0), Math.max(0, capacity - 1));
      const generalCap = Math.max(0, capacity - reservedSpots);
      const actApproved = Number(r.act_approved_count) || 0;
      const reservedRemaining = Math.max(0, capacity - Math.max(actApproved, generalCap));
      const totalRemaining = Math.max(0, capacity - actApproved);

      st.applications.push({
        registration_id: r.registration_id,
        activity_id: r.activity_id,
        activity_title: r.activity_title,
        category: r.category,
        teacher_id: r.teacher_id,
        teacher_name: r.teacher_name,
        schedule_text: r.schedule_text,
        day_of_week: norm.day_of_week,
        status: r.status,
        priority_rank: r.priority_rank || 1,
        review_comment: r.review_comment,
        clashes,
        reserved_spots: reservedSpots,
        reserved_remaining: reservedRemaining,
        total_remaining: totalRemaining,
        in_reserved_zone: actApproved >= generalCap && totalRemaining > 0,
        can_review: isAdminRole(user.role) || Number(r.teacher_id) === Number(user.id),
      });
    }

    let students = Array.from(byStudent.values()).map((st) => ({
      ...st,
      fairness_flag:
        st.approved_count === 0 && st.total_applied > 0
          ? 'zero_approved'
          : st.approved_count >= 2
          ? 'multi_approved'
          : 'balanced',
    }));

    const summary = {
      totalStudents: students.length,
      zeroApprovedStudents: students.filter((s) => s.approved_count === 0 && s.total_applied > 0).length,
      multiApprovedStudents: students.filter((s) => s.approved_count >= 2).length,
      avgApproved: students.length
        ? Number((students.reduce((acc, s) => acc + s.approved_count, 0) / students.length).toFixed(1))
        : 0,
    };

    if (filter === 'zero_approved') {
      students = students.filter((s) => s.approved_count === 0 && s.total_applied > 0);
    } else if (filter === 'multi_approved') {
      students = students.filter((s) => s.approved_count >= 2);
    } else if (filter === 'has_pending') {
      students = students.filter((s) => s.pending_count > 0 || s.waitlisted_count > 0);
    }

    if (keyword) {
      students = students.filter(
        (s) =>
          s.student_name.toLowerCase().includes(keyword) ||
          s.grade_class.toLowerCase().includes(keyword)
      );
    }

    students.sort((a, b) => {
      const aZero = a.approved_count === 0 ? 1 : 0;
      const bZero = b.approved_count === 0 ? 1 : 0;
      if (aZero !== bZero) return bZero - aZero;
      if (aZero === 1) return b.total_applied - a.total_applied;
      return b.approved_count - a.approved_count || b.total_applied - a.total_applied;
    });

    return sendJson(res, 200, { summary, students });
  }

  if (pathname === '/api/registrations/clashes' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;

    const scopeTeacherId = user.role === 'teacher' ? user.id : null;
    let { clashPairs } = await detectAllStudentClashes(db, scopeTeacherId);
    if (user.role === 'student') {
      clashPairs = clashPairs.filter((p) => Number(p.student_id) === Number(user.id));
    }
    return sendJson(res, 200, { clashes: clashPairs, total: clashPairs.length });
  }

  if (pathname === '/api/registrations' && req.method === 'GET') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;

    const activityId = urlObj.searchParams.get('activity_id');
    const status = urlObj.searchParams.get('status');
    const clashOnly = urlObj.searchParams.get('clash_only') === '1';

    let sql = `
      SELECT r.*, a.title AS activity_title, a.category AS activity_category,
             a.schedule_text, a.location, a.capacity, a.require_approval,
             t.name AS teacher_name,
             rv.name AS reviewer_name
      FROM registrations r
      JOIN activities a ON a.id = r.activity_id
      JOIN users t ON t.id = a.teacher_id
      LEFT JOIN users rv ON rv.id = r.reviewed_by
      WHERE 1=1
    `;
    const params = [];

    if (user.role === 'student') {
      sql += ' AND r.student_id = ?';
      params.push(user.id);
    } else if (user.role === 'teacher') {
      sql += ' AND a.teacher_id = ?';
      params.push(user.id);
    }

    if (activityId) {
      sql += ' AND r.activity_id = ?';
      params.push(Number(activityId));
    }
    if (status && status !== 'all') {
      sql += ' AND r.status = ?';
      params.push(status);
    }

    sql += `
      ORDER BY CASE r.status
        WHEN 'pending' THEN 1
        WHEN 'waitlisted' THEN 2
        WHEN 'approved' THEN 3
        WHEN 'rejected' THEN 4
        ELSE 5
      END, r.created_at ASC
    `;

    const [rows, allWaitlisted, { clashesByRegId }, studentStatsMap] = await Promise.all([
      db.all(sql, params),
      db.all(`
        SELECT id, activity_id FROM registrations
        WHERE status = 'waitlisted'
        ORDER BY activity_id ASC, created_at ASC, id ASC
      `),
      detectAllStudentClashes(db),
      getStudentStatsMap(),
    ]);

    const waitlistRanks = new Map();
    const perActCounter = {};
    for (const w of allWaitlisted) {
      perActCounter[w.activity_id] = (perActCounter[w.activity_id] || 0) + 1;
      waitlistRanks.set(w.id, perActCounter[w.activity_id]);
    }

    let registrations = rows.map((r) => ({
      ...r,
      waitlist_rank: r.status === 'waitlisted' ? waitlistRanks.get(r.id) || null : null,
      clashes: clashesByRegId.get(r.id) || [],
      student_stats: studentStatsMap.get(r.student_id) || {
        total_applied: 0,
        approved_count: 0,
        pending_count: 0,
        waitlisted_count: 0,
        rejected_count: 0,
      },
    }));

    if (clashOnly) {
      registrations = registrations.filter((r) => r.clashes.length > 0);
    }

    return sendJson(res, 200, { registrations });
  }

  if (pathname === '/api/registrations' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, ['student', ...ADMIN_ROLES]);
    if (!user) return;

    const body = await parseBody(req);
    const activity_id = Number(body.activity_id);
    const student_id = user.role === 'student' ? user.id : Number(body.student_id || user.id);
    const student_name = (body.student_name || user.name).trim();
    const grade_class = (body.grade_class || user.grade_class || '').trim();
    const parent_contact = (body.parent_contact || user.phone || '').trim();
    const note = (body.note || '').trim();
    const priority_rank = Math.min(10, Math.max(1, Number(body.priority_rank) || 1));
    const allow_clash = body.allow_clash === true;

    if (!activity_id || !student_name) {
      return sendJson(res, 400, { error: '請選擇活動課程並填寫學生姓名' });
    }

    const activity = await db.get('SELECT * FROM activities WHERE id = ?', [activity_id]);
    if (!activity) return sendJson(res, 404, { error: '活動課程不存在' });
    if (activity.status !== 'open') {
      return sendJson(res, 400, { error: '該活動目前未開放報名' });
    }

    const existing = await db.get(`
      SELECT id, status FROM registrations
      WHERE activity_id = ? AND student_id = ? AND status IN ('pending', 'approved', 'waitlisted')
    `, [activity_id, student_id]);

    if (existing) {
      return sendJson(res, 409, { error: '您已報名此課程，無需重複提交' });
    }

    const clashes = await findStudentClashesForActivity(db, student_id, activity);
    if (clashes.length > 0 && !allow_clash) {
      const clashNames = clashes.map((c) => `《${c.activity_title}》（${c.schedule_text}）`).join('、');
      return sendJson(res, 409, {
        error: `偵測到上課時間衝突（撞堂）：與您已報名的 ${clashNames} 時間重疊。`,
        code: 'TIME_CLASH',
        clashes,
      });
    }

    const approvedRow = await db.get(
      "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'",
      [activity_id]
    );
    const approvedCount = Number(approvedRow?.cnt || 0);
    const capacity = Number(activity.capacity) || 0;
    const reservedSpots = Math.min(Math.max(0, Number(activity.reserved_spots) || 0), Math.max(0, capacity - 1));
    const generalCapacity = Math.max(0, capacity - reservedSpots);

    let initialStatus;
    let reviewComment = '';
    if (approvedCount >= generalCapacity) {
      initialStatus = 'waitlisted';
      reviewComment = approvedCount < capacity
        ? `公開名額已滿（尚保留 ${capacity - approvedCount} 個零錄取學生彈性預留位），已自動排入候補隊列`
        : '名額已滿，系統自動排入候補隊列';
    } else if (activity.require_approval || clashes.length > 0) {
      initialStatus = 'pending';
      if (clashes.length > 0) {
        reviewComment = `系統偵測到與 ${clashes.map((c) => `《${c.activity_title}》`).join('、')} 時間重疊，請老師審核確認`;
      }
    } else {
      initialStatus = 'approved';
      reviewComment = '免審核自動錄取';
    }

    const reviewedAt = initialStatus === 'approved' ? db.now() : null;
    const result = await db.run(`
      INSERT INTO registrations (
        activity_id, student_id, student_name, grade_class, parent_contact,
        note, priority_rank, status, review_comment, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      activity_id, student_id, student_name, grade_class, parent_contact,
      note, priority_rank, initialStatus, reviewComment, reviewedAt,
    ]);

    if (initialStatus === 'approved') {
      await createNotification(
        student_id,
        '報名成功通知',
        `您已成功報名《${activity.title}》（${activity.schedule_text}，${activity.location}）。`
      );
    } else if (initialStatus === 'waitlisted') {
      await createNotification(
        student_id,
        '已進入候補隊列',
        `《${activity.title}》目前名額已滿，您已進入候補隊列，如有名額空出將自動為您遞補。`
      );
    } else {
      await createNotification(
        activity.teacher_id,
        clashes.length > 0 ? '偵測到學生撞堂報名（待審核）' : '收到新的課程報名申請',
        `${grade_class} ${student_name} 報名了《${activity.title}》${clashes.length > 0 ? `（⚠ 與已報課程 ${clashes.map((c) => `《${c.activity_title}》`).join('、')} 撞堂）` : ''}，請前往報名管理頁面審核。`
      );
    }

    const created = await db.get('SELECT * FROM registrations WHERE id = ?', [Number(result.lastInsertRowid)]);
    return sendJson(res, 201, { registration: created, status: initialStatus, clashes });
  }

  // POST /api/registrations/batch-review — 勾選多筆報名一鍵批次審核
  if (pathname === '/api/registrations/batch-review' && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;

    const body = await parseBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => n > 0) : [];
    const action = body.action;
    const review_comment = (body.review_comment || '').trim();
    const force_approve = body.force_approve === true;
    const use_reserved = body.use_reserved === true;

    if (!ids.length) return sendJson(res, 400, { error: '請先勾選至少一筆報名紀錄' });
    if (!['approve', 'reject', 'waitlist'].includes(action)) {
      return sendJson(res, 400, { error: '不支援的審核操作' });
    }

    const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'waitlisted';
    const statusLabel = { approved: '已通過錄取', rejected: '未通過審核', waitlisted: '已調整至候補隊列' }[nextStatus];

    let succeededCount = 0;
    const failures = [];

    for (const regId of ids) {
      const reg = await db.get(`
        SELECT r.*, a.title AS activity_title, a.teacher_id, a.capacity, a.reserved_spots,
               a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.start_date, a.end_date
        FROM registrations r JOIN activities a ON a.id = r.activity_id
        WHERE r.id = ?
      `, [regId]);

      if (!reg) {
        failures.push({ id: regId, student_name: `#${regId}`, error: '紀錄不存在' });
        continue;
      }
      if (user.role === 'teacher' && Number(reg.teacher_id) !== Number(user.id)) {
        failures.push({ id: regId, student_name: reg.student_name, error: '無權審核非本人課程' });
        continue;
      }

      const wasApproved = reg.status === 'approved';
      let itemComment = review_comment;

      if (nextStatus === 'approved' && !wasApproved) {
        const approvedRow = await db.get(
          "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'",
          [reg.activity_id]
        );
        const approvedCount = Number(approvedRow?.cnt || 0);
        const capacity = Number(reg.capacity) || 0;

        if (approvedCount >= capacity) {
          failures.push({ id: regId, student_name: reg.student_name, error: `《${reg.activity_title}》已達總名額上限` });
          continue;
        }

        const reservedSpots = Math.min(Math.max(0, Number(reg.reserved_spots) || 0), Math.max(0, capacity - 1));
        const generalCapacity = Math.max(0, capacity - reservedSpots);
        if (approvedCount >= generalCapacity && reservedSpots > 0) {
          const stuAppRow = await db.get(
            "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE student_id = ? AND status = 'approved'",
            [reg.student_id]
          );
          const studentApprovedCount = Number(stuAppRow?.cnt || 0);
          if (studentApprovedCount > 0 && !use_reserved) {
            failures.push({ id: regId, student_name: reg.student_name, error: '僅餘零錄取彈性預留位（該生已有錄取課程）' });
            continue;
          }
          if (!itemComment) {
            itemComment = studentApprovedCount === 0 ? '動用「零錄取學生彈性預留名額」優先錄取' : '教務／老師特批動用彈性預留名額錄取';
          }
        }

        const targetAct = { ...reg, id: reg.activity_id };
        const approvedClashes = await findStudentClashesForActivity(db, reg.student_id, targetAct, ['approved']);
        if (approvedClashes.length > 0 && !force_approve) {
          failures.push({
            id: regId,
            student_name: reg.student_name,
            error: `與已錄取之《${approvedClashes[0].activity_title}》撞堂`,
          });
          continue;
        }
      }

      await db.run(`
        UPDATE registrations
        SET status = ?, review_comment = ?, reviewed_by = ?, reviewed_at = ?
        WHERE id = ?
      `, [nextStatus, itemComment, user.id, db.now(), regId]);

      await createNotification(
        reg.student_id,
        `報名審核結果：${statusLabel}`,
        `您報名的《${reg.activity_title}》審核結果為：${statusLabel}。${itemComment ? `審核說明：${itemComment}` : ''}`
      );

      if (wasApproved && nextStatus !== 'approved') {
        await promoteNextWaitlisted(reg.activity_id);
      }

      succeededCount++;
    }

    return sendJson(res, 200, {
      ok: true,
      succeededCount,
      failedCount: failures.length,
      failures,
    });
  }

  const reviewMatch = pathname.match(/^\/api\/registrations\/(\d+)\/review$/);
  if (reviewMatch && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj, STAFF_ROLES);
    if (!user) return;
    const regId = Number(reviewMatch[1]);
    const reg = await db.get(`
      SELECT r.*, a.title AS activity_title, a.teacher_id, a.capacity, a.reserved_spots,
             a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.start_date, a.end_date
      FROM registrations r JOIN activities a ON a.id = r.activity_id
      WHERE r.id = ?
    `, [regId]);

    if (!reg) return sendJson(res, 404, { error: '報名紀錄不存在' });
    if (user.role === 'teacher' && Number(reg.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '只能審核自己負責課程的報名' });
    }

    const body = await parseBody(req);
    const action = body.action;
    let review_comment = (body.review_comment || '').trim();
    const force_approve = body.force_approve === true;
    const use_reserved = body.use_reserved === true;

    if (!['approve', 'reject', 'waitlist'].includes(action)) {
      return sendJson(res, 400, { error: '不支援的審核操作' });
    }

    const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'waitlisted';
    const wasApproved = reg.status === 'approved';
    let usedReservedSpot = false;

    if (nextStatus === 'approved' && !wasApproved) {
      const approvedRow = await db.get(
        "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE activity_id = ? AND status = 'approved'",
        [reg.activity_id]
      );
      const approvedCount = Number(approvedRow?.cnt || 0);
      const capacity = Number(reg.capacity) || 0;

      if (approvedCount >= capacity) {
        return sendJson(res, 400, {
          error: `該課程已達總名額上限（${capacity}人），無法直接通過。可先保留在候補隊列或調高課程名額。`,
        });
      }

      const reservedSpots = Math.min(Math.max(0, Number(reg.reserved_spots) || 0), Math.max(0, capacity - 1));
      const generalCapacity = Math.max(0, capacity - reservedSpots);
      if (approvedCount >= generalCapacity && reservedSpots > 0) {
        const stuAppRow = await db.get(
          "SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM registrations WHERE student_id = ? AND status = 'approved'",
          [reg.student_id]
        );
        const studentApprovedCount = Number(stuAppRow?.cnt || 0);

        if (studentApprovedCount > 0 && !use_reserved) {
          const leftReserved = capacity - approvedCount;
          return sendJson(res, 409, {
            error: `此課程公開名額已滿，目前僅餘 ${leftReserved} 個「零錄取學生彈性預留名額」；該學生已錄取 ${studentApprovedCount} 門課程，建議保留此名額予 0 錄取同學。`,
            code: 'RESERVED_SPOT_ONLY',
            leftReserved,
            studentApprovedCount,
          });
        }

        usedReservedSpot = true;
        if (!review_comment) {
          review_comment = studentApprovedCount === 0
            ? '動用「零錄取學生彈性預留名額」優先錄取'
            : '教務／老師特批動用彈性預留名額錄取';
        }
      }

      const targetAct = { ...reg, id: reg.activity_id };
      const approvedClashes = await findStudentClashesForActivity(db, reg.student_id, targetAct, ['approved']);
      if (approvedClashes.length > 0 && !force_approve) {
        const names = approvedClashes.map((c) => `《${c.activity_title}》（${c.schedule_text}）`).join('、');
        return sendJson(res, 409, {
          error: `該學生已被撞堂課程 ${names} 正式錄取，若強行通過將導致同時段雙重錄取。`,
          code: 'APPROVED_CLASH',
          clashes: approvedClashes,
        });
      }
    }

    await db.run(`
      UPDATE registrations
      SET status = ?, review_comment = ?, reviewed_by = ?, reviewed_at = ?
      WHERE id = ?
    `, [nextStatus, review_comment, user.id, db.now(), regId]);

    const statusLabel = {
      approved: '已通過錄取',
      rejected: '未通過審核',
      waitlisted: '已調整至候補隊列',
    }[nextStatus];

    await createNotification(
      reg.student_id,
      `報名審核結果：${statusLabel}`,
      `您報名的《${reg.activity_title}》審核結果為：${statusLabel}。${review_comment ? `審核說明：${review_comment}` : ''}`
    );

    let promoted = null;
    if (wasApproved && nextStatus !== 'approved') {
      promoted = await promoteNextWaitlisted(reg.activity_id);
    }

    return sendJson(res, 200, { ok: true, status: nextStatus, promoted, usedReservedSpot });
  }

  const cancelMatch = pathname.match(/^\/api\/registrations\/(\d+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const user = await requireAuth(req, res, urlObj);
    if (!user) return;
    const regId = Number(cancelMatch[1]);
    const reg = await db.get(`
      SELECT r.*, a.title AS activity_title, a.teacher_id
      FROM registrations r JOIN activities a ON a.id = r.activity_id
      WHERE r.id = ?
    `, [regId]);

    if (!reg) return sendJson(res, 404, { error: '報名紀錄不存在' });
    if (user.role === 'student' && Number(reg.student_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '無權取消他人的報名' });
    }
    if (user.role === 'teacher' && Number(reg.teacher_id) !== Number(user.id)) {
      return sendJson(res, 403, { error: '無權操作非本人負責的課程報名' });
    }

    const wasApproved = reg.status === 'approved';
    await db.run(`
      UPDATE registrations SET status = 'cancelled', review_comment = '已取消報名' WHERE id = ?
    `, [regId]);

    let promoted = null;
    if (wasApproved) {
      promoted = await promoteNextWaitlisted(reg.activity_id);
    }

    return sendJson(res, 200, { ok: true, promoted });
  }

  return false;
}

module.exports = { handleRegistrationRoutes };

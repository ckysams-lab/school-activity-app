const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { seedIfEmpty } = require('../db/seed');
const { handleAuthRoutes } = require('../lib/routes/auth');
const { handleActivityRoutes } = require('../lib/routes/activities');
const { handleRegistrationRoutes } = require('../lib/routes/registrations');
const { handleAttendanceRoutes } = require('../lib/routes/attendance');
const { handleFollowupRoutes } = require('../lib/routes/followups');
const { handleExportRoutes } = require('../lib/routes/exports');

const handlers = [
  handleAuthRoutes,
  handleActivityRoutes,
  handleRegistrationRoutes,
  handleAttendanceRoutes,
  handleFollowupRoutes,
  handleExportRoutes,
];

async function callApi(method, pathStr, body = null, token = '') {
  const req = new EventEmitter();
  req.method = method;
  req.url = pathStr;
  req.headers = { host: 'localhost:3080' };
  if (token) req.headers.authorization = `Bearer ${token}`;

  let statusCode = 200;
  let headers = {};
  const chunks = [];
  const res = {
    writeHead(code, h) {
      statusCode = code;
      headers = h || {};
    },
    end(data) {
      if (data) chunks.push(String(data));
    },
  };

  const urlObj = new URL(pathStr, 'http://localhost:3080');
  const runPromise = (async () => {
    for (const handler of handlers) {
      const handled = await handler(req, res, urlObj);
      if (handled !== false) return;
    }
    statusCode = 404;
    chunks.push(JSON.stringify({ error: 'Not Found' }));
  })();

  process.nextTick(() => {
    if (body !== null) req.emit('data', JSON.stringify(body));
    req.emit('end');
  });

  await runPromise;
  const raw = chunks.join('');
  const isJson = (headers['Content-Type'] || '').includes('application/json');
  return { statusCode, headers, raw, json: isJson ? JSON.parse(raw) : null };
}

async function loginAs(username, password = '123456') {
  const res = await callApi('POST', '/api/auth/login', { username, password });
  assert.equal(res.statusCode, 200, `登入失敗: ${username}`);
  return res.json;
}

test.beforeEach(async () => {
  await seedIfEmpty(true);
});

test.after(async () => {
  // 測試結束後恢復乾淨的繁體中文示範資料
  await seedIfEmpty(true);
});

test('1. 帳號登入、密碼校驗與學生註冊流程', async () => {
  const badLogin = await callApi('POST', '/api/auth/login', { username: 'admin', password: 'wrong' });
  assert.equal(badLogin.statusCode, 401);

  const admin = await loginAs('admin');
  assert.equal(admin.user.role, 'admin');

  const regRes = await callApi('POST', '/api/auth/register', {
    username: 'student_new_test',
    password: 'pass1234',
    name: '測試同學',
    grade_class: '三年級(2)班',
    phone: '13900008888',
  });
  assert.equal(regRes.statusCode, 201);
  assert.equal(regRes.json.user.role, 'student');

  const meRes = await callApi('GET', '/api/auth/me', null, regRes.json.token);
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.json.user.name, '測試同學');
});

test('2. 課程發布（含結構化上課時間）與教師權限隔離', async () => {
  const admin = await loginAs('admin');
  const teacherSu = await loginAs('teacher_su');

  const createRes = await callApi('POST', '/api/activities', {
    title: '校園航模與無人機社團',
    category: '科技創客',
    teacher_id: teacherSu.user.id,
    location: '操場北側',
    day_of_week: 2,
    start_time: '16:00',
    end_time: '17:30',
    start_date: '2026-12-22',
    end_date: '2027-01-26',
    capacity: 12,
    require_approval: true,
  }, admin.token);

  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.json.activity.schedule_text, '逢星期二 16:00 - 17:30');
  assert.equal(createRes.json.activity.session_count, 1);

  const teacherLin = await loginAs('teacher_lin');
  const forbidden = await callApi('PUT', `/api/activities/${createRes.json.activity.id}`, {
    title: '越權修改',
  }, teacherLin.token);
  assert.equal(forbidden.statusCode, 403);
});

test('3. 名額控制、滿額自動候補與取消後自動遞補', async () => {
  const newStu = await callApi('POST', '/api/auth/register', {
    username: 'stu_wait_2',
    password: '123456',
    name: '孫小美',
    grade_class: '五年級(3)班',
    phone: '13922223333',
  });

  const regFull = await callApi('POST', '/api/registrations', {
    activity_id: 1,
    student_name: '孫小美',
    grade_class: '五年級(3)班',
    parent_contact: '13922223333',
  }, newStu.json.token);
  assert.equal(regFull.statusCode, 201);
  assert.equal(regFull.json.status, 'waitlisted');

  const stuLi = await loginAs('student_li');
  const liRegs = await callApi('GET', '/api/registrations?activity_id=1', null, stuLi.token);
  const liAct1 = liRegs.json.registrations.find((r) => r.status === 'approved');
  assert.ok(liAct1);

  const cancelRes = await callApi('POST', `/api/registrations/${liAct1.id}/cancel`, {}, stuLi.token);
  assert.equal(cancelRes.statusCode, 200);
  assert.equal(cancelRes.json.promoted.studentName, '趙梓軒');
  assert.equal(cancelRes.json.promoted.newStatus, 'pending');

  const teacherLin = await loginAs('teacher_lin');
  const approveRes = await callApi('POST', `/api/registrations/${cancelRes.json.promoted.registrationId}/review`, {
    action: 'approve',
    review_comment: '遞補錄取，歡迎加入',
  }, teacherLin.token);
  assert.equal(approveRes.statusCode, 200);
  assert.equal(approveRes.json.status, 'approved');

  const overCap = await callApi('POST', `/api/registrations/${regFull.json.registration.id}/review`, {
    action: 'approve',
  }, teacherLin.token);
  assert.equal(overCap.statusCode, 400);
});

test('4. 課次考勤點名、學生線上請假與出席率統計', async () => {
  const teacherLin = await loginAs('teacher_lin');
  const stuLi = await loginAs('student_li');

  const newSess = await callApi('POST', '/api/activities/1/sessions', {
    session_date: '2026-12-30',
    topic: '第3課：循跡小車聯調',
  }, teacherLin.token);
  assert.equal(newSess.statusCode, 201);
  const sessionId = newSess.json.session.id;

  const leaveRes = await callApi('POST', '/api/attendance/leave-request', {
    session_id: sessionId,
    leave_reason: '參加區級朗誦比賽',
  }, stuLi.token);
  assert.equal(leaveRes.statusCode, 200);

  const rosterRes = await callApi('GET', `/api/attendance/session/${sessionId}`, null, teacherLin.token);
  assert.equal(rosterRes.statusCode, 200);
  const liRow = rosterRes.json.roster.find((r) => r.student_name === '李思涵');
  assert.equal(liRow.attendance_status, 'leave');

  const wangRow = rosterRes.json.roster.find((r) => r.student_name === '王子豪');
  const saveRes = await callApi('POST', `/api/attendance/session/${sessionId}`, {
    records: [
      { student_id: liRow.student_id, status: 'leave', leave_reason: liRow.leave_reason },
      { student_id: wangRow.student_id, status: 'absent', leave_reason: '未到校' },
    ],
  }, teacherLin.token);
  assert.equal(saveRes.statusCode, 200);
  assert.equal(saveRes.json.saved, 2);

  const stuSummary = await callApi('GET', '/api/attendance/summary', null, stuLi.token);
  assert.equal(stuSummary.statusCode, 200);
  assert.ok(stuSummary.json.stats.totalMarked >= 2);
});

test('5. 後續跟進發布、通知推送與 CSV 報表匯出（含撞堂欄位）', async () => {
  const admin = await loginAs('admin');
  const stuLi = await loginAs('student_li');

  const fuRes = await callApi('POST', '/api/followups', {
    activity_id: 1,
    followup_type: 'homework',
    title: '提交避障小車測試影片',
    content: '請家長協助錄製30秒小車運行影片用於期末展示',
    due_date: '2026-12-28',
    notify_students: true,
  }, admin.token);
  assert.equal(fuRes.statusCode, 201);

  const toggleRes = await callApi('POST', `/api/followups/${fuRes.json.followup.id}/toggle`, {}, admin.token);
  assert.equal(toggleRes.statusCode, 200);
  assert.equal(toggleRes.json.status, 'done');

  const notifs = await callApi('GET', '/api/notifications', null, stuLi.token);
  assert.ok(notifs.json.notifications.some((n) => n.title.includes('提交避障小車測試影片')));

  const regCsv = await callApi('GET', `/api/exports/registrations.csv?token=${admin.token}`);
  assert.equal(regCsv.statusCode, 200);
  assert.ok(regCsv.raw.startsWith('\uFEFF'), 'CSV 應包含 UTF-8 BOM');
  assert.ok(regCsv.raw.includes('活動課程,類別,上課時間,負責老師,學生姓名'));
  assert.ok(regCsv.raw.includes('時間衝突（撞堂）'));

  const attCsv = await callApi('GET', `/api/exports/attendance.csv?token=${admin.token}`);
  assert.equal(attCsv.statusCode, 200);
  assert.ok(attCsv.raw.includes('活動課程,課次,上課日期,課程主題'));
});

test('6. 學生課程時間衝突（撞堂）自動偵測、報名警示與審核防護', async () => {
  const admin = await loginAs('admin');
  const stuLi = await loginAs('student_li');
  const teacherSu = await loginAs('teacher_su');

  // 初始資料中，王子豪已報讀逢星期三 16:00-17:30 機械人班及 16:30-18:00 英文戲劇社，應被偵測出來
  const clashList = await callApi('GET', '/api/registrations/clashes', null, admin.token);
  assert.equal(clashList.statusCode, 200);
  assert.equal(clashList.json.total, 1);
  assert.equal(clashList.json.clashes[0].student_name, '王子豪');

  // 李思涵已錄取機械人班（逢星期三 16:00-17:30），若未確認 allow_clash 嘗試報名英文戲劇社（逢星期三 16:30-18:00），應回傳 409 TIME_CLASH
  const blockedReg = await callApi('POST', '/api/registrations', {
    activity_id: 4,
    student_name: '李思涵',
    grade_class: '五年級(1)班',
    parent_contact: '13911112221',
  }, stuLi.token);
  assert.equal(blockedReg.statusCode, 409);
  assert.equal(blockedReg.json.code, 'TIME_CLASH');
  assert.equal(blockedReg.json.clashes[0].activity_title, '少兒機械人與創意編程班');

  // 若明確勾選 allow_clash: true 提交，系統允許送審但標記為 pending
  const allowedReg = await callApi('POST', '/api/registrations', {
    activity_id: 4,
    student_name: '李思涵',
    grade_class: '五年級(1)班',
    parent_contact: '13911112221',
    allow_clash: true,
  }, stuLi.token);
  assert.equal(allowedReg.statusCode, 201);
  assert.equal(allowedReg.json.status, 'pending');

  // 蘇老師若嘗試直接通過李思涵的英文戲劇社報名，因為李思涵已被撞堂的機械人班正式錄取，應觸發 409 APPROVED_CLASH 防護
  const blockedApprove = await callApi('POST', `/api/registrations/${allowedReg.json.registration.id}/review`, {
    action: 'approve',
  }, teacherSu.token);
  assert.equal(blockedApprove.statusCode, 409);
  assert.equal(blockedApprove.json.code, 'APPROVED_CLASH');

  // 查詢 clash_only=1 應只回傳有撞堂衝突的報名紀錄
  const clashOnlyRegs = await callApi('GET', '/api/registrations?clash_only=1', null, admin.token);
  assert.equal(clashOnlyRegs.statusCode, 200);
  assert.ok(clashOnlyRegs.json.registrations.length >= 4);
  assert.ok(clashOnlyRegs.json.registrations.every((r) => r.clashes.length > 0));
});

test('7. CSV 範本下載與活動課程批次匯入功能', async () => {
  const admin = await loginAs('admin');

  // 下載 CSV 範本
  const tplRes = await callApi('GET', `/api/activities/import-template.csv?token=${admin.token}`);
  assert.equal(tplRes.statusCode, 200);
  assert.ok(tplRes.raw.startsWith('\uFEFF'));
  assert.ok(tplRes.raw.includes('課程名稱,類別,授課老師,每週上課日'));

  // 批次匯入（含 2 筆有效課程 + 1 筆時間無效的錯誤列）
  const csvText = [
    '課程名稱,類別,授課老師,每週上課日,開始時間,結束時間,上課地點,開課日期,結課日期,名額上限,是否需審核,課程簡介',
    '校園合唱團與聲樂訓練,藝術美術,蘇婉清老師,星期二,16:00,17:30,音樂室 102,2026-12-22,2027-01-26,25,是,"訓練發聲技巧，參加校際演出"',
    '趣味奧數與邏輯思維班,學科競賽,林明遠老師,星期四,16:00,17:15,教學樓 305,2026-12-24,2027-01-28,18,否,培養解題思維',
    '時間錯誤測試班,社團拓展,林明遠老師,星期五,17:30,16:00,教室 101,2026-12-25,2027-01-29,10,是,應被略過',
  ].join('\r\n');

  const impRes = await callApi('POST', '/api/activities/import-csv', { csvText }, admin.token);
  assert.equal(impRes.statusCode, 200);
  assert.equal(impRes.json.importedCount, 2);
  assert.equal(impRes.json.skippedCount, 1);
  assert.equal(impRes.json.activities[0].schedule_text, '逢星期二 16:00 - 17:30');
  assert.equal(impRes.json.activities[0].teacher_name, '蘇婉清老師');
  assert.equal(impRes.json.activities[1].require_approval, 0);
});

test('8. 學生報讀總覽與公平分配監察（零錄取警示＋星期六篩選）', async () => {
  const admin = await loginAs('admin');

  // 全學期視角：趙梓軒共報 4 班且 0 錄取，應排在最前面並標記為 zero_approved
  const allRes = await callApi('GET', '/api/registrations/student-overview', null, admin.token);
  assert.equal(allRes.statusCode, 200);
  assert.equal(allRes.json.summary.zeroApprovedStudents, 1);
  assert.equal(allRes.json.students[0].student_name, '趙梓軒');
  assert.equal(allRes.json.students[0].fairness_flag, 'zero_approved');
  assert.equal(allRes.json.students[0].approved_count, 0);
  assert.equal(allRes.json.students[0].total_applied, 4);

  // 僅檢視星期六（weekday=6）且只看零錄取學生
  const satRes = await callApi('GET', '/api/registrations/student-overview?weekday=6&filter=zero_approved', null, admin.token);
  assert.equal(satRes.statusCode, 200);
  assert.equal(satRes.json.students.length, 1);
  assert.equal(satRes.json.students[0].student_name, '趙梓軒');
  assert.equal(satRes.json.students[0].applications.length, 2);
});

test('9. 課程彈性預留名額（保留 2 位專供 0 錄取學生使用）', async () => {
  const admin = await loginAs('admin');
  const stuLi = await loginAs('student_li');     // 李思涵已有錄取課程（非 0 錄取）
  const stuZhao = await loginAs('student_zhao'); // 趙梓軒目前 0 錄取

  // 建立一門總名額 3 人、預留 2 個零錄取彈性位（即公開名額 1 人）的星期六課程
  const actRes = await callApi('POST', '/api/activities', {
    title: '週六彈性預留測試班',
    category: '社團拓展',
    teacher_id: admin.user.id,
    day_of_week: 6,
    start_time: '14:00',
    end_time: '15:30',
    capacity: 3,
    reserved_spots: 2,
    require_approval: false,
  }, admin.token);
  assert.equal(actRes.statusCode, 201);
  assert.equal(actRes.json.activity.general_capacity, 1);
  assert.equal(actRes.json.activity.reserved_remaining, 2);
  const actId = actRes.json.activity.id;

  // 王子豪先報名 -> 佔用唯一 1 個公開名額（免審核自動錄取）
  const stuWang = await loginAs('student_wang');
  const reg1 = await callApi('POST', '/api/registrations', { activity_id: actId }, stuWang.token);
  assert.equal(reg1.statusCode, 201);
  assert.equal(reg1.json.status, 'approved');

  // 此時公開名額已滿、剩餘 2 個零錄取彈性位；李思涵與趙梓軒報名皆自動進入候補
  const regLi = await callApi('POST', '/api/registrations', { activity_id: actId }, stuLi.token);
  assert.equal(regLi.statusCode, 201);
  assert.equal(regLi.json.status, 'waitlisted');

  const regZhao = await callApi('POST', '/api/registrations', { activity_id: actId }, stuZhao.token);
  assert.equal(regZhao.statusCode, 201);
  assert.equal(regZhao.json.status, 'waitlisted');

  // 教務嘗試通過已有錄取的李思涵 -> 應觸發 409 RESERVED_SPOT_ONLY 保護攔截
  const blockLi = await callApi('POST', `/api/registrations/${regLi.json.registration.id}/review`, {
    action: 'approve',
  }, admin.token);
  assert.equal(blockLi.statusCode, 409);
  assert.equal(blockLi.json.code, 'RESERVED_SPOT_ONLY');

  // 教務通過 0 錄取的趙梓軒 -> 直接成功動用彈性預留名額錄取！
  const okZhao = await callApi('POST', `/api/registrations/${regZhao.json.registration.id}/review`, {
    action: 'approve',
  }, admin.token);
  assert.equal(okZhao.statusCode, 200);
  assert.equal(okZhao.json.usedReservedSpot, true);
});

test('10. 安全防護：學生與非授課老師不可查閱課次考勤名單（含家長電話）', async () => {
  const stuLi = await loginAs('student_li');
  const teacherSu = await loginAs('teacher_su');
  const teacherLin = await loginAs('teacher_lin');

  // 課次 1 屬於機械人班（林明遠老師負責）
  const stuAttempt = await callApi('GET', '/api/attendance/session/1', null, stuLi.token);
  assert.equal(stuAttempt.statusCode, 403);

  const otherTeacherAttempt = await callApi('GET', '/api/attendance/session/1', null, teacherSu.token);
  assert.equal(otherTeacherAttempt.statusCode, 403);

  const ownerTeacherAttempt = await callApi('GET', '/api/attendance/session/1', null, teacherLin.token);
  assert.equal(ownerTeacherAttempt.statusCode, 200);
  assert.ok(ownerTeacherAttempt.json.roster.length > 0);
});

test('11. 時間驗證修復：單數小時（9:00 - 10:00）可正常建立與 CSV 匯入', async () => {
  const admin = await loginAs('admin');

  const createRes = await callApi('POST', '/api/activities', {
    title: '週六早鳥閱讀班',
    category: '社團拓展',
    teacher_id: admin.user.id,
    day_of_week: 6,
    start_time: '9:00',
    end_time: '10:00',
    capacity: 15,
  }, admin.token);
  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.json.activity.start_time, '09:00');
  assert.equal(createRes.json.activity.end_time, '10:00');
  assert.equal(createRes.json.activity.schedule_text, '逢星期六 09:00 - 10:00');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { seedIfEmpty } = require('../db/seed');
const { handleAuthRoutes } = require('../api/auth');
const { handleActivityRoutes } = require('../api/activities');
const { handleRegistrationRoutes } = require('../api/registrations');
const { handleAttendanceRoutes } = require('../api/attendance');
const { handleFollowupRoutes } = require('../api/followups');
const { handleExportRoutes } = require('../api/exports');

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
  assert.equal(res.statusCode, 200, `登录失败: ${username}`);
  return res.json;
}

test.beforeEach(() => {
  seedIfEmpty(true);
});

test.after(() => {
  // 测试结束后恢复干净的初始演示数据
  seedIfEmpty(true);
});

test('1. 账号登录、密码校验与学生注册流程', async () => {
  const badLogin = await callApi('POST', '/api/auth/login', { username: 'admin', password: 'wrong' });
  assert.equal(badLogin.statusCode, 401);

  const admin = await loginAs('admin');
  assert.equal(admin.user.role, 'admin');

  const regRes = await callApi('POST', '/api/auth/register', {
    username: 'student_new_test',
    password: 'pass1234',
    name: '测试同学',
    grade_class: '三年级(2)班',
    phone: '13900008888',
  });
  assert.equal(regRes.statusCode, 201);
  assert.equal(regRes.json.user.role, 'student');

  const meRes = await callApi('GET', '/api/auth/me', null, regRes.json.token);
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.json.user.name, '测试同学');
});

test('2. 课程发布与教师权限隔离', async () => {
  const admin = await loginAs('admin');
  const teacherSu = await loginAs('teacher_su');

  const createRes = await callApi('POST', '/api/activities', {
    title: '校园航模与无人机社团',
    category: '科技创客',
    teacher_id: teacherSu.user.id,
    location: '操场北侧',
    schedule_text: '每周二 16:00 - 17:30',
    start_date: '2026-12-22',
    end_date: '2027-01-26',
    capacity: 12,
    require_approval: true,
  }, admin.token);

  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.json.activity.session_count, 1, '填写开课日期时应自动生成第1课');

  // 林老师尝试修改苏老师负责的课程应被拒绝 (403)
  const teacherLin = await loginAs('teacher_lin');
  const forbidden = await callApi('PUT', `/api/activities/${createRes.json.activity.id}`, {
    title: '越权修改',
  }, teacherLin.token);
  assert.equal(forbidden.statusCode, 403);
});

test('3. 名额控制、满额自动候补与取消后自动递补', async () => {
  // 课程 1（机器人班）容量 3 人，已有 3 人已录取、赵梓轩候补第 1 位
  const newStu = await callApi('POST', '/api/auth/register', {
    username: 'stu_wait_2',
    password: '123456',
    name: '孙小美',
    grade_class: '五年级(3)班',
    phone: '13922223333',
  });

  // 新学生报名已满课程，应自动进入候补
  const regFull = await callApi('POST', '/api/registrations', {
    activity_id: 1,
    student_name: '孙小美',
    grade_class: '五年级(3)班',
    parent_contact: '13922223333',
  }, newStu.json.token);
  assert.equal(regFull.statusCode, 201);
  assert.equal(regFull.json.status, 'waitlisted');

  // 李思涵取消课程 1 报名 -> 系统应自动将第 1 位候补（赵梓轩）递补为 pending
  const stuLi = await loginAs('student_li');
  const liRegs = await callApi('GET', '/api/registrations?activity_id=1', null, stuLi.token);
  const liAct1 = liRegs.json.registrations.find((r) => r.status === 'approved');
  assert.ok(liAct1, '李思涵应有已录取的机器人班记录');

  const cancelRes = await callApi('POST', `/api/registrations/${liAct1.id}/cancel`, {}, stuLi.token);
  assert.equal(cancelRes.statusCode, 200);
  assert.equal(cancelRes.json.promoted.studentName, '赵梓轩');
  assert.equal(cancelRes.json.promoted.newStatus, 'pending');

  // 林老师审核通过赵梓轩
  const teacherLin = await loginAs('teacher_lin');
  const approveRes = await callApi('POST', `/api/registrations/${cancelRes.json.promoted.registrationId}/review`, {
    action: 'approve',
    review_comment: '递补录取，欢迎加入',
  }, teacherLin.token);
  assert.equal(approveRes.statusCode, 200);
  assert.equal(approveRes.json.status, 'approved');

  // 此时名额再次满员，若强行通过第 2 位候补（孙小美）应被拦截 (400)
  const overCap = await callApi('POST', `/api/registrations/${regFull.json.registration.id}/review`, {
    action: 'approve',
  }, teacherLin.token);
  assert.equal(overCap.statusCode, 400);
});

test('4. 课次考勤点名、学生在线请假与出勤率统计', async () => {
  const teacherLin = await loginAs('teacher_lin');
  const stuLi = await loginAs('student_li');

  // 新增第 3 课
  const newSess = await callApi('POST', '/api/activities/1/sessions', {
    session_date: '2026-12-30',
    topic: '第3课：循迹小车联调',
  }, teacherLin.token);
  assert.equal(newSess.statusCode, 201);
  const sessionId = newSess.json.session.id;

  // 学生李思涵提交第 3 课在线请假
  const leaveRes = await callApi('POST', '/api/attendance/leave-request', {
    session_id: sessionId,
    leave_reason: '参加区级朗诵比赛',
  }, stuLi.token);
  assert.equal(leaveRes.statusCode, 200);

  // 老师获取该课点名表，应能看到李思涵已标记为 leave
  const rosterRes = await callApi('GET', `/api/attendance/session/${sessionId}`, null, teacherLin.token);
  assert.equal(rosterRes.statusCode, 200);
  const liRow = rosterRes.json.roster.find((r) => r.student_name === '李思涵');
  assert.equal(liRow.attendance_status, 'leave');

  // 老师批量提交考勤（将王子豪记为缺勤，触发缺勤通知）
  const wangRow = rosterRes.json.roster.find((r) => r.student_name === '王子豪');
  const saveRes = await callApi('POST', `/api/attendance/session/${sessionId}`, {
    records: [
      { student_id: liRow.student_id, status: 'leave', leave_reason: liRow.leave_reason },
      { student_id: wangRow.student_id, status: 'absent', leave_reason: '未到校' },
    ],
  }, teacherLin.token);
  assert.equal(saveRes.statusCode, 200);
  assert.equal(saveRes.json.saved, 2);

  // 验证学生端出勤统计接口正常返回
  const stuSummary = await callApi('GET', '/api/attendance/summary', null, stuLi.token);
  assert.equal(stuSummary.statusCode, 200);
  assert.ok(stuSummary.json.stats.totalMarked >= 2);
});

test('5. 后续跟进发布、通知推送与 CSV 报表导出', async () => {
  const admin = await loginAs('admin');
  const stuLi = await loginAs('student_li');

  // 发布全班跟进并同步通知
  const fuRes = await callApi('POST', '/api/followups', {
    activity_id: 1,
    followup_type: 'homework',
    title: '提交避障小车测试视频',
    content: '请家长协助录制30秒小车运行视频用于期末展示',
    due_date: '2026-12-28',
    notify_students: true,
  }, admin.token);
  assert.equal(fuRes.statusCode, 201);

  // 切换跟进状态为已完成
  const toggleRes = await callApi('POST', `/api/followups/${fuRes.json.followup.id}/toggle`, {}, admin.token);
  assert.equal(toggleRes.statusCode, 200);
  assert.equal(toggleRes.json.status, 'done');

  // 李思涵应收到该条站内通知
  const notifs = await callApi('GET', '/api/notifications', null, stuLi.token);
  assert.ok(notifs.json.notifications.some((n) => n.title.includes('提交避障小车测试视频')));

  // 导出报名名单与考勤 CSV（验证 UTF-8 BOM 与中文表头）
  const regCsv = await callApi('GET', `/api/exports/registrations.csv?token=${admin.token}`);
  assert.equal(regCsv.statusCode, 200);
  assert.ok(regCsv.raw.startsWith('\uFEFF'), 'CSV 应包含 UTF-8 BOM 以兼容 Excel');
  assert.ok(regCsv.raw.includes('活动课程,类别,负责老师,学生姓名'));

  const attCsv = await callApi('GET', `/api/exports/attendance.csv?token=${admin.token}`);
  assert.equal(attCsv.statusCode, 200);
  assert.ok(attCsv.raw.includes('活动课程,课次,上课日期,课程主题'));
});

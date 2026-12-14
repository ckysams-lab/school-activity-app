const { db, hashPassword } = require('./database');

function seedIfEmpty(force = false) {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount > 0 && !force) {
    return false;
  }

  if (force) {
    db.exec(`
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
  }

  const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, name, role, grade_class, phone)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const defaultPass = hashPassword('123456');
  const adminPass = hashPassword(process.env.ADMIN_PASSWORD || '123456');

  const adminId = insertUser.run('admin', adminPass, '陈教务（管理员）', 'admin', '教务处', '13800000001').lastInsertRowid;
  const teacher1Id = insertUser.run('teacher_lin', defaultPass, '林明远老师', 'teacher', '科技教研组', '13800001001').lastInsertRowid;
  const teacher2Id = insertUser.run('teacher_su', defaultPass, '苏婉清老师', 'teacher', '艺术教研组', '13800001002').lastInsertRowid;
  const teacher3Id = insertUser.run('teacher_zhou', defaultPass, '周健强老师', 'teacher', '体育教研组', '13800001003').lastInsertRowid;

  const stu1Id = insertUser.run('student_li', defaultPass, '李思涵', 'student', '五年级(1)班', '13911112221').lastInsertRowid;
  const stu2Id = insertUser.run('student_wang', defaultPass, '王子豪', 'student', '五年级(2)班', '13911112222').lastInsertRowid;
  const stu3Id = insertUser.run('student_zhang', defaultPass, '张悦宁', 'student', '四年级(3)班', '13911112223').lastInsertRowid;
  const stu4Id = insertUser.run('student_zhao', defaultPass, '赵梓轩', 'student', '六年级(1)班', '13911112224').lastInsertRowid;

  const insertActivity = db.prepare(`
    INSERT INTO activities (
      title, category, description, teacher_id, location, schedule_text,
      start_date, end_date, capacity, require_approval, status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const act1Id = insertActivity.run(
    '少儿机器人与创意编程班',
    '科技创客',
    '通过图形化编程与传感器搭建，培养学生逻辑思维与动手实践能力，期末将参加校级科创展示。',
    teacher1Id,
    '实验楼 302 创客教室',
    '每周三 16:00 - 17:30',
    '2026-12-16',
    '2027-01-20',
    3, // 故意设置小名额便于演示满额与候补自动递补
    1,
    'open',
    adminId
  ).lastInsertRowid;

  const act2Id = insertActivity.run(
    '水彩风景与绘本创作工坊',
    '艺术美术',
    '学习水彩叠色与绘本分镜构图，每位同学完成一本属于自己的原创校园绘本作品。',
    teacher2Id,
    '艺术楼 201 美术室',
    '每周四 15:45 - 17:15',
    '2026-12-17',
    '2027-01-21',
    15,
    0, // 无需审核，直接通过
    'open',
    adminId
  ).lastInsertRowid;

  const act3Id = insertActivity.run(
    '校园青少年篮球进阶训练营',
    '体育运动',
    '围绕运球基本功、团队配合与体能训练展开，选拔优秀队员加入校篮球队梯队。',
    teacher3Id,
    '室内体育馆 1 号场',
    '每周五 16:00 - 17:30',
    '2026-12-18',
    '2027-01-22',
    20,
    1,
    'open',
    adminId
  ).lastInsertRowid;

  // 报名数据（演示已通过、待审核、候补中状态）
  const insertReg = db.prepare(`
    INSERT INTO registrations (
      activity_id, student_id, student_name, grade_class, parent_contact,
      note, status, review_comment, reviewed_by, reviewed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 机器人班（名额3人）：2人已通过，1人待审核，1人候补演示
  insertReg.run(act1Id, stu1Id, '李思涵', '五年级(1)班', '李妈妈 13911112221', '有Scratch基础，对机器人很感兴趣', 'approved', '基础扎实，欢迎加入！', teacher1Id, '2026-12-12 10:20:00');
  insertReg.run(act1Id, stu2Id, '王子豪', '五年级(2)班', '王爸爸 13911112222', '希望锻炼逻辑思维', 'approved', '已通过审核', teacher1Id, '2026-12-12 14:05:00');
  insertReg.run(act1Id, stu3Id, '张悦宁', '四年级(3)班', '张妈妈 13911112223', '初次接触编程，愿意认真学习', 'approved', '已通过，名额已满', teacher1Id, '2026-12-13 09:10:00');
  insertReg.run(act1Id, stu4Id, '赵梓轩', '六年级(1)班', '赵爸爸 13911112224', '去年参加过校科技节', 'waitlisted', '', null, null);

  // 水彩工坊：免审核，直接通过
  insertReg.run(act2Id, stu1Id, '李思涵', '五年级(1)班', '李妈妈 13911112221', '喜欢画画', 'approved', '免审核自动通过', null, '2026-12-12 11:00:00');
  insertReg.run(act2Id, stu3Id, '张悦宁', '四年级(3)班', '张妈妈 13911112223', '自备水彩笔', 'approved', '免审核自动通过', null, '2026-12-13 15:30:00');

  // 篮球营：1人已通过，1人待审核
  insertReg.run(act3Id, stu2Id, '王子豪', '五年级(2)班', '王爸爸 13911112222', '每周坚持打篮球', 'approved', '体能达标，欢迎参加', teacher3Id, '2026-12-13 16:00:00');
  insertReg.run(act3Id, stu4Id, '赵梓轩', '六年级(1)班', '赵爸爸 13911112224', '身高162cm，希望担任后卫', 'pending', '', null, null);

  // 课次数据
  const insertSession = db.prepare(`
    INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
    VALUES (?, ?, ?, ?)
  `);

  const s1_1 = insertSession.run(act1Id, 1, '2026-12-16', '第1课：认识主控板与超声波传感器').lastInsertRowid;
  const s1_2 = insertSession.run(act1Id, 2, '2026-12-23', '第2课：自动避障小车搭建与调试').lastInsertRowid;
  const s2_1 = insertSession.run(act2Id, 1, '2026-12-17', '第1课：水彩晕染技法与校园写生').lastInsertRowid;
  const s3_1 = insertSession.run(act3Id, 1, '2026-12-18', '第1课：运球基础与折返跑体能测试').lastInsertRowid;

  // 考勤数据
  const insertAttendance = db.prepare(`
    INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  insertAttendance.run(s1_1, act1Id, stu1Id, 'present', '', teacher1Id);
  insertAttendance.run(s1_1, act1Id, stu2Id, 'late', '放学整理书包晚到5分钟', teacher1Id);
  insertAttendance.run(s1_1, act1Id, stu3Id, 'leave', '家长提前申请：牙科复诊', teacher1Id);
  insertAttendance.run(s2_1, act2Id, stu1Id, 'present', '', teacher2Id);
  insertAttendance.run(s2_1, act2Id, stu3Id, 'present', '', teacher2Id);
  insertAttendance.run(s3_1, act3Id, stu2Id, 'present', '', teacher3Id);

  // 后续跟进工作记录
  const insertFollowup = db.prepare(`
    INSERT INTO followups (activity_id, student_id, author_id, followup_type, title, content, status, due_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertFollowup.run(
    act1Id,
    null,
    teacher1Id,
    'reminder',
    '下周上课请自备4节5号电池',
    '第2课将进行自动避障小车实测，请各位同学提前准备好电池并检查零件盒。',
    'open',
    '2026-12-22'
  );
  insertFollowup.run(
    act1Id,
    stu3Id,
    teacher1Id,
    'parent_contact',
    '第1课请假补课资料推送',
    '已联系张悦宁家长，发送第1课传感器接线图与预习视频，下周三提前10分钟到教室协助补齐搭建进度。',
    'done',
    '2026-12-18'
  );
  insertFollowup.run(
    act2Id,
    null,
    teacher2Id,
    'homework',
    '收集校园一角照片作为绘本素材',
    '请同学们在周末拍摄2-3张喜欢的校园角落照片，下次课用于分镜草图设计。',
    'open',
    '2026-12-24'
  );
  insertFollowup.run(
    act3Id,
    stu2Id,
    teacher3Id,
    'progress',
    '运球稳定性进步明显',
    '王子豪左手运球节奏提升很快，建议课后每天练习10分钟高低运球切换。',
    'done',
    '2026-12-20'
  );

  // 站内通知
  const insertNotif = db.prepare(`
    INSERT INTO notifications (user_id, title, content, is_read)
    VALUES (?, ?, ?, ?)
  `);

  insertNotif.run(stu1Id, '报名审核通过', '您报名的《少儿机器人与创意编程班》已审核通过，请按时于每周三 16:00 到实验楼 302 报到。', 0);
  insertNotif.run(stu4Id, '已进入候补名单', '《少儿机器人与创意编程班》当前名额已满，您已进入候补队列第 1 位，如有空缺系统将自动为您递补。', 0);
  insertNotif.run(teacher3Id, '新的报名待审核', '六年级(1)班 赵梓轩 报名了《校园青少年篮球进阶训练营》，请及时审核。', 0);

  return true;
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const seeded = seedIfEmpty(force);
  console.log(seeded ? '示例数据初始化完成！' : '数据库已有数据，跳过初始化（如需重置请运行 node db/seed.js --force）。');
}

module.exports = { seedIfEmpty };

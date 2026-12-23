const { db, hashPassword } = require('./database');

async function seedIfEmpty(force = false) {
  const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM users');
  const userCount = Number(row?.cnt || 0);
  if (userCount > 0 && !force) {
    return false;
  }

  if (force) {
    await db.clearAllTables();
  }

  const defaultPass = hashPassword('123456');
  const adminPass = hashPassword(process.env.ADMIN_PASSWORD || '123456');

  const userIds = await db.batchInsert(
    'users',
    ['username', 'password_hash', 'name', 'role', 'grade_class', 'phone'],
    [
      ['admin', adminPass, '陳教務（管理員）', 'admin', '教務處', '13800000001'],
      ['teacher_lin', defaultPass, '林明遠老師', 'teacher', '科技教研組', '13800001001'],
      ['teacher_su', defaultPass, '蘇婉清老師', 'teacher', '藝術教研組', '13800001002'],
      ['teacher_zhou', defaultPass, '周健強老師', 'teacher', '體育教研組', '13800001003'],
      ['student_li', defaultPass, '李思涵', 'student', '五年級(1)班', '13911112221'],
      ['student_wang', defaultPass, '王子豪', 'student', '五年級(2)班', '13911112222'],
      ['student_zhang', defaultPass, '張悅寧', 'student', '四年級(3)班', '13911112223'],
      ['student_zhao', defaultPass, '趙梓軒', 'student', '六年級(1)班', '13911112224'],
    ],
    { returningId: true }
  );

  const [adminId, teacher1Id, teacher2Id, teacher3Id, stu1Id, stu2Id, stu3Id, stu4Id] = userIds;

  const actIds = await db.batchInsert(
    'activities',
    [
      'title', 'category', 'description', 'teacher_id', 'location', 'schedule_text',
      'day_of_week', 'start_time', 'end_time',
      'start_date', 'end_date', 'capacity', 'require_approval', 'status', 'created_by',
    ],
    [
      [
        '少兒機械人與創意編程班', '科技創客',
        '透過圖形化編程與感應器組裝，培養學生邏輯思維與動手實踐能力，學期末將參加校級科創展示。',
        teacher1Id, '實驗樓 302 創客教室', '逢星期三 16:00 - 17:30',
        3, '16:00', '17:30', '2026-12-16', '2027-01-20', 3, 1, 'open', adminId,
      ],
      [
        '水彩風景與繪本創作工坊', '藝術美術',
        '學習水彩疊色與繪本分鏡構圖，每位同學將完成一本屬於自己的原創校園繪本作品。',
        teacher2Id, '藝術樓 201 美術室', '逢星期四 15:45 - 17:15',
        4, '15:45', '17:15', '2026-12-17', '2027-01-21', 15, 0, 'open', adminId,
      ],
      [
        '校園青少年籃球進階訓練營', '體育運動',
        '圍繞運球基本功、團隊配合與體能訓練展開，選拔優秀隊員加入校籃球隊梯隊。',
        teacher3Id, '室內體育館 1 號場', '逢星期五 16:00 - 17:30',
        5, '16:00', '17:30', '2026-12-18', '2027-01-22', 20, 1, 'open', adminId,
      ],
      [
        '校園英文戲劇與演說社', '社團拓展',
        '透過英語短劇排演與即席演說訓練，提升學生英語口語表達能力與舞台自信。',
        teacher2Id, '綜合樓 401 禮堂小劇場', '逢星期三 16:30 - 18:00',
        3, '16:30', '18:00', '2026-12-16', '2027-01-20', 16, 1, 'open', adminId,
      ],
      [
        '週六羽毛球興趣與雙打班', '體育運動',
        '逢星期六上午練習高遠球、網前小球及雙打配合。',
        teacher3Id, '室內體育館 2 號場', '逢星期六 09:30 - 11:00',
        6, '09:30', '11:00', '2026-12-19', '2027-01-23', 14, 1, 'open', adminId,
      ],
      [
        '週六科學實驗與小發明工坊', '科技創客',
        '透過趣味物理化學實驗，培養學生動手探究與科學解難能力。',
        teacher1Id, '實驗樓 201 科學室', '逢星期六 11:15 - 12:45',
        6, '11:15', '12:45', '2026-12-19', '2027-01-23', 12, 1, 'open', adminId,
      ],
    ],
    { returningId: true }
  );

  const [act1Id, act2Id, act3Id, act4Id, act5Id, act6Id] = actIds;

  await db.batchInsert(
    'registrations',
    [
      'activity_id', 'student_id', 'student_name', 'grade_class', 'parent_contact',
      'note', 'priority_rank', 'status', 'review_comment', 'reviewed_by', 'reviewed_at',
    ],
    [
      [act1Id, stu1Id, '李思涵', '五年級(1)班', '李媽媽 13911112221', '有 Scratch 基礎，對機械人很感興趣', 1, 'approved', '基礎紮實，歡迎加入！', teacher1Id, '2026-12-12 10:20:00'],
      [act1Id, stu2Id, '王子豪', '五年級(2)班', '王爸爸 13911112222', '希望鍛鍊邏輯思維', 1, 'approved', '已通過審核', teacher1Id, '2026-12-12 14:05:00'],
      [act1Id, stu3Id, '張悅寧', '四年級(3)班', '張媽媽 13911112223', '初次接觸編程，願意認真學習', 1, 'approved', '已通過，名額已滿', teacher1Id, '2026-12-13 09:10:00'],
      [act1Id, stu4Id, '趙梓軒', '六年級(1)班', '趙爸爸 13911112224', '去年參加過校科技節', 1, 'waitlisted', '', null, null],

      [act2Id, stu1Id, '李思涵', '五年級(1)班', '李媽媽 13911112221', '喜歡畫畫', 2, 'approved', '免審核自動錄取', null, '2026-12-12 11:00:00'],
      [act2Id, stu3Id, '張悅寧', '四年級(3)班', '張媽媽 13911112223', '自備水彩筆', 2, 'approved', '免審核自動錄取', null, '2026-12-13 15:30:00'],

      [act3Id, stu2Id, '王子豪', '五年級(2)班', '王爸爸 13911112222', '每週堅持打籃球', 2, 'approved', '體能達標，歡迎參加', teacher3Id, '2026-12-13 16:00:00'],
      [act3Id, stu4Id, '趙梓軒', '六年級(1)班', '趙爸爸 13911112224', '身高162cm，希望擔任後衛', 2, 'pending', '', null, null],

      [act4Id, stu2Id, '王子豪', '五年級(2)班', '王爸爸 13911112222', '同時想參加英文話劇表演', 3, 'pending', '系統偵測到與《少兒機械人與創意編程班》時間重疊', null, null],

      [act5Id, stu4Id, '趙梓軒', '六年級(1)班', '趙爸爸 13911112224', '星期六想做運動', 3, 'pending', '', null, null],
      [act6Id, stu4Id, '趙梓軒', '六年級(1)班', '趙爸爸 13911112224', '對科學實驗很感興趣', 4, 'rejected', '首輪名額緊張，暫未錄取', teacher1Id, '2026-12-14 10:00:00'],
    ]
  );

  const sessionIds = await db.batchInsert(
    'class_sessions',
    ['activity_id', 'session_no', 'session_date', 'topic'],
    [
      [act1Id, 1, '2026-12-16', '第1課：認識主控板與超聲波感應器'],
      [act1Id, 2, '2026-12-23', '第2課：自動避障小車組裝與調試'],
      [act2Id, 1, '2026-12-17', '第1課：水彩暈染技法與校園寫生'],
      [act3Id, 1, '2026-12-18', '第1課：運球基礎與折返跑體能測試'],
      [act4Id, 1, '2026-12-16', '第1課：英文發聲練習與角色試鏡'],
    ],
    { returningId: true }
  );

  const [s1_1, , s2_1, s3_1] = sessionIds;

  await db.batchInsert(
    'attendance_records',
    ['session_id', 'activity_id', 'student_id', 'status', 'leave_reason', 'marked_by'],
    [
      [s1_1, act1Id, stu1Id, 'present', '', teacher1Id],
      [s1_1, act1Id, stu2Id, 'late', '放學整理書包遲到5分鐘', teacher1Id],
      [s1_1, act1Id, stu3Id, 'leave', '家長提前請假：牙科覆診', teacher1Id],
      [s2_1, act2Id, stu1Id, 'present', '', teacher2Id],
      [s2_1, act2Id, stu3Id, 'present', '', teacher2Id],
      [s3_1, act3Id, stu2Id, 'present', '', teacher3Id],
    ]
  );

  await db.batchInsert(
    'followups',
    ['activity_id', 'student_id', 'author_id', 'followup_type', 'title', 'content', 'status', 'due_date'],
    [
      [act1Id, null, teacher1Id, 'reminder', '下週上課請自備4粒AA電池', '第2課將進行自動避障小車實測，請各位同學提前準備好電池並檢查零件盒。', 'open', '2026-12-22'],
      [act1Id, stu3Id, teacher1Id, 'parent_contact', '第1課請假補課資料推送', '已聯絡張悅寧家長，傳送第1課感應器接線圖與預習影片，下星期三提早10分鐘到教室協助補齊組裝進度。', 'done', '2026-12-18'],
      [act2Id, null, teacher2Id, 'homework', '收集校園一角相片作為繪本素材', '請同學們於週末拍攝2至3張喜愛的校園角落相片，下次課堂用於分鏡草圖設計。', 'open', '2026-12-24'],
      [act3Id, stu2Id, teacher3Id, 'progress', '運球穩定度進步明顯', '王子豪左手運球節奏提升很快，建議課後每天練習10分鐘高低運球切換。', 'done', '2026-12-20'],
    ]
  );

  await db.batchInsert(
    'notifications',
    ['user_id', 'title', 'content', 'is_read'],
    [
      [stu1Id, '報名審核通過', '您報名的《少兒機械人與創意編程班》已審核通過，請準時於逢星期三 16:00 到實驗樓 302 報到。', 0],
      [stu4Id, '已進入候補名單', '《少兒機械人與創意編程班》目前名額已滿，您已進入候補隊列第 1 位，如有空缺系統將自動為您遞補。', 0],
      [teacher3Id, '新的報名待審核', '六年級(1)班 趙梓軒 報名了《校園青少年籃球進階訓練營》，請及時審核。', 0],
      [teacher2Id, '偵測到學生撞堂報名', '五年級(2)班 王子豪 報名《校園英文戲劇與演說社》與已錄取的《少兒機械人與創意編程班》時間重疊，請留意審核。', 0],
    ]
  );

  return true;
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  seedIfEmpty(force)
    .then((seeded) => {
      console.log(seeded ? '示範資料初始化完成！' : '資料庫已有資料，跳過初始化（如需重設請執行 node db/seed.js --force）。');
    })
    .catch((err) => {
      console.error('初始化失敗:', err);
      process.exit(1);
    });
}

module.exports = { seedIfEmpty };

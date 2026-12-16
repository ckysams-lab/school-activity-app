const { db, hashPassword } = require('./database');

// Deterministic PRNG (Mulberry32) so 700-student simulation is realistic & reproducible
function createRng(seed = 20261216) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SURNAMES = [
  '陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊',
  '許', '鄭', '謝', '郭', '洪', '曾', '邱', '廖', '賴', '周',
  '徐', '蘇', '葉', '莊', '呂', '江', '何', '蕭', '羅', '高',
  '潘', '簡', '朱', '鍾', '游', '彭', '詹', '胡', '施', '沈',
  '余', '盧', '梁', '趙', '顏', '柯', '翁', '魏', '孫', '戴',
];

const GIVEN_FIRST = [
  '子', '梓', '宇', '思', '悅', '嘉', '浩', '軒', '樂', '晞',
  '朗', '晴', '諾', '澄', '熙', '彥', '柏', '卓', '泳', '心',
  '芷', '鎧', '駿', '凱', '承', '天', '安', '希', '逸', '詠',
];

const GIVEN_SECOND = [
  '軒', '涵', '豪', '寧', '恩', '怡', '然', '文', '欣', '琳',
  '俊', '傑', '彤', '希', '瑤', '謙', '賢', '鋒', '琪', '盈',
  '樺', '宏', '穎', '瑜', '晴', '柔', '睿', '哲', '信', '澄',
];

const GRADES = ['一年級', '二年級', '三年級', '四年級', '五年級', '六年級'];
const CLASSES_PER_GRADE = ['(1)班', '(2)班', '(3)班', '(4)班'];

function seed700SchoolSimulation() {
  const rng = createRng(20261216);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const randInt = (min, max) => Math.floor(rng() * (max - min + 1)) + min;

  const t0 = Date.now();
  const defaultPass = hashPassword('123456');
  const adminPass = hashPassword(process.env.ADMIN_PASSWORD || '123456');

  db.exec('BEGIN TRANSACTION;');
  try {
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

    const insertUser = db.prepare(`
      INSERT INTO users (username, password_hash, name, role, grade_class, phone)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    // 1. 管理員與 12 位授課老師（保留原有示範帳號以便一鍵登入）
    const adminId = Number(insertUser.run('admin', adminPass, '陳教務（管理員）', 'admin', '教務處', '91000001').lastInsertRowid);

    const teacherDefs = [
      ['teacher_lin', '林明遠老師', '科技教研組', '91001001'],
      ['teacher_su', '蘇婉清老師', '藝術教研組', '91001002'],
      ['teacher_zhou', '周健強老師', '體育教研組', '91001003'],
      ['teacher_ho', '何志豪老師', '體育教研組', '91001004'],
      ['teacher_wong', '黃美玲老師', '音樂教研組', '91001005'],
      ['teacher_chan', '陳家俊老師', 'STEAM 創科組', '91001006'],
      ['teacher_cheung', '張淑儀老師', '英文科組', '91001007'],
      ['teacher_lau', '劉國強老師', '數學奧林匹克組', '91001008'],
      ['teacher_ng', '吳佩珊老師', '視藝科組', '91001009'],
      ['teacher_tsang', '曾偉文老師', '棋藝及邏輯組', '91001010'],
      ['teacher_leung', '梁嘉欣老師', '舞蹈及戲劇組', '91001011'],
      ['teacher_kwok', '郭志明老師', '童軍及領袖組', '91001012'],
    ];

    const teacherIds = teacherDefs.map(([u, name, dept, phone]) =>
      Number(insertUser.run(u, defaultPass, name, 'teacher', dept, phone).lastInsertRowid)
    );

    // 2. 生成 700 名學生（包含 4 位保留的示範學生帳號 + 696 名全校學生，分佈於小一至小六共 24 班）
    const students = [];
    const presetStudents = [
      ['student_li', '李思涵', '五年級(1)班', '李媽媽 92112221'],
      ['student_wang', '王子豪', '五年級(2)班', '王爸爸 92112222'],
      ['student_zhang', '張悅寧', '四年級(3)班', '張媽媽 92112223'],
      ['student_zhao', '趙梓軒', '六年級(1)班', '趙爸爸 92112224'],
    ];

    for (const [u, name, gc, phone] of presetStudents) {
      const id = Number(insertUser.run(u, defaultPass, name, 'student', gc, phone).lastInsertRowid);
      students.push({ id, username: u, name, grade_class: gc, phone });
    }

    const usedNames = new Set(presetStudents.map((s) => s[1]));
    for (let i = 5; i <= 700; i++) {
      const gradeIdx = Math.floor(((i - 1) / 700) * GRADES.length);
      const classIdx = (i - 1) % CLASSES_PER_GRADE.length;
      const grade_class = `${GRADES[Math.min(gradeIdx, 5)]}${CLASSES_PER_GRADE[classIdx]}`;
      let fullName = '';
      for (let attempt = 0; attempt < 10; attempt++) {
        fullName = `${pick(SURNAMES)}${pick(GIVEN_FIRST)}${pick(GIVEN_SECOND)}`;
        if (!usedNames.has(fullName)) break;
      }
      usedNames.add(fullName);
      const username = `stu_${String(i).padStart(4, '0')}`;
      const parentPrefix = rng() > 0.5 ? `${fullName[0]}媽媽` : `${fullName[0]}爸爸`;
      const phone = `${parentPrefix} 9${String(3000000 + i)}`;
      const id = Number(insertUser.run(username, defaultPass, fullName, 'student', grade_class, phone).lastInsertRowid);
      students.push({ id, username, name: fullName, grade_class, phone });
    }

    // 3. 建立 22 門真實全校活動課程（涵蓋星期一至星期六，其中星期六有 8 門熱門課程且含重疊時段）
    const insertActivity = db.prepare(`
      INSERT INTO activities (
        title, category, description, teacher_id, location, schedule_text,
        day_of_week, start_time, end_time,
        start_date, end_date, capacity, reserved_spots, require_approval, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `);

    const activityDefs = [
      // 平日課程 (14 門)
      ['少兒機械人與創意編程班', '科技創客', '透過圖形化編程與感應器組裝，培養邏輯思維與動手能力。', 0, '實驗樓 302 創客室', 3, '16:00', '17:30', 24, 1],
      ['水彩風景與繪本創作工坊', '藝術美術', '學習水彩疊色與繪本分鏡構圖，完成個人原創繪本。', 1, '藝術樓 201 美術室', 4, '15:45', '17:15', 25, 0],
      ['校園青少年籃球進階訓練營', '體育運動', '運球基本功、團隊配合與體能訓練，選拔校隊梯隊。', 2, '室內體育館 1 號場', 5, '16:00', '17:30', 28, 1],
      ['校園英文戲劇與演說社', '社團拓展', '英語短劇排演與即席演說訓練，提升口語與舞台自信。', 6, '綜合樓 401 小劇場', 3, '16:30', '18:00', 24, 1],
      ['小學奧數與邏輯解難班', '學科競賽', '系統訓練高階數學思維，備戰校際數學邀請賽。', 7, '教學樓 305 室', 1, '15:45', '17:00', 30, 1],
      ['校隊乒乓球基礎與強化班', '體育運動', '正反手攻球、發球與步法訓練。', 3, '有蓋操場乒乓區', 1, '16:00', '17:30', 24, 1],
      ['校園合唱團與聲樂訓練', '藝術美術', '發聲技巧與多聲部合唱，參加校際音樂節演出。', 4, '音樂室 102', 2, '15:45', '17:15', 35, 1],
      ['無人機編隊與航模製作社', '科技創客', '認識空氣動力學並進行室內安全無人機編程飛行。', 5, '禮堂及創科室', 2, '16:00', '17:30', 20, 1],
      ['中國書法與硬筆美字班', '藝術美術', '楷書結構與執筆姿勢訓練，培養專注與審美。', 8, '視藝室 203', 4, '16:00', '17:15', 24, 0],
      ['國際象棋與策略思維社', '社團拓展', '開局原則、殘局戰術與校內積分對弈。', 9, '活動室 108', 2, '16:15', '17:30', 26, 0],
      ['現代舞與律動表演隊', '藝術美術', '節奏訓練、身體協調及校慶舞台編舞。', 10, '舞蹈室 301', 5, '15:45', '17:15', 24, 1],
      ['幼童軍與團隊領袖訓練', '社團拓展', '繩結技能、步操紀律、戶外安全及團隊服務精神。', 11, '操場及多用途室', 5, '16:00', '17:30', 32, 1],
      ['劍橋英語閱讀與故事會', '學科競賽', '精讀英文繪本與分組朗讀表演。', 6, '英語活動室 204', 1, '16:00', '17:15', 25, 0],
      ['趣味科學實驗探究小組', '科技創客', '每周動手做一件生活中的物理化學小實驗。', 0, '科學室 202', 4, '16:00', '17:30', 22, 1],

      // 星期六熱門課程 (8 門，上午與下午各有重疊時段，真實模擬搶報與撞堂)
      ['週六羽毛球興趣與雙打班', '體育運動', '逢星期六上午練習高遠球、網前小球及雙打配合。', 2, '室內體育館 2 號場', 6, '09:00', '10:30', 22, 1],
      ['週六 STEAM 樂高機械人挑戰班', '科技創客', '備戰全港青少年機械人賽事，組裝與感應器調試。', 5, '創客教室 302', 6, '09:00', '10:30', 18, 1],
      ['週六創意油畫與黏土雕塑班', '藝術美術', '運用壓克力顏料與輕黏土創作立體校園作品。', 1, '美術室 201', 6, '09:30', '11:00', 20, 1],
      ['週六劍擊入門與步法班', '體育運動', '學習花劍安全禮儀、弓步進攻與反應對練。', 3, '禮堂西翼', 6, '10:00', '11:30', 16, 1],
      ['週六兒童編程 Scratch 與 AI 繪圖', '科技創客', '製作互動小遊戲與認識生成式 AI 創作工具。', 0, '電腦室 402', 6, '10:30', '12:00', 24, 1],
      ['週六足球校隊青訓班', '體育運動', '盤帶、傳射配合及分組七人賽實戰訓練。', 3, '大操場足球場', 6, '10:45', '12:15', 26, 1],
      ['週六小主持與粵普英朗誦班', '社團拓展', '咬字發音、台風訓練及校際朗誦比賽備賽。', 10, '小劇場 401', 6, '11:00', '12:30', 20, 1],
      ['週六魔術方塊與速算達人班', '學科競賽', '三階魔方還原公式與心算技巧趣味訓練。', 9, '教學樓 306 室', 6, '11:15', '12:45', 22, 1],
    ];

    const weekdayMap = { 1: '星期一', 2: '星期二', 3: '星期三', 4: '星期四', 5: '星期五', 6: '星期六', 7: '星期日' };
    const activities = [];
    for (const def of activityDefs) {
      const [title, category, desc, tIdx, loc, dow, st, et, cap, reqApp] = def;
      const reservedSpots = 2; // 每班預設保留 2 個彈性名額，專供 0 錄取學生補位使用
      const scheduleText = `逢${weekdayMap[dow]} ${st} - ${et}`;
      const id = Number(
        insertActivity.run(
          title, category, desc, teacherIds[tIdx], loc, scheduleText,
          dow, st, et, '2026-12-19', '2027-02-06', cap, reservedSpots, reqApp, adminId
        ).lastInsertRowid
      );
      activities.push({ id, title, dow, st, et, cap, generalCap: cap - reservedSpots, reservedSpots, reqApp, teacherId: teacherIds[tIdx], approvedNow: 0 });
    }

    const satActivities = activities.filter((a) => a.dow === 6);
    const weekdayActivities = activities.filter((a) => a.dow !== 6);

    // 4. 模擬真實報名分佈（~2,000+ 筆報名）
    const insertReg = db.prepare(`
      INSERT INTO registrations (
        activity_id, student_id, student_name, grade_class, parent_contact,
        note, priority_rank, status, review_comment, reviewed_by, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const regPairs = new Set(); // prevent duplicate (student_id, activity_id)
    const studentApprovedCount = new Map();

    function addReg(stu, act, priority, status, note = '', comment = '') {
      const key = `${stu.id}:${act.id}`;
      if (regPairs.has(key)) return false;
      regPairs.add(key);
      if (status === 'approved') {
        act.approvedNow++;
        studentApprovedCount.set(stu.id, (studentApprovedCount.get(stu.id) || 0) + 1);
      }
      insertReg.run(
        act.id, stu.id, stu.name, stu.grade_class, stu.phone,
        note, priority, status, comment,
        status === 'approved' || status === 'rejected' ? act.teacherId : null,
        status === 'approved' || status === 'rejected' ? '2026-12-15 14:30:00' : null
      );
      return true;
    }

    // (A) 刻意重現貴校真實案例：趙梓軒 + 另外 24 位學生「星期六報了 4~5 門班卻 0 錄取」
    const zhao = students[3];
    for (let k = 0; k < 5; k++) {
      const act = satActivities[k];
      const st = k < 2 ? 'rejected' : k < 4 ? 'waitlisted' : 'pending';
      addReg(zhao, act, k + 1, st, '星期六非常希望報讀活動班', st === 'rejected' ? '名額緊張，首輪未獲錄取' : '');
    }

    // 另選 24 位學生（編號 5~28）同樣報讀 3~5 門星期六課程，但目前 0 錄取（讓教務處一眼在「零錄取優先關顧」中發現！）
    for (let idx = 4; idx < 28; idx++) {
      const stu = students[idx];
      const count = randInt(3, 5);
      const chosen = [...satActivities].sort(() => rng() - 0.5).slice(0, count);
      chosen.forEach((act, p) => {
        const st = p === 0 ? 'rejected' : p < 3 ? 'waitlisted' : 'pending';
        addReg(stu, act, p + 1, st, '希望能安排星期六活動班', st === 'rejected' ? '首輪抽籤未中' : '');
      });
    }

    // (B) 刻意重現另一端不均現象：李思涵、王子豪 + 另外 45 位學生「報讀多班且錄取 3~4 班（含部分撞堂）」
    const li = students[0];
    addReg(li, activities[0], 1, 'approved', '有編程基礎', '表現優秀，通過');
    addReg(li, activities[1], 2, 'approved', '喜愛繪畫', '免審核自動錄取');
    addReg(li, satActivities[0], 3, 'approved', '打羽毛球', '通過錄取');

    const wang = students[1];
    addReg(wang, activities[0], 1, 'approved', '對機械人有興趣', '通過錄取');
    addReg(wang, activities[2], 2, 'approved', '熱愛籃球', '體能達標');
    addReg(wang, activities[3], 3, 'pending', '想學英文話劇', '系統偵測到與機械人班撞堂');
    addReg(wang, satActivities[1], 4, 'approved', '想參加機械人比賽', '通過錄取');

    const zhang = students[2];
    addReg(zhang, activities[1], 1, 'approved', '自備畫具', '免審核自動錄取');
    addReg(zhang, satActivities[2], 2, 'approved', '喜歡立體黏土', '通過錄取');

    // (C) 其餘 670 位全校學生模擬真實報名（每人報 1~4 門課程，涵蓋平日及星期六）
    for (let idx = 28; idx < students.length; idx++) {
      const stu = students[idx];
      // 約 10% 學生未報活動班（符合真實小學約 90% 參與率）
      if (rng() < 0.08) continue;

      const isMultiLucky = idx < 75; // 約 47 位學生幸運錄取多班（2~4 班）
      const numWanted = isMultiLucky ? randInt(3, 4) : randInt(1, 3);
      const pool = [...weekdayActivities, ...satActivities].sort(() => rng() - 0.5);
      const chosen = pool.slice(0, numWanted);

      chosen.forEach((act, p) => {
        let status;
        // 一般公開錄取只填到 generalCap（留出最後 2 個零錄取彈性預留位給教務處／老師手動調配）
        if (isMultiLucky && act.approvedNow < act.generalCap) {
          status = 'approved';
        } else if (act.approvedNow < act.generalCap) {
          const r = rng();
          status = !act.reqApp ? 'approved' : r < 0.65 ? 'approved' : r < 0.88 ? 'pending' : 'rejected';
        } else {
          const r = rng();
          status = r < 0.65 ? 'waitlisted' : r < 0.85 ? 'pending' : 'rejected';
        }
        addReg(stu, act, p + 1, status, '', status === 'approved' ? '審核通過' : '');
      });
    }

    // 5. 為每門課程建立 2 節課次，並為第 1 節建立真實考勤紀錄（出席 86%、遲到 5%、請假 6%、缺席 3%）
    const insertSession = db.prepare(`
      INSERT INTO class_sessions (activity_id, session_no, session_date, topic)
      VALUES (?, ?, ?, ?)
    `);
    const insertAtt = db.prepare(`
      INSERT INTO attendance_records (session_id, activity_id, student_id, status, leave_reason, marked_by)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const act of activities) {
      const s1 = Number(insertSession.run(act.id, 1, '2026-12-19', '第1課：開班導學與安全須知').lastInsertRowid);
      insertSession.run(act.id, 2, '2026-12-26', '第2課：核心技能分組練習');

      const enrolled = db.prepare("SELECT student_id FROM registrations WHERE activity_id = ? AND status = 'approved'").all(act.id);
      for (const e of enrolled) {
        const r = rng();
        const st = r < 0.86 ? 'present' : r < 0.91 ? 'late' : r < 0.97 ? 'leave' : 'absent';
        const reason = st === 'leave' ? '家長請假：身體不適／覆診' : st === 'late' ? '課後轉堂遲到 5 分鐘' : '';
        insertAtt.run(s1, act.id, e.student_id, st, reason, act.teacherId);
      }
    }

    // 6. 建立示範跟進紀錄與關鍵通知
    const insertFollowup = db.prepare(`
      INSERT INTO followups (activity_id, student_id, author_id, followup_type, title, content, status, due_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertFollowup.run(activities[0].id, null, teacherIds[0], 'reminder', '下週上課請自備 4 粒 AA 電池', '第2課將進行感應器實測，請提早準備。', 'open', '2026-12-25');
    insertFollowup.run(satActivities[0].id, null, teacherIds[2], 'reminder', '週六羽毛球班請穿著運動服與無痕球鞋', '室內體育館規定需穿淺色膠底運動鞋，並自備水樽。', 'open', '2026-12-25');
    insertFollowup.run(satActivities[1].id, null, teacherIds[5], 'homework', '繪製機械人結構草圖', '請同學利用週末構思避障機構草圖。', 'open', '2026-12-26');

    const insertNotif = db.prepare(`
      INSERT INTO notifications (user_id, title, content, is_read)
      VALUES (?, ?, ?, 0)
    `);
    insertNotif.run(adminId, '全校 700 名學生報讀模擬資料已就緒', '請前往「學生報讀總覽」查看 0 錄取風險學生（含星期六報讀 5 班未獲錄取案例）及「報名與撞堂」檢視時間衝突清單。');
    insertNotif.run(zhao.id, '星期六活動班候補與審核進度提醒', '您報讀的 5 門星期六活動班目前仍在候補／待審階段，教務處已收到優先關顧提醒。');

    db.exec('COMMIT;');

    const stats = {
      students: db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'student'").get().c,
      teachers: db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'teacher'").get().c,
      activities: db.prepare('SELECT COUNT(*) AS c FROM activities').get().c,
      registrations: db.prepare('SELECT COUNT(*) AS c FROM registrations').get().c,
      attendance: db.prepare('SELECT COUNT(*) AS c FROM attendance_records').get().c,
      ms: Date.now() - t0,
    };
    return stats;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

if (require.main === module) {
  const stats = seed700SchoolSimulation();
  console.log('全校 700 名學生實況模擬資料生成完成！');
  console.log(`- 學生人數：${stats.students} 人（一年級至六年級共 24 班）`);
  console.log(`- 授課老師：${stats.teachers} 位`);
  console.log(`- 活動課程：${stats.activities} 門（含 8 門星期六熱門班）`);
  console.log(`- 報名紀錄：${stats.registrations} 筆`);
  console.log(`- 考勤紀錄：${stats.attendance} 筆`);
  console.log(`- 耗時：${stats.ms} ms`);
}

module.exports = { seed700SchoolSimulation };

const WEEKDAY_LABELS = {
  1: '星期一',
  2: '星期二',
  3: '星期三',
  4: '星期四',
  5: '星期五',
  6: '星期六',
  7: '星期日',
};

const WEEKDAY_CHAR_MAP = {
  '一': 1, '1': 1,
  '二': 2, '2': 2,
  '三': 3, '3': 3,
  '四': 4, '4': 4,
  '五': 5, '5': 5,
  '六': 6, '6': 6,
  '日': 7, '天': 7, '7': 7,
};

function parseTimeToMinutes(timeStr) {
  if (!timeStr) return null;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function normalizeSchedule(activity) {
  let day = activity.day_of_week ? Number(activity.day_of_week) : null;
  let start = activity.start_time ? String(activity.start_time).trim() : '';
  let end = activity.end_time ? String(activity.end_time).trim() : '';

  // Fallback: parse from schedule_text like "逢星期三 16:00 - 17:30" or "每週三 16:00-17:30"
  const text = String(activity.schedule_text || '');
  if (!day && text) {
    const dm = text.match(/(?:星期|週|周)([一二三四五六日天1-7])/);
    if (dm) day = WEEKDAY_CHAR_MAP[dm[1]] || null;
  }
  if ((!start || !end) && text) {
    const tm = text.match(/(\d{1,2}:\d{2})\s*[-~至到]\s*(\d{1,2}:\d{2})/);
    if (tm) {
      start = start || tm[1].padStart(5, '0');
      end = end || tm[2].padStart(5, '0');
    }
  }

  return {
    day_of_week: day,
    start_time: start,
    end_time: end,
    start_min: parseTimeToMinutes(start),
    end_min: parseTimeToMinutes(end),
    start_date: activity.start_date || '',
    end_date: activity.end_date || '',
  };
}

function formatScheduleText(dayOfWeek, startTime, endTime, fallbackText = '') {
  const day = Number(dayOfWeek);
  if (day && WEEKDAY_LABELS[day] && startTime && endTime) {
    return `逢${WEEKDAY_LABELS[day]} ${startTime} - ${endTime}`;
  }
  return fallbackText;
}

function activitiesClash(actA, actB) {
  if (!actA || !actB || actA.id === actB.id) return false;
  const a = normalizeSchedule(actA);
  const b = normalizeSchedule(actB);

  if (!a.day_of_week || !b.day_of_week || a.day_of_week !== b.day_of_week) {
    return false;
  }
  if (a.start_min === null || a.end_min === null || b.start_min === null || b.end_min === null) {
    return false;
  }

  // Time interval overlap: startA < endB && startB < endA
  const timeOverlaps = a.start_min < b.end_min && b.start_min < a.end_min;
  if (!timeOverlaps) return false;

  // If both have start_date & end_date, also verify date ranges overlap
  if (a.start_date && a.end_date && b.start_date && b.end_date) {
    if (a.end_date < b.start_date || b.end_date < a.start_date) {
      return false;
    }
  }

  return true;
}

function findStudentClashesForActivity(db, studentId, targetActivity, statuses = ['approved', 'pending', 'waitlisted']) {
  if (!studentId || !targetActivity) return [];
  const placeholders = statuses.map(() => '?').join(',');
  const existing = db.prepare(`
    SELECT r.id AS registration_id, r.status AS registration_status,
           a.id, a.title, a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.start_date, a.end_date
    FROM registrations r
    JOIN activities a ON a.id = r.activity_id
    WHERE r.student_id = ? AND r.status IN (${placeholders}) AND a.id != ?
  `).all(studentId, ...statuses, targetActivity.id);

  return existing
    .filter((other) => activitiesClash(targetActivity, other))
    .map((other) => ({
      registration_id: other.registration_id,
      activity_id: other.id,
      activity_title: other.title,
      registration_status: other.registration_status,
      schedule_text: other.schedule_text,
    }));
}

function detectAllStudentClashes(db, scopeTeacherId = null) {
  const activeRegs = db.prepare(`
    SELECT r.id AS registration_id, r.student_id, r.student_name, r.grade_class,
           r.status AS registration_status,
           a.id AS activity_id, a.title AS activity_title, a.teacher_id,
           a.schedule_text, a.day_of_week, a.start_time, a.end_time, a.start_date, a.end_date
    FROM registrations r
    JOIN activities a ON a.id = r.activity_id
    WHERE r.status IN ('approved', 'pending', 'waitlisted')
    ORDER BY r.student_id ASC, a.id ASC
  `).all();

  const byStudent = new Map();
  for (const row of activeRegs) {
    if (!byStudent.has(row.student_id)) byStudent.set(row.student_id, []);
    byStudent.get(row.student_id).push(row);
  }

  const clashPairs = [];
  const clashesByRegId = new Map();

  for (const [, regs] of byStudent.entries()) {
    if (regs.length < 2) continue;
    for (let i = 0; i < regs.length; i++) {
      for (let j = i + 1; j < regs.length; j++) {
        const r1 = regs[i];
        const r2 = regs[j];
        const a1 = { ...r1, id: r1.activity_id };
        const a2 = { ...r2, id: r2.activity_id };
        if (!activitiesClash(a1, a2)) continue;

        if (!clashesByRegId.has(r1.registration_id)) clashesByRegId.set(r1.registration_id, []);
        if (!clashesByRegId.has(r2.registration_id)) clashesByRegId.set(r2.registration_id, []);
        clashesByRegId.get(r1.registration_id).push({
          registration_id: r2.registration_id,
          activity_id: r2.activity_id,
          activity_title: r2.activity_title,
          registration_status: r2.registration_status,
          schedule_text: r2.schedule_text,
        });
        clashesByRegId.get(r2.registration_id).push({
          registration_id: r1.registration_id,
          activity_id: r1.activity_id,
          activity_title: r1.activity_title,
          registration_status: r1.registration_status,
          schedule_text: r1.schedule_text,
        });

        if (scopeTeacherId && r1.teacher_id !== scopeTeacherId && r2.teacher_id !== scopeTeacherId) {
          continue;
        }

        const norm = normalizeSchedule(a1);
        clashPairs.push({
          student_id: r1.student_id,
          student_name: r1.student_name,
          grade_class: r1.grade_class,
          weekday_label: WEEKDAY_LABELS[norm.day_of_week] || '',
          severity: (r1.registration_status === 'approved' && r2.registration_status === 'approved')
            ? 'high'
            : 'warning',
          class_a: {
            registration_id: r1.registration_id,
            activity_id: r1.activity_id,
            title: r1.activity_title,
            schedule_text: r1.schedule_text,
            status: r1.registration_status,
          },
          class_b: {
            registration_id: r2.registration_id,
            activity_id: r2.activity_id,
            title: r2.activity_title,
            schedule_text: r2.schedule_text,
            status: r2.registration_status,
          },
        });
      }
    }
  }

  return { clashPairs, clashesByRegId };
}

module.exports = {
  WEEKDAY_LABELS,
  normalizeSchedule,
  formatScheduleText,
  activitiesClash,
  findStudentClashesForActivity,
  detectAllStudentClashes,
};

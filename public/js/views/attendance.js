import { apiRequest, showToast, openModal, escapeHtml, ATT_STATUS_LABELS } from '../api.js';

export async function renderAttendanceView(container, ctx) {
  const { user } = ctx;
  if (user.role === 'student') {
    return renderStudentAttendance(container, ctx);
  }
  return renderStaffAttendance(container, ctx);
}

async function renderStudentAttendance(container, ctx) {
  const { myRecords, stats } = await apiRequest('/api/attendance/summary');

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>我的考勤與請假</h2>
        <div class="page-subtitle">查看已錄取活動課程的上課紀錄與出席率，支援課前線上提交請假申請</div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">累計出席率</div>
        <div class="kpi-value" style="color:var(--primary);">${stats.rate}%</div>
        <div class="kpi-sub">已點名 ${stats.totalMarked} 次，實際出席／遲到 ${stats.attended} 次</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">已排課次總數</div>
        <div class="kpi-value">${myRecords.length}</div>
        <div class="kpi-sub">包含已上與待上課次</div>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        ${myRecords.length ? `
          <table>
            <thead>
              <tr>
                <th>活動課程</th>
                <th>課次與日期</th>
                <th>課程主題</th>
                <th>考勤狀態</th>
                <th>備註／請假原因</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${myRecords.map((r) => `
                <tr>
                  <td><strong>${escapeHtml(r.activity_title)}</strong></td>
                  <td>第 ${r.session_no} 課 · ${escapeHtml(r.session_date)}</td>
                  <td>${escapeHtml(r.topic)}</td>
                  <td>
                    ${r.attendance_status
                      ? `<span class="pill pill-${r.attendance_status}">${ATT_STATUS_LABELS[r.attendance_status]}</span>`
                      : `<span class="pill pill-default">待點名</span>`}
                  </td>
                  <td style="font-size:12.5px; color:var(--text-muted);">${escapeHtml(r.leave_reason || '-')}</td>
                  <td>
                    <button class="btn btn-secondary btn-sm" data-leave-session="${r.session_id}" data-title="${escapeHtml(r.activity_title)} 第${r.session_no}課">
                      ${r.attendance_status === 'leave' ? '修改請假' : '申請請假'}
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : `<div class="empty-state">您目前還沒有已錄取課程的排課紀錄</div>`}
      </div>
    </div>
  `;

  container.querySelectorAll('[data-leave-session]').forEach((btn) => {
    btn.onclick = () => {
      const sessionId = Number(btn.dataset.leaveSession);
      const html = `
        <p style="font-size:13.5px; margin-bottom:12px;">請假課次：<strong>${escapeHtml(btn.dataset.title)}</strong></p>
        <form id="leave-form">
          <div class="form-group">
            <label>請假原因 *</label>
            <textarea class="textarea" name="leave_reason" placeholder="例如：生病就醫、家庭事務等" required></textarea>
          </div>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">提交請假申請</button>
          </div>
        </form>
      `;
      openModal('線上請假申請', html, (close) => {
        document.getElementById('leave-form').onsubmit = async (e) => {
          e.preventDefault();
          try {
            await apiRequest('/api/attendance/leave-request', {
              method: 'POST',
              body: { session_id: sessionId, leave_reason: new FormData(e.target).get('leave_reason') },
            });
            showToast('請假申請已提交並通知任課老師', 'success');
            close();
            renderStudentAttendance(container, ctx);
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    };
  });
}

async function renderStaffAttendance(container, ctx) {
  const { user } = ctx;
  const { activities } = await apiRequest(`/api/activities${user.role === 'teacher' ? '?mine=1' : ''}`);

  if (!activities.length) {
    container.innerHTML = `
      <div class="page-header"><h2>簽到與考勤管理</h2></div>
      <div class="card empty-state">暫無可管理的活動課程，請先於「活動課程」發布課程。</div>
    `;
    return;
  }

  let selectedActivityId = activities[0].id;
  let selectedSessionId = null;
  let currentRoster = [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>簽到與考勤管理</h2>
        <div class="page-subtitle">按課次一鍵點名簽到、紀錄遲到／請假／缺席，支援刪除假期課次及一鍵列印 A4 紙本點名紙</div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn btn-secondary" id="btn-print-sheet">🖨️ 列印 A4 點名紙</button>
        <button class="btn btn-primary" id="btn-add-session">+ 新增課次</button>
      </div>
    </div>

    <div class="toolbar">
      <select class="select" id="att-act-select" style="max-width: 280px;">
        ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}（已錄 ${a.approved_count} 人）</option>`).join('')}
      </select>
      <select class="select" id="att-session-select" style="max-width: 280px;"></select>
      <button class="btn btn-danger btn-sm" id="btn-delete-session" title="刪除目前選取的課次（例如公眾假期）">刪除本課次</button>
      <button class="btn btn-secondary btn-sm" id="btn-all-present">一鍵全員出席</button>
      <button class="btn btn-success btn-sm" id="btn-save-att">儲存本課考勤</button>
    </div>

    <div class="two-col">
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
          <h3 style="font-size:16px;">課堂點名表</h3>
          <span id="att-session-meta" style="font-size:12px; color:var(--text-muted);"></span>
        </div>
        <div class="table-wrap" id="att-roster-wrap"></div>
      </div>

      <div class="card">
        <h3 style="font-size:16px; margin-bottom:12px;">本課程學生出席統計</h3>
        <div class="table-wrap" id="att-summary-wrap"></div>
      </div>
    </div>
  `;

  async function loadSessions() {
    const { sessions } = await apiRequest(`/api/activities/${selectedActivityId}/sessions`);
    const sel = document.getElementById('att-session-select');
    if (!sessions.length) {
      sel.innerHTML = `<option value="">暫無課次，請點擊右上角新增</option>`;
      selectedSessionId = null;
      document.getElementById('att-roster-wrap').innerHTML = `<div class="empty-state">請先為此課程新增課次</div>`;
      loadSummary();
      return;
    }
    sel.innerHTML = sessions.map((s) =>
      `<option value="${s.id}">第${s.session_no}課 · ${escapeHtml(s.session_date)} · ${escapeHtml(s.topic)}</option>`
    ).join('');
    selectedSessionId = sessions[sessions.length - 1].id;
    sel.value = String(selectedSessionId);
    await loadRoster();
    await loadSummary();
  }

  async function loadRoster() {
    if (!selectedSessionId) return;
    const { session, roster } = await apiRequest(`/api/attendance/session/${selectedSessionId}`);
    currentRoster = roster.map((r) => ({
      ...r,
      attendance_status: r.attendance_status || 'present',
      leave_reason: r.leave_reason || '',
    }));
    document.getElementById('att-session-meta').textContent = `${session.session_date} · 共 ${roster.length} 名已錄取學生`;
    renderRosterTable();
  }

  function renderRosterTable() {
    const wrap = document.getElementById('att-roster-wrap');
    if (!currentRoster.length) {
      wrap.innerHTML = `<div class="empty-state">此課程目前還沒有已錄取的學生</div>`;
      return;
    }

    const statuses = ['present', 'late', 'leave', 'absent'];
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>學生</th>
            <th>考勤狀態</th>
            <th>請假／備註</th>
          </tr>
        </thead>
        <tbody>
          ${currentRoster.map((r, idx) => `
            <tr>
              <td>
                <strong>${escapeHtml(r.student_name)}</strong>
                <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.grade_class)}</div>
              </td>
              <td>
                <div class="att-toggle-group">
                  ${statuses.map((st) => `
                    <button type="button" class="att-pill-btn ${r.attendance_status === st ? `active-${st}` : ''}"
                      data-idx="${idx}" data-st="${st}">
                      ${ATT_STATUS_LABELS[st]}
                    </button>
                  `).join('')}
                </div>
              </td>
              <td>
                <input class="input" style="padding:5px 8px; font-size:12.5px;"
                  data-reason-idx="${idx}" value="${escapeHtml(r.leave_reason)}" placeholder="備註或請假事由" />
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-st]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.idx);
        currentRoster[idx].attendance_status = btn.dataset.st;
        renderRosterTable();
      };
    });

    wrap.querySelectorAll('[data-reason-idx]').forEach((inp) => {
      inp.oninput = () => {
        currentRoster[Number(inp.dataset.reasonIdx)].leave_reason = inp.value;
      };
    });
  }

  async function loadSummary() {
    const { summary } = await apiRequest(`/api/attendance/summary?activity_id=${selectedActivityId}`);
    const wrap = document.getElementById('att-summary-wrap');
    if (!summary.length) {
      wrap.innerHTML = `<div class="empty-state">暫無統計數據</div>`;
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>學生</th>
            <th>出席／遲到／請假／缺席</th>
            <th>出席率</th>
          </tr>
        </thead>
        <tbody>
          ${summary.map((s) => `
            <tr>
              <td>
                <strong>${escapeHtml(s.student_name)}</strong>
                <div style="font-size:11.5px; color:var(--text-muted);">${escapeHtml(s.grade_class)}</div>
              </td>
              <td style="font-size:12.5px;">
                ${s.present_cnt || 0} / ${s.late_cnt || 0} / ${s.leave_cnt || 0} / ${s.absent_cnt || 0}
              </td>
              <td>
                <span class="pill ${s.attendance_rate === null ? 'pill-default' : s.attendance_rate >= 80 ? 'pill-approved' : 'pill-absent'}">
                  ${s.attendance_rate === null ? '未點名' : `${s.attendance_rate}%`}
                </span>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  document.getElementById('att-act-select').onchange = (e) => {
    selectedActivityId = Number(e.target.value);
    loadSessions();
  };

  document.getElementById('att-session-select').onchange = (e) => {
    selectedSessionId = Number(e.target.value);
    loadRoster();
  };

  document.getElementById('btn-delete-session').onclick = async () => {
    if (!selectedSessionId) {
      showToast('目前沒有可刪除的課次', 'error');
      return;
    }
    if (!confirm('確定要刪除目前選取的課次嗎？（例如公眾假期／學校假期，該課次點名紀錄會一併移除）')) return;
    try {
      await apiRequest(`/api/activities/${selectedActivityId}/sessions/${selectedSessionId}`, { method: 'DELETE' });
      showToast('課次已刪除', 'success');
      await loadSessions();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-print-sheet').onclick = async () => {
    try {
      const { activity, sessions, roster, records } = await apiRequest(`/api/attendance/sheet/${selectedActivityId}`);
      const markMap = new Map();
      const sym = { present: '✓', late: '遲', leave: '假', absent: '缺' };
      for (const r of records) {
        markMap.set(`${r.session_id}:${r.student_id}`, sym[r.status] || '');
      }
      const cols = sessions.length ? sessions : Array.from({ length: 8 }, (_, i) => ({ id: -(i + 1), session_no: i + 1, session_date: '' }));
      const win = window.open('', '_blank');
      if (!win) {
        showToast('瀏覽器阻擋了彈出視窗，請允許彈出視窗以列印點名紙', 'error');
        return;
      }
      win.document.write(`<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <title>課堂點名紙 - ${escapeHtml(activity.title)}</title>
  <style>
    body { font-family: "Microsoft JhengHei", "PingFang HK", sans-serif; color: #111; margin: 18px; font-size: 12px; }
    h1 { font-size: 18px; margin: 0 0 6px; text-align: center; }
    .meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; border: 1px solid #333; padding: 8px 12px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #333; padding: 5px 6px; text-align: center; }
    th { background: #f1f5f9; font-weight: 700; }
    td.left { text-align: left; }
    .legend { margin-top: 10px; font-size: 11px; color: #444; display: flex; justify-content: space-between; }
    @media print {
      @page { size: A4 landscape; margin: 10mm; }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:10px; text-align:right;">
    <button onclick="window.print()" style="padding:6px 14px; font-size:13px; cursor:pointer;">🖨️ 立即列印 / 儲存 PDF</button>
  </div>
  <h1>學校活動課程點名紙：${escapeHtml(activity.title)}</h1>
  <div class="meta">
    <div><strong>類別：</strong>${escapeHtml(activity.category)}</div>
    <div><strong>負責老師：</strong>${escapeHtml(activity.teacher_name)}</div>
    <div><strong>上課時間：</strong>${escapeHtml(activity.schedule_text || '-')}</div>
    <div><strong>上課地點：</strong>${escapeHtml(activity.location || '-')}</div>
    <div><strong>已錄取人數：</strong>${roster.length} 人</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:32px;">序</th>
        <th style="width:76px;">班別</th>
        <th style="width:86px;">學生姓名</th>
        <th style="width:120px;">家長緊急聯絡</th>
        ${cols.map((s) => `<th>第${s.session_no}課<br/><span style="font-weight:400; font-size:10px;">${escapeHtml((s.session_date || '').slice(5))}</span></th>`).join('')}
      </tr>
    </thead>
    <tbody>
      ${roster.length ? roster.map((st, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td>${escapeHtml(st.grade_class || '-')}</td>
          <td class="left"><strong>${escapeHtml(st.student_name)}</strong></td>
          <td class="left" style="font-size:11px;">${escapeHtml(st.parent_contact || '-')}</td>
          ${cols.map((s) => `<td>${escapeHtml(markMap.get(`${s.id}:${st.student_id}`) || '')}</td>`).join('')}
        </tr>
      `).join('') : `<tr><td colspan="${4 + cols.length}" style="padding:18px;">此課程暫無已錄取學生</td></tr>`}
    </tbody>
  </table>
  <div class="legend">
    <div>符號說明：✓ 出席 ／ 遲 遲到 ／ 假 請假 ／ 缺 缺席</div>
    <div>列印日期：${new Date().toLocaleDateString('zh-HK')}</div>
  </div>
</body>
</html>`);
      win.document.close();
      win.focus();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-all-present').onclick = () => {
    currentRoster.forEach((r) => {
      if (r.attendance_status !== 'leave') r.attendance_status = 'present';
    });
    renderRosterTable();
    showToast('已標記非請假學生為全員出席，請點擊儲存', 'info');
  };

  document.getElementById('btn-save-att').onclick = async () => {
    if (!selectedSessionId) return showToast('請先選擇課次', 'error');
    try {
      await apiRequest(`/api/attendance/session/${selectedSessionId}`, {
        method: 'POST',
        body: {
          records: currentRoster.map((r) => ({
            student_id: r.student_id,
            status: r.attendance_status,
            leave_reason: r.leave_reason,
          })),
        },
      });
      showToast('本課考勤已儲存！缺席學生將收到站內提醒', 'success');
      loadSummary();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-add-session').onclick = () => {
    const html = `
      <form id="session-form">
        <div class="form-group">
          <label>上課日期 *</label>
          <input class="input" type="date" name="session_date" value="${new Date().toISOString().slice(0, 10)}" required />
        </div>
        <div class="form-group">
          <label>課程主題 *</label>
          <input class="input" name="topic" placeholder="例如：第3課：循跡感應器編程實踐" required />
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">建立課次</button>
        </div>
      </form>
    `;
    openModal('新增課次', html, (close) => {
      document.getElementById('session-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await apiRequest(`/api/activities/${selectedActivityId}/sessions`, {
            method: 'POST',
            body: { session_date: fd.get('session_date'), topic: fd.get('topic') },
          });
          showToast('新課次建立成功', 'success');
          close();
          loadSessions();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  };

  await loadSessions();
}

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
        <div class="page-subtitle">按課次一鍵點名簽到、紀錄遲到／請假／缺席，即時統計每位學生出席率</div>
      </div>
      <button class="btn btn-primary" id="btn-add-session">+ 新增課次</button>
    </div>

    <div class="toolbar">
      <select class="select" id="att-act-select" style="max-width: 280px;">
        ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}（已錄 ${a.approved_count} 人）</option>`).join('')}
      </select>
      <select class="select" id="att-session-select" style="max-width: 300px;"></select>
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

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
        <h2>我的考勤与请假</h2>
        <div class="page-subtitle">查看已录取活动课程的上课记录与出勤率，支持课前在线提交请假申请</div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">累计出勤率</div>
        <div class="kpi-value" style="color:var(--primary);">${stats.rate}%</div>
        <div class="kpi-sub">已点名 ${stats.totalMarked} 次，实际出勤/迟到 ${stats.attended} 次</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">已排课次总数</div>
        <div class="kpi-value">${myRecords.length}</div>
        <div class="kpi-sub">包含已上与待上课次</div>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        ${myRecords.length ? `
          <table>
            <thead>
              <tr>
                <th>活动课程</th>
                <th>课次与日期</th>
                <th>课程主题</th>
                <th>考勤状态</th>
                <th>备注 / 请假原因</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${myRecords.map((r) => `
                <tr>
                  <td><strong>${escapeHtml(r.activity_title)}</strong></td>
                  <td>第 ${r.session_no} 课 · ${escapeHtml(r.session_date)}</td>
                  <td>${escapeHtml(r.topic)}</td>
                  <td>
                    ${r.attendance_status
                      ? `<span class="pill pill-${r.attendance_status}">${ATT_STATUS_LABELS[r.attendance_status]}</span>`
                      : `<span class="pill pill-default">待点名</span>`}
                  </td>
                  <td style="font-size:12.5px; color:var(--text-muted);">${escapeHtml(r.leave_reason || '-')}</td>
                  <td>
                    <button class="btn btn-secondary btn-sm" data-leave-session="${r.session_id}" data-title="${escapeHtml(r.activity_title)} 第${r.session_no}课">
                      ${r.attendance_status === 'leave' ? '修改请假' : '申请请假'}
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : `<div class="empty-state">您目前还没有已录取课程的排课记录</div>`}
      </div>
    </div>
  `;

  container.querySelectorAll('[data-leave-session]').forEach((btn) => {
    btn.onclick = () => {
      const sessionId = Number(btn.dataset.leaveSession);
      const html = `
        <p style="font-size:13.5px; margin-bottom:12px;">请假课次：<strong>${escapeHtml(btn.dataset.title)}</strong></p>
        <form id="leave-form">
          <div class="form-group">
            <label>请假原因 *</label>
            <textarea class="textarea" name="leave_reason" placeholder="例如：生病就医、家庭事务等" required></textarea>
          </div>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">提交请假申请</button>
          </div>
        </form>
      `;
      openModal('在线请假申请', html, (close) => {
        document.getElementById('leave-form').onsubmit = async (e) => {
          e.preventDefault();
          try {
            await apiRequest('/api/attendance/leave-request', {
              method: 'POST',
              body: { session_id: sessionId, leave_reason: new FormData(e.target).get('leave_reason') },
            });
            showToast('请假申请已提交并通知任课老师', 'success');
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
      <div class="page-header"><h2>签到与考勤管理</h2></div>
      <div class="card empty-state">暂无可管理的活动课程，请先在「活动课程」中发布课程。</div>
    `;
    return;
  }

  let selectedActivityId = activities[0].id;
  let selectedSessionId = null;
  let currentRoster = [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>签到与考勤管理</h2>
        <div class="page-subtitle">按课次一键点名签到、记录迟到/请假/缺勤，实时统计每位学生出勤率</div>
      </div>
      <button class="btn btn-primary" id="btn-add-session">+ 新增课次</button>
    </div>

    <div class="toolbar">
      <select class="select" id="att-act-select" style="max-width: 280px;">
        ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}（已录 ${a.approved_count} 人）</option>`).join('')}
      </select>
      <select class="select" id="att-session-select" style="max-width: 300px;"></select>
      <button class="btn btn-secondary btn-sm" id="btn-all-present">一键全员出勤</button>
      <button class="btn btn-success btn-sm" id="btn-save-att">保存本课考勤</button>
    </div>

    <div class="two-col">
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
          <h3 style="font-size:16px;">课堂点名表</h3>
          <span id="att-session-meta" style="font-size:12px; color:var(--text-muted);"></span>
        </div>
        <div class="table-wrap" id="att-roster-wrap"></div>
      </div>

      <div class="card">
        <h3 style="font-size:16px; margin-bottom:12px;">本课程学生出勤统计</h3>
        <div class="table-wrap" id="att-summary-wrap"></div>
      </div>
    </div>
  `;

  async function loadSessions() {
    const { sessions } = await apiRequest(`/api/activities/${selectedActivityId}/sessions`);
    const sel = document.getElementById('att-session-select');
    if (!sessions.length) {
      sel.innerHTML = `<option value="">暂无课次，请点击右上角新增</option>`;
      selectedSessionId = null;
      document.getElementById('att-roster-wrap').innerHTML = `<div class="empty-state">请先为该课程新增课次</div>`;
      loadSummary();
      return;
    }
    sel.innerHTML = sessions.map((s) =>
      `<option value="${s.id}">第${s.session_no}课 · ${escapeHtml(s.session_date)} · ${escapeHtml(s.topic)}</option>`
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
    document.getElementById('att-session-meta').textContent = `${session.session_date} · 共 ${roster.length} 名已录取学生`;
    renderRosterTable();
  }

  function renderRosterTable() {
    const wrap = document.getElementById('att-roster-wrap');
    if (!currentRoster.length) {
      wrap.innerHTML = `<div class="empty-state">该课程目前还没有已录取的学生</div>`;
      return;
    }

    const statuses = ['present', 'late', 'leave', 'absent'];
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>学生</th>
            <th>考勤状态</th>
            <th>请假/备注</th>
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
                  data-reason-idx="${idx}" value="${escapeHtml(r.leave_reason)}" placeholder="备注或请假事由" />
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
      wrap.innerHTML = `<div class="empty-state">暂无统计数据</div>`;
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>学生</th>
            <th>出勤/迟到/请假/缺勤</th>
            <th>出勤率</th>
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
                  ${s.attendance_rate === null ? '未点名' : `${s.attendance_rate}%`}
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
    showToast('已标记非请假学生为全员出勤，请点击保存', 'info');
  };

  document.getElementById('btn-save-att').onclick = async () => {
    if (!selectedSessionId) return showToast('请先选择课次', 'error');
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
      showToast('本课考勤已保存！缺勤学生将收到站内提醒', 'success');
      loadSummary();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-add-session').onclick = () => {
    const html = `
      <form id="session-form">
        <div class="form-group">
          <label>上课日期 *</label>
          <input class="input" type="date" name="session_date" value="${new Date().toISOString().slice(0, 10)}" required />
        </div>
        <div class="form-group">
          <label>课程主题 *</label>
          <input class="input" name="topic" placeholder="例如：第3课：循迹传感器编程实践" required />
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">创建课次</button>
        </div>
      </form>
    `;
    openModal('新增课次', html, (close) => {
      document.getElementById('session-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await apiRequest(`/api/activities/${selectedActivityId}/sessions`, {
            method: 'POST',
            body: { session_date: fd.get('session_date'), topic: fd.get('topic') },
          });
          showToast('新课次创建成功', 'success');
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

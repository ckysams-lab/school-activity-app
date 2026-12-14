import { apiRequest, showToast, openModal, escapeHtml, REG_STATUS_LABELS } from '../api.js';

export async function renderRegistrationsView(container, ctx) {
  const { user } = ctx;
  const isStaff = user.role === 'admin' || user.role === 'teacher';

  const { activities } = await apiRequest(`/api/activities${user.role === 'teacher' ? '?mine=1' : ''}`);

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>${isStaff ? '报名审核与候补管理' : '我的活动报名'}</h2>
        <div class="page-subtitle">
          ${isStaff
            ? '审核学生报名申请、管理候补队列；当已录取学生取消或退班时，系统自动按顺序递补候补学生'
            : '查看报名审核进度、候补排位及老师反馈，可随时取消报名'}
        </div>
      </div>
    </div>

    <div class="toolbar">
      ${isStaff ? `
        <select class="select" id="reg-filter-act" style="max-width: 250px;">
          <option value="">全部活动课程</option>
          ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}</option>`).join('')}
        </select>
      ` : ''}
      <select class="select" id="reg-filter-status" style="max-width: 160px;">
        <option value="all">全部状态</option>
        <option value="pending">待审核</option>
        <option value="waitlisted">候补中</option>
        <option value="approved">已录取</option>
        <option value="rejected">未通过</option>
        <option value="cancelled">已取消</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="reg-table-wrap"></div>
    </div>
  `;

  async function loadTable() {
    const actId = document.getElementById('reg-filter-act')?.value || '';
    const status = document.getElementById('reg-filter-status').value;
    const params = new URLSearchParams();
    if (actId) params.set('activity_id', actId);
    if (status !== 'all') params.set('status', status);

    const { registrations } = await apiRequest(`/api/registrations?${params.toString()}`);
    const wrap = document.getElementById('reg-table-wrap');

    if (!registrations.length) {
      wrap.innerHTML = `<div class="empty-state">暂无报名记录</div>`;
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>活动课程</th>
            ${isStaff ? '<th>学生信息</th><th>家长联系</th>' : '<th>授课老师与时间</th>'}
            <th>报名状态</th>
            <th>报名备注 / 审核说明</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${registrations.map((r) => {
            const rankText = r.status === 'waitlisted' && r.waitlist_rank ? ` (第 ${r.waitlist_rank} 位)` : '';
            let ops = '';

            if (isStaff) {
              if (r.status === 'pending' || r.status === 'waitlisted') {
                ops += `<button class="btn btn-success btn-sm" data-review-id="${r.id}" data-action="approve">通过</button> `;
                ops += `<button class="btn btn-danger btn-sm" data-review-id="${r.id}" data-action="reject">驳回</button> `;
              }
              if (r.status === 'approved') {
                ops += `<button class="btn btn-secondary btn-sm" data-cancel-id="${r.id}">移出名单</button>`;
              }
            } else {
              if (['pending', 'approved', 'waitlisted'].includes(r.status)) {
                ops = `<button class="btn btn-danger btn-sm" data-cancel-id="${r.id}">取消报名</button>`;
              }
            }

            return `
              <tr>
                <td>
                  <strong>${escapeHtml(r.activity_title)}</strong>
                  <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.activity_category)} · ${escapeHtml(r.location)}</div>
                </td>
                ${isStaff ? `
                  <td>
                    <strong>${escapeHtml(r.student_name)}</strong>
                    <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.grade_class)}</div>
                  </td>
                  <td>${escapeHtml(r.parent_contact || '-')}</td>
                ` : `
                  <td>
                    <div>${escapeHtml(r.teacher_name)}</div>
                    <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.schedule_text)}</div>
                  </td>
                `}
                <td>
                  <span class="pill pill-${r.status}">${REG_STATUS_LABELS[r.status]}${rankText}</span>
                </td>
                <td style="max-width:260px;">
                  ${r.note ? `<div style="font-size:12.5px;">备注：${escapeHtml(r.note)}</div>` : ''}
                  ${r.review_comment ? `<div style="font-size:12px; color:var(--text-muted); margin-top:2px;">说明：${escapeHtml(r.review_comment)}</div>` : ''}
                </td>
                <td style="white-space:nowrap;">${ops || '<span style="color:var(--text-muted); font-size:12px;">-</span>'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-review-id]').forEach((btn) => {
      btn.onclick = () => {
        const reg = registrations.find((x) => x.id === Number(btn.dataset.reviewId));
        openReviewModal(reg, btn.dataset.action);
      };
    });

    wrap.querySelectorAll('[data-cancel-id]').forEach((btn) => {
      btn.onclick = async () => {
        const msg = isStaff
          ? '确认将该学生移出录取名单吗？若队列中有候补学生，系统将自动按顺序递补！'
          : '确定取消该课程报名吗？';
        if (!confirm(msg)) return;
        try {
          const res = await apiRequest(`/api/registrations/${btn.dataset.cancelId}/cancel`, { method: 'POST' });
          if (res.promoted) {
            showToast(`已取消，且候补学生「${res.promoted.studentName}」已自动递补！`, 'success');
          } else {
            showToast('报名已取消', 'success');
          }
          await ctx.refreshHeader();
          loadTable();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function openReviewModal(reg, action) {
    const label = action === 'approve' ? '通过录取' : '驳回申请';
    const html = `
      <p style="font-size:13.5px; margin-bottom:14px;">
        学生：<strong>${escapeHtml(reg.student_name)}</strong>（${escapeHtml(reg.grade_class)}）<br/>
        课程：<strong>${escapeHtml(reg.activity_title)}</strong>
      </p>
      <form id="review-form">
        <div class="form-group">
          <label>审核说明（将同步发送通知给学生/家长）</label>
          <textarea class="textarea" name="review_comment" placeholder="${action === 'approve' ? '例如：欢迎加入，请提前准备器材' : '请简要说明未通过原因'}"></textarea>
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn ${action === 'approve' ? 'btn-success' : 'btn-danger'}">确认${label}</button>
        </div>
      </form>
    `;
    openModal(`报名审核 · ${label}`, html, (close) => {
      document.getElementById('review-form').onsubmit = async (e) => {
        e.preventDefault();
        const review_comment = new FormData(e.target).get('review_comment');
        try {
          await apiRequest(`/api/registrations/${reg.id}/review`, {
            method: 'POST',
            body: { action, review_comment },
          });
          showToast(`已完成审核：${label}`, 'success');
          close();
          await ctx.refreshHeader();
          loadTable();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  if (document.getElementById('reg-filter-act')) {
    document.getElementById('reg-filter-act').onchange = loadTable;
  }
  document.getElementById('reg-filter-status').onchange = loadTable;

  await loadTable();
}

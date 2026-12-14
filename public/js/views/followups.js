import { apiRequest, showToast, openModal, escapeHtml, FOLLOWUP_TYPE_LABELS } from '../api.js';

export async function renderFollowupsView(container, ctx) {
  const { user } = ctx;
  const isStaff = user.role === 'admin' || user.role === 'teacher';

  const [{ followups }, { notifications }] = await Promise.all([
    apiRequest('/api/followups'),
    apiRequest('/api/notifications'),
  ]);

  let myActivities = [];
  if (isStaff) {
    const res = await apiRequest(`/api/activities${user.role === 'teacher' ? '?mine=1' : ''}`);
    myActivities = res.activities;
  }

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>后续跟进与消息通知</h2>
        <div class="page-subtitle">
          ${isStaff
            ? '记录课堂表现、课后任务、家长沟通与开课提醒，可一键同步推送站内通知'
            : '查看老师发布的班级跟进任务、个人反馈与系统审核/候补通知'}
        </div>
      </div>
      ${isStaff ? `<button class="btn btn-primary" id="btn-new-followup">+ 新建跟进记录</button>` : ''}
    </div>

    <div class="two-col">
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
          <h3 style="font-size:16px;">后续跟进工作记录（${followups.length}）</h3>
        </div>
        <div id="followup-list">
          ${followups.length ? followups.map((f) => `
            <div class="followup-item">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                  <span class="pill pill-${f.followup_type}">${FOLLOWUP_TYPE_LABELS[f.followup_type] || f.followup_type}</span>
                  <span class="pill ${f.status === 'done' ? 'pill-done' : 'pill-pending'}">${f.status === 'done' ? '已完成' : '待跟进'}</span>
                  <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(f.activity_title)}</span>
                </div>
                ${isStaff ? `
                  <button class="btn btn-secondary btn-sm" data-toggle-followup="${f.id}">
                    ${f.status === 'done' ? '重新打开' : '标记完成'}
                  </button>
                ` : ''}
              </div>
              <div style="font-weight:700; font-size:15px; margin-top:8px;">${escapeHtml(f.title)}</div>
              <div style="font-size:13.5px; color:#334155; margin-top:4px;">${escapeHtml(f.content)}</div>
              <div style="font-size:12px; color:var(--text-muted); margin-top:8px; display:flex; gap:14px; flex-wrap:wrap;">
                <span>对象：${f.student_name ? `${escapeHtml(f.student_name)}（${escapeHtml(f.student_grade_class)}）` : '全班同学'}</span>
                <span>发布人：${escapeHtml(f.author_name)}</span>
                ${f.due_date ? `<span>截止/目标日：${escapeHtml(f.due_date)}</span>` : ''}
              </div>
            </div>
          `).join('') : `<div class="empty-state">暂无后续跟进记录</div>`}
        </div>
      </div>

      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
          <h3 style="font-size:16px;">站内通知箱（${notifications.length}）</h3>
          ${notifications.some((n) => !n.is_read) ? `<button class="btn btn-secondary btn-sm" id="btn-read-all">全部标为已读</button>` : ''}
        </div>
        <div id="notif-list">
          ${notifications.length ? notifications.map((n) => `
            <div class="notif-item ${n.is_read ? '' : 'unread'}">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong style="font-size:14px;">${escapeHtml(n.title)}</strong>
                ${n.is_read ? '' : `<span class="pill pill-category">未读</span>`}
              </div>
              <div style="font-size:13px; color:#334155; margin-top:4px;">${escapeHtml(n.content)}</div>
              <div style="font-size:11.5px; color:var(--text-muted); margin-top:6px;">${escapeHtml(n.created_at)}</div>
            </div>
          `).join('') : `<div class="empty-state">暂无通知消息</div>`}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-toggle-followup]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await apiRequest(`/api/followups/${btn.dataset.toggleFollowup}/toggle`, { method: 'POST' });
        showToast('跟进状态已更新', 'success');
        renderFollowupsView(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  if (document.getElementById('btn-read-all')) {
    document.getElementById('btn-read-all').onclick = async () => {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      await ctx.refreshHeader();
      renderFollowupsView(container, ctx);
    };
  }

  if (document.getElementById('btn-new-followup')) {
    document.getElementById('btn-new-followup').onclick = async () => {
      if (!myActivities.length) return showToast('请先创建活动课程', 'error');

      const html = `
        <form id="followup-form">
          <div class="form-row">
            <div class="form-group">
              <label>所属活动课程 *</label>
              <select class="select" name="activity_id" id="fu-act-select" required>
                ${myActivities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label>跟进类型</label>
              <select class="select" name="followup_type">
                <option value="reminder">开课/物资提醒</option>
                <option value="homework">课后任务</option>
                <option value="progress">课堂表现反馈</option>
                <option value="parent_contact">家长沟通记录</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label>跟进对象（默认全班）</label>
              <select class="select" name="student_id" id="fu-stu-select">
                <option value="">全班已录取学生</option>
              </select>
            </div>
            <div class="form-group">
              <label>目标/截止日期</label>
              <input class="input" type="date" name="due_date" value="${new Date().toISOString().slice(0, 10)}" />
            </div>
          </div>
          <div class="form-group">
            <label>跟进标题 *</label>
            <input class="input" name="title" placeholder="例如：请假补课资料推送 / 下周材料准备提醒" required />
          </div>
          <div class="form-group">
            <label>具体内容 *</label>
            <textarea class="textarea" name="content" placeholder="填写具体跟进说明、作业要求或家长沟通结果" required></textarea>
          </div>
          <label class="checkbox-row">
            <input type="checkbox" name="notify_students" checked />
            同步向对应学生 / 家长发送站内消息通知
          </label>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">保存并发布</button>
          </div>
        </form>
      `;

      openModal('新建后续跟进记录', html, (close) => {
        const actSel = document.getElementById('fu-act-select');
        const stuSel = document.getElementById('fu-stu-select');

        async function loadStudentsForActivity(actId) {
          const { registrations } = await apiRequest(`/api/registrations?activity_id=${actId}&status=approved`);
          stuSel.innerHTML = `<option value="">全班已录取学生</option>` +
            registrations.map((r) => `<option value="${r.student_id}">${escapeHtml(r.student_name)}（${escapeHtml(r.grade_class)}）</option>`).join('');
        }

        actSel.onchange = () => loadStudentsForActivity(actSel.value);
        loadStudentsForActivity(actSel.value);

        document.getElementById('followup-form').onsubmit = async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          try {
            await apiRequest('/api/followups', {
              method: 'POST',
              body: {
                activity_id: Number(fd.get('activity_id')),
                student_id: fd.get('student_id') ? Number(fd.get('student_id')) : null,
                followup_type: fd.get('followup_type'),
                title: fd.get('title'),
                content: fd.get('content'),
                due_date: fd.get('due_date'),
                notify_students: e.target.querySelector('[name="notify_students"]').checked,
              },
            });
            showToast('跟进记录已发布！', 'success');
            close();
            renderFollowupsView(container, ctx);
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    };
  }
}

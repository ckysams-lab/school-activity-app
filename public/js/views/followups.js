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
        <h2>後續跟進與訊息通知</h2>
        <div class="page-subtitle">
          ${isStaff
            ? '紀錄課堂表現、課後任務、家長聯絡與開課提醒，可一鍵同步推送站內通知'
            : '查看老師發布的班級跟進任務、個人回饋與系統審核／候補／撞堂通知'}
        </div>
      </div>
      ${isStaff ? `<button class="btn btn-primary" id="btn-new-followup">+ 新增跟進紀錄</button>` : ''}
    </div>

    <div class="two-col">
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
          <h3 style="font-size:16px;">後續跟進工作紀錄（${followups.length}）</h3>
        </div>
        <div id="followup-list">
          ${followups.length ? followups.map((f) => `
            <div class="followup-item">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                  <span class="pill pill-${f.followup_type}">${FOLLOWUP_TYPE_LABELS[f.followup_type] || f.followup_type}</span>
                  <span class="pill ${f.status === 'done' ? 'pill-done' : 'pill-pending'}">${f.status === 'done' ? '已完成' : '待跟進'}</span>
                  <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(f.activity_title)}</span>
                </div>
                ${isStaff ? `
                  <button class="btn btn-secondary btn-sm" data-toggle-followup="${f.id}">
                    ${f.status === 'done' ? '重新開啟' : '標記完成'}
                  </button>
                ` : ''}
              </div>
              <div style="font-weight:700; font-size:15px; margin-top:8px;">${escapeHtml(f.title)}</div>
              <div style="font-size:13.5px; color:#334155; margin-top:4px;">${escapeHtml(f.content)}</div>
              <div style="font-size:12px; color:var(--text-muted); margin-top:8px; display:flex; gap:14px; flex-wrap:wrap;">
                <span>對象：${f.student_name ? `${escapeHtml(f.student_name)}（${escapeHtml(f.student_grade_class)}）` : '全班同學'}</span>
                <span>發布人：${escapeHtml(f.author_name)}</span>
                ${f.due_date ? `<span>截止／目標日：${escapeHtml(f.due_date)}</span>` : ''}
              </div>
            </div>
          `).join('') : `<div class="empty-state">暫無後續跟進紀錄</div>`}
        </div>
      </div>

      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
          <h3 style="font-size:16px;">站內通知箱（${notifications.length}）</h3>
          ${notifications.some((n) => !n.is_read) ? `<button class="btn btn-secondary btn-sm" id="btn-read-all">全部標為已讀</button>` : ''}
        </div>
        <div id="notif-list">
          ${notifications.length ? notifications.map((n) => `
            <div class="notif-item ${n.is_read ? '' : 'unread'}">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong style="font-size:14px;">${escapeHtml(n.title)}</strong>
                ${n.is_read ? '' : `<span class="pill pill-category">未讀</span>`}
              </div>
              <div style="font-size:13px; color:#334155; margin-top:4px;">${escapeHtml(n.content)}</div>
              <div style="font-size:11.5px; color:var(--text-muted); margin-top:6px;">${escapeHtml(n.created_at)}</div>
            </div>
          `).join('') : `<div class="empty-state">暫無通知訊息</div>`}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-toggle-followup]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await apiRequest(`/api/followups/${btn.dataset.toggleFollowup}/toggle`, { method: 'POST' });
        showToast('跟進狀態已更新', 'success');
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
      if (!myActivities.length) return showToast('請先建立活動課程', 'error');

      const html = `
        <form id="followup-form">
          <div class="form-row">
            <div class="form-group">
              <label>所屬活動課程 *</label>
              <select class="select" name="activity_id" id="fu-act-select" required>
                ${myActivities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label>跟進類型</label>
              <select class="select" name="followup_type">
                <option value="reminder">開課／物資提醒</option>
                <option value="homework">課後任務</option>
                <option value="progress">課堂表現回饋</option>
                <option value="parent_contact">家長聯絡紀錄</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label>跟進對象（預設全班）</label>
              <select class="select" name="student_id" id="fu-stu-select">
                <option value="">全班已錄取學生</option>
              </select>
            </div>
            <div class="form-group">
              <label>目標／截止日期</label>
              <input class="input" type="date" name="due_date" value="${new Date().toISOString().slice(0, 10)}" />
            </div>
          </div>
          <div class="form-group">
            <label>跟進標題 *</label>
            <input class="input" name="title" placeholder="例如：請假補課資料推送／下週材料準備提醒" required />
          </div>
          <div class="form-group">
            <label>具體內容 *</label>
            <textarea class="textarea" name="content" placeholder="填寫具體跟進說明、作業要求或家長溝通結果" required></textarea>
          </div>
          <label class="checkbox-row">
            <input type="checkbox" name="notify_students" checked />
            同步向對應學生／家長發送站內訊息通知
          </label>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">儲存並發布</button>
          </div>
        </form>
      `;

      openModal('新增後續跟進紀錄', html, (close) => {
        const actSel = document.getElementById('fu-act-select');
        const stuSel = document.getElementById('fu-stu-select');

        async function loadStudentsForActivity(actId) {
          const { registrations } = await apiRequest(`/api/registrations?activity_id=${actId}&status=approved`);
          stuSel.innerHTML = `<option value="">全班已錄取學生</option>` +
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
            showToast('跟進紀錄已發布！', 'success');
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

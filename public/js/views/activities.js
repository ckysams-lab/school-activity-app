import { apiRequest, showToast, openModal, escapeHtml, REG_STATUS_LABELS } from '../api.js';

const CATEGORIES = ['科技创客', '艺术美术', '体育运动', '社团拓展', '学科竞赛'];

export async function renderActivitiesView(container, ctx) {
  const { user } = ctx;
  const isStaff = user.role === 'admin' || user.role === 'teacher';

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>活动课程中心</h2>
        <div class="page-subtitle">
          ${isStaff ? '发布与管理学校活动课程，实时掌握名额占用与候补情况' : '浏览本学期开放报名的活动课程，支持在线报名与满额自动候补'}
        </div>
      </div>
      ${isStaff ? `<button class="btn btn-primary" id="btn-new-activity">+ 发布新课程</button>` : ''}
    </div>

    <div class="toolbar">
      <input class="input" id="act-search" placeholder="搜索课程名称、简介或任课老师..." style="max-width: 280px;" />
      <select class="select" id="act-category" style="max-width: 160px;">
        <option value="all">全部类别</option>
        ${CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}
      </select>
      ${user.role === 'teacher' ? `
        <label class="checkbox-row" style="margin-left: 6px;">
          <input type="checkbox" id="act-mine-only" /> 只看我负责的课程
        </label>
      ` : ''}
    </div>

    <div id="activities-list" class="card-grid"></div>
  `;

  let teachersCache = [];
  if (isStaff) {
    try {
      const res = await apiRequest('/api/users/teachers');
      teachersCache = res.teachers;
    } catch {}
  }

  async function loadList() {
    const q = document.getElementById('act-search').value.trim();
    const category = document.getElementById('act-category').value;
    const mine = document.getElementById('act-mine-only')?.checked ? '1' : '0';
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (category !== 'all') params.set('category', category);
    if (mine === '1') params.set('mine', '1');

    const { activities } = await apiRequest(`/api/activities?${params.toString()}`);
    const listEl = document.getElementById('activities-list');

    if (!activities.length) {
      listEl.innerHTML = `<div class="card empty-state" style="grid-column: 1 / -1;">暂无符合条件的活动课程</div>`;
      return;
    }

    listEl.innerHTML = activities.map((act) => {
      const pct = Math.min(100, Math.round((act.approved_count / act.capacity) * 100));
      const isFull = act.approved_count >= act.capacity;
      const statusText = act.status === 'open' ? '报名中' : act.status === 'closed' ? '已截止' : '已结课';
      const myReg = act.my_registration;

      let actionHtml = '';
      if (user.role === 'student') {
        if (myReg) {
          actionHtml = `<span class="pill pill-${myReg.status}">我的状态：${REG_STATUS_LABELS[myReg.status]}</span>`;
        } else if (act.status !== 'open') {
          actionHtml = `<button class="btn btn-secondary btn-sm" disabled>暂未开放</button>`;
        } else {
          actionHtml = `
            <button class="btn ${isFull ? 'btn-warning' : 'btn-primary'} btn-sm" data-register-id="${act.id}">
              ${isFull ? '名额已满 · 加入候补' : '立即报名'}
            </button>
          `;
        }
      } else {
        const canEdit = user.role === 'admin' || act.teacher_id === user.id;
        actionHtml = `
          <div style="display:flex; gap:6px;">
            ${canEdit ? `<button class="btn btn-secondary btn-sm" data-edit-id="${act.id}">编辑</button>` : ''}
            ${user.role === 'admin' ? `<button class="btn btn-danger btn-sm" data-delete-id="${act.id}">删除</button>` : ''}
          </div>
        `;
      }

      return `
        <div class="card activity-card">
          <div>
            <div class="activity-top">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <span class="pill pill-category">${escapeHtml(act.category)}</span>
                <span class="pill pill-${act.status}">${statusText}</span>
                ${act.require_approval ? `<span class="pill pill-default">需审核</span>` : `<span class="pill pill-open">免审核</span>`}
              </div>
              <span style="font-size:12px; color:var(--text-muted);">${act.session_count} 节已排课</span>
            </div>
            <div class="activity-title">${escapeHtml(act.title)}</div>
            <div class="activity-desc">${escapeHtml(act.description || '暂无课程简介')}</div>
          </div>

          <div class="activity-meta">
            <div><strong>授课老师：</strong>${escapeHtml(act.teacher_name)}</div>
            <div><strong>上课时间：</strong>${escapeHtml(act.schedule_text || '待定')}（${escapeHtml(act.start_date || '-')} ~ ${escapeHtml(act.end_date || '-')}）</div>
            <div><strong>活动地点：</strong>${escapeHtml(act.location || '待通知')}</div>
          </div>

          <div class="capacity-bar-wrap">
            <div class="capacity-label">
              <span>已录取 <strong>${act.approved_count}</strong> / ${act.capacity} 人</span>
              <span>
                ${act.pending_count ? `待审 ${act.pending_count}` : ''}
                ${act.waitlisted_count ? ` · 候补 ${act.waitlisted_count}` : ''}
              </span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${isFull ? 'full' : ''}" style="width:${pct}%"></div>
            </div>
          </div>

          <div class="activity-actions">
            <span style="font-size:12px; color:var(--text-muted);">
              ${isFull ? '名额已满（支持候补自动递补）' : `剩余 ${act.remaining_spots} 个名额`}
            </span>
            ${actionHtml}
          </div>
        </div>
      `;
    }).join('');

    // Wire register buttons
    listEl.querySelectorAll('[data-register-id]').forEach((btn) => {
      btn.onclick = () => {
        const act = activities.find((a) => a.id === Number(btn.dataset.registerId));
        if (act) openRegisterModal(act);
      };
    });

    // Wire edit buttons
    listEl.querySelectorAll('[data-edit-id]').forEach((btn) => {
      btn.onclick = () => {
        const act = activities.find((a) => a.id === Number(btn.dataset.editId));
        if (act) openActivityFormModal(act);
      };
    });

    // Wire delete buttons
    listEl.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('确定删除该活动课程及其关联的报名、考勤记录吗？')) return;
        try {
          await apiRequest(`/api/activities/${btn.dataset.deleteId}`, { method: 'DELETE' });
          showToast('课程已删除', 'success');
          loadList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function openRegisterModal(act) {
    const isFull = act.approved_count >= act.capacity;
    const html = `
      <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px;">
        正在报名：<strong>${escapeHtml(act.title)}</strong>（${escapeHtml(act.schedule_text)}）
        ${isFull ? '<br/><span style="color:var(--warning); font-weight:600;">提示：当前名额已满，提交后将自动进入候补队列，有名额空出时自动递补。</span>' : ''}
      </p>
      <form id="reg-form">
        <div class="form-row">
          <div class="form-group">
            <label>学生姓名 *</label>
            <input class="input" name="student_name" value="${escapeHtml(user.name)}" required />
          </div>
          <div class="form-group">
            <label>年级班级 *</label>
            <input class="input" name="grade_class" value="${escapeHtml(user.grade_class)}" placeholder="例如：五年级(1)班" required />
          </div>
        </div>
        <div class="form-group">
          <label>家长联系方式 *</label>
          <input class="input" name="parent_contact" value="${escapeHtml(user.phone)}" placeholder="家长称呼 + 手机号" required />
        </div>
        <div class="form-group">
          <label>特长/报名备注（选填）</label>
          <textarea class="textarea" name="note" placeholder="可说明学生兴趣基础、身体注意事项等"></textarea>
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">${isFull ? '确认加入候补' : '提交报名申请'}</button>
        </div>
      </form>
    `;

    openModal('活动课程报名', html, (close) => {
      document.getElementById('reg-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await apiRequest('/api/registrations', {
            method: 'POST',
            body: {
              activity_id: act.id,
              student_name: fd.get('student_name'),
              grade_class: fd.get('grade_class'),
              parent_contact: fd.get('parent_contact'),
              note: fd.get('note'),
            },
          });
          const msgMap = {
            approved: '报名成功，已直接录取！',
            pending: '报名已提交，请等待老师审核。',
            waitlisted: '名额已满，已成功排入候补名单！',
          };
          showToast(msgMap[res.status] || '报名已提交', 'success');
          close();
          await ctx.refreshHeader();
          loadList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function openActivityFormModal(editing = null) {
    const isEdit = Boolean(editing);
    const html = `
      <form id="act-form">
        <div class="form-group">
          <label>活动课程名称 *</label>
          <input class="input" name="title" value="${escapeHtml(editing?.title || '')}" placeholder="例如：校园航模制作与飞行社" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>课程类别</label>
            <select class="select" name="category">
              ${CATEGORIES.map((c) => `<option value="${c}" ${editing?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>名额上限 *</label>
            <input class="input" type="number" min="1" max="200" name="capacity" value="${editing?.capacity ?? 20}" required />
          </div>
        </div>
        ${user.role === 'admin' ? `
          <div class="form-group">
            <label>负责/授课老师</label>
            <select class="select" name="teacher_id">
              ${teachersCache.map((t) => `<option value="${t.id}" ${editing?.teacher_id === t.id ? 'selected' : ''}>${escapeHtml(t.name)}（${escapeHtml(t.grade_class)}）</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div class="form-row">
          <div class="form-group">
            <label>上课时间安排</label>
            <input class="input" name="schedule_text" value="${escapeHtml(editing?.schedule_text || '')}" placeholder="例如：每周三 16:00 - 17:30" />
          </div>
          <div class="form-group">
            <label>上课地点</label>
            <input class="input" name="location" value="${escapeHtml(editing?.location || '')}" placeholder="例如：教学楼 405" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>开课日期</label>
            <input class="input" type="date" name="start_date" value="${escapeHtml(editing?.start_date || '2026-12-21')}" />
          </div>
          <div class="form-group">
            <label>结课日期</label>
            <input class="input" type="date" name="end_date" value="${escapeHtml(editing?.end_date || '2027-01-25')}" />
          </div>
        </div>
        ${isEdit ? `
          <div class="form-group">
            <label>课程状态</label>
            <select class="select" name="status">
              <option value="open" ${editing.status === 'open' ? 'selected' : ''}>报名中</option>
              <option value="closed" ${editing.status === 'closed' ? 'selected' : ''}>已截止报名</option>
              <option value="completed" ${editing.status === 'completed' ? 'selected' : ''}>已结课</option>
            </select>
          </div>
        ` : ''}
        <div class="form-group">
          <label>课程简介与要求</label>
          <textarea class="textarea" name="description" placeholder="介绍课程内容、面向年级与准备物品">${escapeHtml(editing?.description || '')}</textarea>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" name="require_approval" ${(editing ? editing.require_approval : 1) ? 'checked' : ''} />
          报名需要老师 / 教务处审核通过后方可录取
        </label>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '确认发布'}</button>
        </div>
      </form>
    `;

    openModal(isEdit ? '编辑活动课程' : '发布新活动课程', html, (close) => {
      document.getElementById('act-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const payload = {
          title: fd.get('title'),
          category: fd.get('category'),
          capacity: Number(fd.get('capacity')),
          teacher_id: fd.get('teacher_id') ? Number(fd.get('teacher_id')) : undefined,
          schedule_text: fd.get('schedule_text'),
          location: fd.get('location'),
          start_date: fd.get('start_date'),
          end_date: fd.get('end_date'),
          status: fd.get('status') || 'open',
          description: fd.get('description'),
          require_approval: e.target.querySelector('[name="require_approval"]').checked,
        };
        try {
          if (isEdit) {
            await apiRequest(`/api/activities/${editing.id}`, { method: 'PUT', body: payload });
            showToast('课程信息已更新', 'success');
          } else {
            await apiRequest('/api/activities', { method: 'POST', body: payload });
            showToast('新活动课程发布成功！', 'success');
          }
          close();
          loadList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  document.getElementById('act-search').oninput = loadList;
  document.getElementById('act-category').onchange = loadList;
  if (document.getElementById('act-mine-only')) {
    document.getElementById('act-mine-only').onchange = loadList;
  }
  if (document.getElementById('btn-new-activity')) {
    document.getElementById('btn-new-activity').onclick = () => openActivityFormModal(null);
  }

  await loadList();
}

import { apiRequest, getToken, showToast, openModal, escapeHtml, REG_STATUS_LABELS, WEEKDAY_OPTIONS, isAdminRole, isStaffRole } from '../api.js';

const CATEGORIES = ['科技創客', '藝術美術', '體育運動', '社團拓展', '學科競賽'];

export async function renderActivitiesView(container, ctx) {
  const { user } = ctx;
  const isStaff = isStaffRole(user.role);

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>活動課程中心</h2>
        <div class="page-subtitle">
          ${isStaff ? '發布與管理學校活動課程，設定星期與上課時段以便自動偵測學生撞堂' : '瀏覽本學期開放報名的活動課程，系統會自動提示與您已報課程撞堂的時段'}
        </div>
      </div>
      ${isStaff ? `
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-secondary" id="btn-import-csv">匯入 CSV 課程</button>
          <button class="btn btn-primary" id="btn-new-activity">+ 發布新課程</button>
        </div>
      ` : ''}
    </div>

    <div class="toolbar">
      <input class="input" id="act-search" placeholder="搜尋課程名稱、簡介或任課老師..." style="max-width: 280px;" />
      <select class="select" id="act-category" style="max-width: 160px;">
        <option value="all">全部類別</option>
        ${CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}
      </select>
      ${user.role === 'teacher' ? `
        <label class="checkbox-row" style="margin-left: 6px;">
          <input type="checkbox" id="act-mine-only" /> 只看我負責的課程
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
      listEl.innerHTML = `<div class="card empty-state" style="grid-column: 1 / -1;">暫無符合條件的活動課程</div>`;
      return;
    }

    listEl.innerHTML = activities.map((act) => {
      const pct = Math.min(100, Math.round((act.approved_count / act.capacity) * 100));
      const isPublicFull = act.approved_count >= (act.general_capacity ?? act.capacity);
      const isTotalFull = act.approved_count >= act.capacity;
      const statusText = act.status === 'open' ? '報名中' : act.status === 'closed' ? '已截止' : '已結課';
      const myReg = act.my_registration;
      const myClashes = act.my_clashes || [];

      let actionHtml = '';
      if (user.role === 'student') {
        if (myReg) {
          actionHtml = `<span class="pill pill-${myReg.status}">我的狀態：${REG_STATUS_LABELS[myReg.status]}</span>`;
        } else if (act.status !== 'open') {
          actionHtml = `<button class="btn btn-secondary btn-sm" disabled>暫未開放</button>`;
        } else {
          actionHtml = `
            <button class="btn ${myClashes.length ? 'btn-danger' : isPublicFull ? 'btn-warning' : 'btn-primary'} btn-sm" data-register-id="${act.id}">
              ${myClashes.length ? '⚠ 撞堂 · 查看／報名' : isPublicFull ? '公開名額已滿 · 加入候補' : '立即報名'}
            </button>
          `;
        }
      } else {
        const canEdit = isAdminRole(user.role) || act.teacher_id === user.id;
        actionHtml = `
          <div style="display:flex; gap:6px;">
            ${canEdit ? `<button class="btn btn-secondary btn-sm" data-edit-id="${act.id}">編輯</button>` : ''}
            ${isAdminRole(user.role) ? `<button class="btn btn-danger btn-sm" data-delete-id="${act.id}">刪除</button>` : ''}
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
                ${act.require_approval ? `<span class="pill pill-default">需審核</span>` : `<span class="pill pill-open">免審核</span>`}
              </div>
              <span style="font-size:12px; color:var(--text-muted);">${act.session_count} 節已排課</span>
            </div>
            <div class="activity-title">${escapeHtml(act.title)}</div>
            <div class="activity-desc">${escapeHtml(act.description || '暫無課程簡介')}</div>
          </div>

          ${myClashes.length ? `
            <div class="clash-inline-warn">
              ⚠ 時間衝突（撞堂）：與您已報名的 ${myClashes.map((c) => `《${escapeHtml(c.activity_title)}》`).join('、')} 上課時段重疊！
            </div>
          ` : ''}

          <div class="activity-meta">
            <div><strong>授課老師：</strong>${escapeHtml(act.teacher_name)}</div>
            <div><strong>上課時間：</strong>${escapeHtml(act.schedule_text || '待定')}（${escapeHtml(act.start_date || '-')} ~ ${escapeHtml(act.end_date || '-')}）</div>
            <div><strong>活動地點：</strong>${escapeHtml(act.location || '待通知')}</div>
          </div>

          <div class="capacity-bar-wrap">
            <div class="capacity-label">
              <span>
                已錄取 <strong>${act.approved_count}</strong> / ${act.capacity} 人
                ${act.reserved_spots > 0 ? `<span style="color:var(--purple); font-weight:600;">（含 ${act.reserved_spots} 個零錄取彈性位）</span>` : ''}
              </span>
              <span>
                ${act.pending_count ? `待審 ${act.pending_count}` : ''}
                ${act.waitlisted_count ? ` · 候補 ${act.waitlisted_count}` : ''}
              </span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${isPublicFull ? 'full' : ''}" style="width:${pct}%"></div>
            </div>
          </div>

          <div class="activity-actions">
            <span style="font-size:12px; color:var(--text-muted);">
              ${isTotalFull
                ? '總名額已滿（支援候補自動遞補）'
                : isPublicFull && act.reserved_remaining > 0
                ? `公開名額已滿 · 尚留 ${act.reserved_remaining} 個零錄取專屬彈性位`
                : `尚餘 ${act.general_remaining ?? act.remaining_spots} 個公開名額${act.reserved_remaining > 0 ? `（另留 ${act.reserved_remaining} 彈性位）` : ''}`}
            </span>
            ${actionHtml}
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-register-id]').forEach((btn) => {
      btn.onclick = () => {
        const act = activities.find((a) => a.id === Number(btn.dataset.registerId));
        if (act) openRegisterModal(act);
      };
    });

    listEl.querySelectorAll('[data-edit-id]').forEach((btn) => {
      btn.onclick = () => {
        const act = activities.find((a) => a.id === Number(btn.dataset.editId));
        if (act) openActivityFormModal(act);
      };
    });

    listEl.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('確定刪除此活動課程及其關聯的報名、考勤紀錄嗎？')) return;
        try {
          await apiRequest(`/api/activities/${btn.dataset.deleteId}`, { method: 'DELETE' });
          showToast('課程已刪除', 'success');
          loadList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function openRegisterModal(act) {
    const isFull = act.approved_count >= act.capacity;
    const clashes = act.my_clashes || [];
    const html = `
      <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px;">
        正在報名：<strong>${escapeHtml(act.title)}</strong>（${escapeHtml(act.schedule_text)}）
        ${isFull ? '<br/><span style="color:var(--warning); font-weight:600;">提示：目前名額已滿，提交後將自動進入候補隊列，有名額空出時自動遞補。</span>' : ''}
      </p>
      ${clashes.length ? `
        <div class="clash-inline-warn" style="margin-bottom:14px;">
          <strong>⚠ 偵測到上課時間衝突（撞堂）：</strong><br/>
          此課程與您已報名的 ${clashes.map((c) => `《${escapeHtml(c.activity_title)}》（${escapeHtml(c.schedule_text)}）`).join('、')} 時間重疊。<br/>
          如仍希望作為備選報讀，請勾選下方確認，系統將標記撞堂並交由老師審核。
        </div>
      ` : ''}
      <form id="reg-form">
        <div class="form-row">
          <div class="form-group">
            <label>學生姓名 *</label>
            <input class="input" name="student_name" value="${escapeHtml(user.name)}" required />
          </div>
          <div class="form-group">
            <label>年級班別 *</label>
            <input class="input" name="grade_class" value="${escapeHtml(user.grade_class)}" placeholder="例如：五年級(1)班" required />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>家長聯絡方式 *</label>
            <input class="input" name="parent_contact" value="${escapeHtml(user.phone)}" placeholder="家長稱呼 + 手機號碼" required />
          </div>
          <div class="form-group">
            <label>志願次序（供老師公平分配參考）</label>
            <select class="select" name="priority_rank">
              <option value="1">第 1 志願（最想報讀）</option>
              <option value="2">第 2 志願</option>
              <option value="3">第 3 志願</option>
              <option value="4">第 4 志願</option>
              <option value="5">第 5 志願（備選）</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>特長／報名備註（選填）</label>
          <textarea class="textarea" name="note" placeholder="可說明學生興趣基礎、身體注意事項等"></textarea>
        </div>
        ${clashes.length ? `
          <label class="checkbox-row" style="color:#b91c1c; font-weight:600; margin-bottom:8px;">
            <input type="checkbox" name="allow_clash" required />
            我明白此課程與已報課程撞堂，仍要提交報名申請
          </label>
        ` : ''}
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">${isFull ? '確認加入候補' : '提交報名申請'}</button>
        </div>
      </form>
    `;

    openModal('活動課程報名', html, (close) => {
      document.getElementById('reg-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const allowClash = Boolean(e.target.querySelector('[name="allow_clash"]')?.checked);
        try {
          const res = await apiRequest('/api/registrations', {
            method: 'POST',
            body: {
              activity_id: act.id,
              student_name: fd.get('student_name'),
              grade_class: fd.get('grade_class'),
              parent_contact: fd.get('parent_contact'),
              priority_rank: Number(fd.get('priority_rank')) || 1,
              note: fd.get('note'),
              allow_clash: allowClash,
            },
          });
          const msgMap = {
            approved: '報名成功，已直接錄取！',
            pending: res.clashes?.length ? '已提交報名（因時間撞堂已標記待老師審核）' : '報名已提交，請等待老師審核。',
            waitlisted: '名額已滿，已成功排入候補名單！',
          };
          showToast(msgMap[res.status] || '報名已提交', 'success');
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
          <label>活動課程名稱 *</label>
          <input class="input" name="title" value="${escapeHtml(editing?.title || '')}" placeholder="例如：校園航模製作與飛行社" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>總名額上限 *</label>
            <input class="input" type="number" min="1" max="200" name="capacity" value="${editing?.capacity ?? 20}" required />
          </div>
          <div class="form-group">
            <label>零錄取彈性預留名額（建議 2 位）</label>
            <input class="input" type="number" min="0" max="50" name="reserved_spots" value="${editing?.reserved_spots ?? 2}" />
          </div>
        </div>
        <div class="form-group">
          <label>課程類別</label>
          <select class="select" name="category">
            ${CATEGORIES.map((c) => `<option value="${c}" ${editing?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        ${isAdminRole(user.role) ? `
          <div class="form-group">
            <label>負責／授課老師</label>
            <select class="select" name="teacher_id">
              ${teachersCache.map((t) => `<option value="${t.id}" ${editing?.teacher_id === t.id ? 'selected' : ''}>${escapeHtml(t.name)}（${escapeHtml(t.grade_class)}）</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div class="form-row">
          <div class="form-group">
            <label>每週上課日（用於撞堂偵測）*</label>
            <select class="select" name="day_of_week" required>
              ${WEEKDAY_OPTIONS.map((w) => `<option value="${w.value}" ${(editing?.day_of_week || 3) === w.value ? 'selected' : ''}>逢${w.label}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>上課地點</label>
            <input class="input" name="location" value="${escapeHtml(editing?.location || '')}" placeholder="例如：教學樓 405" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>開始時間 *</label>
            <input class="input" type="time" name="start_time" value="${escapeHtml(editing?.start_time || '16:00')}" required />
          </div>
          <div class="form-group">
            <label>結束時間 *</label>
            <input class="input" type="time" name="end_time" value="${escapeHtml(editing?.end_time || '17:30')}" required />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>開課日期</label>
            <input class="input" type="date" name="start_date" value="${escapeHtml(editing?.start_date || '2026-12-21')}" />
          </div>
          <div class="form-group">
            <label>結課日期</label>
            <input class="input" type="date" name="end_date" value="${escapeHtml(editing?.end_date || '2027-01-25')}" />
          </div>
        </div>
        ${!isEdit ? `
          <div class="form-group">
            <label>自動生成全期堂數（每週一堂，之後可於考勤頁刪除假期日）</label>
            <input class="input" type="number" name="total_sessions" min="1" max="30" value="8" />
          </div>
        ` : ''}
        ${isEdit ? `
          <div class="form-group">
            <label>課程狀態</label>
            <select class="select" name="status">
              <option value="open" ${editing.status === 'open' ? 'selected' : ''}>報名中</option>
              <option value="closed" ${editing.status === 'closed' ? 'selected' : ''}>已截止報名</option>
              <option value="completed" ${editing.status === 'completed' ? 'selected' : ''}>已結課</option>
            </select>
          </div>
        ` : ''}
        <div class="form-group">
          <label>課程簡介與要求</label>
          <textarea class="textarea" name="description" placeholder="介紹課程內容、面向年級與準備物品">${escapeHtml(editing?.description || '')}</textarea>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" name="require_approval" ${(editing ? editing.require_approval : 1) ? 'checked' : ''} />
          報名需要老師／教務處審核通過後方可錄取
        </label>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary">${isEdit ? '儲存修改' : '確認發布'}</button>
        </div>
      </form>
    `;

    openModal(isEdit ? '編輯活動課程' : '發布新活動課程', html, (close) => {
      document.getElementById('act-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const payload = {
          title: fd.get('title'),
          category: fd.get('category'),
          capacity: Number(fd.get('capacity')),
          reserved_spots: Number(fd.get('reserved_spots')) || 0,
          teacher_id: fd.get('teacher_id') ? Number(fd.get('teacher_id')) : undefined,
          day_of_week: Number(fd.get('day_of_week')),
          start_time: fd.get('start_time'),
          end_time: fd.get('end_time'),
          location: fd.get('location'),
          start_date: fd.get('start_date'),
          end_date: fd.get('end_date'),
          total_sessions: fd.get('total_sessions') ? Number(fd.get('total_sessions')) : 1,
          status: fd.get('status') || 'open',
          description: fd.get('description'),
          require_approval: e.target.querySelector('[name="require_approval"]').checked,
        };
        try {
          if (isEdit) {
            await apiRequest(`/api/activities/${editing.id}`, { method: 'PUT', body: payload });
            showToast('課程資料已更新', 'success');
          } else {
            await apiRequest('/api/activities', { method: 'POST', body: payload });
            showToast('新活動課程發布成功！', 'success');
          }
          close();
          loadList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function openCsvImportModal() {
    const token = encodeURIComponent(getToken());
    const html = `
      <div style="background:var(--surface-subtle); border:1px solid var(--border); border-radius:var(--radius-sm); padding:12px 14px; margin-bottom:14px; font-size:13px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span>支援 Excel 匯出的 UTF-8 CSV 檔案，自動解析星期、時間、老師與名額。</span>
          <a class="btn btn-secondary btn-sm" href="/api/activities/import-template.csv?token=${token}" download>下載 CSV 範本</a>
        </div>
        <div style="color:var(--text-muted); font-size:12px; margin-top:6px;">
          欄位：課程名稱（必填）、類別、授課老師、每週上課日、開始時間、結束時間、上課地點、開課日期、結課日期、名額上限、是否需審核、課程簡介
        </div>
      </div>

      <form id="csv-import-form">
        <div class="form-group">
          <label>方式一：選擇本地 CSV 檔案</label>
          <input class="input" type="file" id="csv-file-input" accept=".csv,text/csv" />
        </div>
        <div class="form-group">
          <label>方式二：檢視或直接貼上 CSV 內容</label>
          <textarea class="textarea" id="csv-text-input" name="csvText" style="min-height:140px; font-family:monospace; font-size:12.5px;" placeholder="課程名稱,類別,授課老師,每週上課日,開始時間,結束時間,上課地點,開課日期,結課日期,名額上限,是否需審核,課程簡介"></textarea>
        </div>
        <div id="csv-import-result" style="font-size:13px; margin-bottom:8px;"></div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary" id="btn-submit-csv">開始批次匯入</button>
        </div>
      </form>
    `;

    openModal('CSV 批次匯入活動課程', html, (close) => {
      const fileInput = document.getElementById('csv-file-input');
      const textInput = document.getElementById('csv-text-input');
      const resultEl = document.getElementById('csv-import-result');

      fileInput.onchange = async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const buf = await file.arrayBuffer();
        let text = new TextDecoder('utf-8').decode(buf);
        // 若檔案為傳統 Big5 編碼（出現大量亂碼替換字元），自動嘗試以 Big5 解碼
        if (text.includes('\uFFFD')) {
          try {
            text = new TextDecoder('big5').decode(buf);
          } catch {}
        }
        textInput.value = text.replace(/^\uFEFF/, '');
        const lineCount = textInput.value.trim().split(/\r?\n/).filter(Boolean).length;
        resultEl.innerHTML = `<span style="color:var(--primary);">已載入檔案「${escapeHtml(file.name)}」（共 ${Math.max(0, lineCount - 1)} 筆課程資料待匯入）</span>`;
      };

      document.getElementById('csv-import-form').onsubmit = async (e) => {
        e.preventDefault();
        const csvText = textInput.value.trim();
        if (!csvText) {
          showToast('請先選擇 CSV 檔案或貼上 CSV 內容', 'error');
          return;
        }
        try {
          const res = await apiRequest('/api/activities/import-csv', {
            method: 'POST',
            body: { csvText },
          });
          if (res.importedCount > 0) {
            showToast(`成功匯入 ${res.importedCount} 門活動課程！${res.skippedCount ? `（略過 ${res.skippedCount} 筆）` : ''}`, 'success');
            await loadList();
          }
          if (res.errors?.length) {
            resultEl.innerHTML = `
              <div class="clash-inline-warn">
                <strong>匯入完成：成功 ${res.importedCount} 門，略過 ${res.skippedCount} 筆：</strong>
                <ul style="margin:6px 0 0 18px;">
                  ${res.errors.map((er) => `<li>第 ${er.row} 列：${escapeHtml(er.message)}</li>`).join('')}
                </ul>
              </div>
            `;
          } else {
            close();
          }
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
  if (document.getElementById('btn-import-csv')) {
    document.getElementById('btn-import-csv').onclick = () => openCsvImportModal();
  }

  await loadList();
}

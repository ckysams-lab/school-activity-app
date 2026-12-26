import { apiRequest, getToken, showToast, openModal, escapeHtml, ROLE_LABELS } from '../api.js';

function downloadCredentialsCsv(credentials, filename = '教職員初始密碼表.csv') {
  const headers = ['用戶名稱', '姓名', '角色', '部門／職銜', '聯絡電話', '獨立登入密碼'];
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    headers.map(esc).join(','),
    ...credentials.map((c) => [
      c.username,
      c.name,
      c.role_label || ROLE_LABELS[c.role] || c.role,
      c.grade_class || '',
      c.phone || '',
      c.initialPassword || c.newPassword || '',
    ].map(esc).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function showPasswordResultModal(title, username, name, password) {
  const copyText = `校活通登入資訊\n姓名：${name}\n用戶名稱：${username}\n獨立密碼：${password}\n網址：${window.location.origin}`;
  openModal(title, `
    <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:10px;">
      請妥善保存並將以下獨立密碼私下交予該教職員（關閉此視窗後系統將不會再次顯示明文密碼）：
    </p>
    <div class="password-box">
      <div><strong>姓名：</strong>${escapeHtml(name)}</div>
      <div><strong>用戶名稱：</strong>${escapeHtml(username)}</div>
      <div><strong>獨立密碼：</strong><span style="color:var(--primary); font-size:17px; font-weight:700;">${escapeHtml(password)}</span></div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-primary" id="btn-copy-cred">複製帳號與密碼</button>
    </div>
  `, (close) => {
    document.getElementById('btn-copy-cred').onclick = async () => {
      try {
        await navigator.clipboard.writeText(copyText);
        showToast('已複製登入帳號與密碼！', 'success');
      } catch {
        showToast('請手動選取並複製上方密碼', 'info');
      }
      close();
    };
  });
}

function showBatchCredentialsModal(title, credentials, errors = []) {
  openModal(title, `
    <p style="font-size:13.5px; margin-bottom:10px;">
      已成功產生 <strong>${credentials.length}</strong> 位教職員的獨立登入密碼${errors.length ? `（另有 ${errors.length} 列略過）` : ''}。請立即下載密碼表 CSV 以便個別派發：
    </p>
    <div style="margin-bottom:12px;">
      <button type="button" class="btn btn-primary" id="btn-dl-batch-creds">⬇ 下載教職員密碼表 (.csv)</button>
    </div>
    ${credentials.length ? `
      <div class="table-wrap" style="max-height:280px; overflow-y:auto;">
        <table>
          <thead>
            <tr><th>用戶名稱</th><th>姓名</th><th>角色</th><th>部門／職銜</th><th>獨立密碼</th></tr>
          </thead>
          <tbody>
            ${credentials.map((c) => `
              <tr>
                <td><code>${escapeHtml(c.username)}</code></td>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td><span class="role-tag role-${c.role}">${escapeHtml(c.role_label || ROLE_LABELS[c.role] || c.role)}</span></td>
                <td>${escapeHtml(c.grade_class || '-')}</td>
                <td><strong style="font-family:monospace; color:var(--primary);">${escapeHtml(c.initialPassword)}</strong></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : ''}
    ${errors.length ? `
      <div style="margin-top:12px; font-size:12.5px; color:#b91c1c;">
        <strong>略過列明細：</strong>
        <ul style="margin:4px 0 0 18px;">
          ${errors.map((e) => `<li>第 ${e.row} 列：${escapeHtml(e.message)}</li>`).join('')}
        </ul>
      </div>
    ` : ''}
  `, () => {
    const dlBtn = document.getElementById('btn-dl-batch-creds');
    if (dlBtn) {
      dlBtn.onclick = () => downloadCredentialsCsv(credentials);
    }
  });
}

export async function renderUsersView(container, ctx) {
  let activeSubTab = 'accounts';

  function renderFrame() {
    container.innerHTML = `
      <div class="page-header">
        <div>
          <h2>教職員帳號與登入紀錄</h2>
          <div class="page-subtitle">分級管理校長、校務處職員與老師帳號，為每位教職員派發獨立密碼並追蹤系統登入紀錄</div>
        </div>
      </div>

      <div class="subtab-bar">
        <button class="subtab-btn ${activeSubTab === 'accounts' ? 'active' : ''}" id="subtab-accounts">教職員帳號與密碼管理</button>
        <button class="subtab-btn ${activeSubTab === 'logs' ? 'active' : ''}" id="subtab-logs">系統登入紀錄（審計日誌）</button>
      </div>

      <div id="users-subview"></div>
    `;

    document.getElementById('subtab-accounts').onclick = () => {
      activeSubTab = 'accounts';
      renderFrame();
    };
    document.getElementById('subtab-logs').onclick = () => {
      activeSubTab = 'logs';
      renderFrame();
    };

    const subEl = document.getElementById('users-subview');
    if (activeSubTab === 'accounts') {
      renderAccountsTab(subEl, ctx);
    } else {
      renderLoginLogsTab(subEl);
    }
  }

  renderFrame();
}

async function renderAccountsTab(subEl, ctx) {
  subEl.innerHTML = `
    <div class="kpi-grid" id="staff-kpi-grid"></div>

    <div class="toolbar" style="justify-content:space-between; flex-wrap:wrap; gap:10px;">
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <input class="input" id="staff-search" placeholder="搜尋姓名、帳號或部門..." style="max-width:220px;" />
        <select class="select" id="staff-role-filter" style="max-width:170px;">
          <option value="staff">全部教職員</option>
          <option value="principal">校長</option>
          <option value="office_staff">校務處職員</option>
          <option value="teacher">授課老師</option>
          <option value="admin">系統管理員</option>
          <option value="student">學生／家長</option>
        </select>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" id="btn-add-staff">＋ 新增教職員</button>
        <button class="btn btn-secondary btn-sm" id="btn-import-staff-csv">CSV 匯入教職員</button>
        <button class="btn btn-secondary btn-sm" id="btn-import-students-csv">CSV 匯入學生 (WebSAMS)</button>
        <button class="btn btn-secondary btn-sm" id="btn-batch-reset-pass">一鍵產生全體獨立密碼</button>
        <button class="btn btn-danger btn-sm" id="btn-reset-system-data">清除模擬資料／開新學期</button>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap" id="staff-table-wrap"></div>
    </div>
  `;

  async function loadStaff() {
    const role = document.getElementById('staff-role-filter').value;
    const q = document.getElementById('staff-search').value.trim();
    const params = new URLSearchParams({ role });
    if (q) params.set('q', q);

    const { users, summary } = await apiRequest(`/api/admin/users?${params.toString()}`);

    document.getElementById('staff-kpi-grid').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">校長</div>
        <div class="kpi-value" style="color:#92400e;">${summary.principalCount}</div>
        <div class="kpi-sub">全校最高管理與監察權限</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">校務處職員</div>
        <div class="kpi-value" style="color:#155e75;">${summary.officeStaffCount}</div>
        <div class="kpi-sub">全校課程、審核與帳號管理</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">授課老師</div>
        <div class="kpi-value" style="color:var(--primary);">${summary.teacherCount}</div>
        <div class="kpi-sub">管理本人負責課程與點名</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">已啟用教職員總數</div>
        <div class="kpi-value" style="color:var(--success);">${summary.activeCount} / ${summary.totalStaff}</div>
        <div class="kpi-sub">含系統管理員 ${summary.adminCount} 位</div>
      </div>
    `;

    const wrap = document.getElementById('staff-table-wrap');
    if (!users.length) {
      wrap.innerHTML = '<div class="empty-state">暫無符合條件的教職員帳號</div>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>姓名與帳號</th>
            <th>角色分類</th>
            <th>部門／職銜</th>
            <th>聯絡電話</th>
            <th>最後登入時間</th>
            <th>狀態</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${users.map((u) => {
            const active = Number(u.is_active ?? 1) === 1;
            const isSelf = Number(u.id) === Number(ctx.user.id);
            return `
              <tr style="${active ? '' : 'opacity:0.55;'}">
                <td>
                  <strong>${escapeHtml(u.name)}</strong>
                  <div style="font-size:12px; color:var(--text-muted);"><code>${escapeHtml(u.username)}</code></div>
                </td>
                <td><span class="role-tag role-${u.role}">${escapeHtml(ROLE_LABELS[u.role] || u.role)}</span></td>
                <td>${escapeHtml(u.grade_class || '-')}</td>
                <td>${escapeHtml(u.phone || '-')}</td>
                <td style="font-size:12.5px; color:${u.last_login_at ? 'var(--text)' : 'var(--text-muted)'};">
                  ${escapeHtml(u.last_login_at || '尚未登入')}
                </td>
                <td>
                  <span class="pill ${active ? 'pill-approved' : 'pill-rejected'}">${active ? '啟用中' : '已停用'}</span>
                </td>
                <td>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button class="btn btn-secondary btn-sm" data-edit-user="${u.id}">編輯</button>
                    <button class="btn btn-secondary btn-sm" data-reset-pass="${u.id}" data-uname="${escapeHtml(u.username)}" data-name="${escapeHtml(u.name)}">重設密碼</button>
                    ${!isSelf ? `
                      <button class="btn ${active ? 'btn-danger' : 'btn-primary'} btn-sm" data-toggle-active="${u.id}" data-next="${active ? '0' : '1'}">
                        ${active ? '停用' : '啟用'}
                      </button>
                    ` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-edit-user]').forEach((btn) => {
      btn.onclick = () => {
        const target = users.find((x) => String(x.id) === btn.dataset.editUser);
        if (target) openStaffFormModal(target, loadStaff);
      };
    });

    wrap.querySelectorAll('[data-reset-pass]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.resetPass;
        const name = btn.dataset.name;
        if (!confirm(`確定要為「${name}」重新產生一組獨立隨機密碼嗎？（原密碼將立即失效）`)) return;
        try {
          const res = await apiRequest(`/api/admin/users/${id}/reset-password`, {
            method: 'POST',
            body: {},
          });
          showPasswordResultModal('已重設獨立密碼', res.username, res.name, res.newPassword);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });

    wrap.querySelectorAll('[data-toggle-active]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.toggleActive;
        const nextActive = btn.dataset.next === '1';
        try {
          await apiRequest(`/api/admin/users/${id}`, {
            method: 'PUT',
            body: { is_active: nextActive },
          });
          showToast(nextActive ? '帳號已重新啟用' : '帳號已停用', 'success');
          loadStaff();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  document.getElementById('staff-role-filter').onchange = loadStaff;
  document.getElementById('staff-search').oninput = loadStaff;
  document.getElementById('btn-add-staff').onclick = () => openStaffFormModal(null, loadStaff);
  document.getElementById('btn-import-staff-csv').onclick = () => openStaffCsvModal(loadStaff);
  document.getElementById('btn-import-students-csv').onclick = () => openStudentsCsvModal(loadStaff);
  document.getElementById('btn-reset-system-data').onclick = () => openResetDataModal(loadStaff);
  document.getElementById('btn-batch-reset-pass').onclick = async () => {
    if (!confirm('將為所有啟用中的「校長、校務處職員、老師」重新產生每人專屬的 8 位隨機獨立密碼（不會更改你目前登入的帳號密碼）。是否繼續？')) {
      return;
    }
    try {
      const res = await apiRequest('/api/admin/users/batch-reset-passwords', { method: 'POST', body: {} });
      showBatchCredentialsModal('全體教職員獨立密碼已產生', res.credentials || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  await loadStaff();
}

function openStaffFormModal(existing, onSaved) {
  const isEdit = Boolean(existing);
  openModal(isEdit ? '編輯教職員資料' : '新增教職員帳號', `
    <form id="staff-form">
      <div class="form-row">
        <div class="form-group">
          <label>用戶名稱 *</label>
          <input class="input" name="username" value="${escapeHtml(existing?.username || '')}" ${isEdit ? 'disabled' : 'required'} placeholder="例如：principal_chan / office_wong" />
        </div>
        <div class="form-group">
          <label>姓名 *</label>
          <input class="input" name="name" value="${escapeHtml(existing?.name || '')}" required placeholder="例如：陳校長 / 黃書記" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>角色分類 *</label>
          <select class="select" name="role" required>
            <option value="principal" ${existing?.role === 'principal' ? 'selected' : ''}>校長（完整管理權限）</option>
            <option value="office_staff" ${existing?.role === 'office_staff' ? 'selected' : ''}>校務處職員（完整管理權限）</option>
            <option value="teacher" ${!existing || existing?.role === 'teacher' ? 'selected' : ''}>授課老師（管理本人課程）</option>
            <option value="admin" ${existing?.role === 'admin' ? 'selected' : ''}>系統管理員（完整管理權限）</option>
          </select>
        </div>
        <div class="form-group">
          <label>部門／職銜</label>
          <input class="input" name="grade_class" value="${escapeHtml(existing?.grade_class || '')}" placeholder="例如：校長室 / 校務處 / 體育科組" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>聯絡電話</label>
          <input class="input" name="phone" value="${escapeHtml(existing?.phone || '')}" placeholder="選填" />
        </div>
        ${!isEdit ? `
          <div class="form-group">
            <label>初始密碼（留空自動產生獨立密碼）</label>
            <input class="input" name="password" placeholder="留空即自動產生 8 位隨機密碼" />
          </div>
        ` : ''}
      </div>
      <div class="modal-footer">
        <button type="submit" class="btn btn-primary">${isEdit ? '儲存變更' : '建立帳號並產生密碼'}</button>
      </div>
    </form>
  `, (close) => {
    document.getElementById('staff-form').onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target).entries());
      try {
        if (isEdit) {
          await apiRequest(`/api/admin/users/${existing.id}`, { method: 'PUT', body: data });
          showToast('教職員資料已更新', 'success');
          close();
          onSaved();
        } else {
          const res = await apiRequest('/api/admin/users', { method: 'POST', body: data });
          close();
          onSaved();
          showPasswordResultModal('教職員帳號建立成功', res.user.username, res.user.name, res.initialPassword);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function openStaffCsvModal(onImported) {
  const token = getToken();
  openModal('CSV 批次匯入教職員帳號', `
    <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:12px;">
      可先下載範本填寫校長、校務處職員及老師名單；「初始密碼」欄留空時，系統將自動為每位教職員產生獨立 8 位密碼並提供密碼表下載。
    </p>
    <div style="margin-bottom:12px;">
      <a class="btn btn-secondary btn-sm" href="/api/admin/users/import-template.csv?token=${encodeURIComponent(token)}" target="_blank">
        ⬇ 下載教職員匯入 CSV 範本
      </a>
    </div>
    <form id="staff-csv-form">
      <div class="form-group">
        <label>選擇 CSV 檔案</label>
        <input class="input" type="file" id="staff-csv-file" accept=".csv,text/csv" />
      </div>
      <div class="form-group">
        <label>或直接貼上 CSV 內容</label>
        <textarea class="textarea" id="staff-csv-text" rows="6" placeholder="用戶名稱,姓名,角色,部門／職銜,聯絡電話,初始密碼(留空自動產生)"></textarea>
      </div>
      <div class="modal-footer">
        <button type="submit" class="btn btn-primary">開始匯入並產生密碼表</button>
      </div>
    </form>
  `, (close) => {
    document.getElementById('staff-csv-file').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      document.getElementById('staff-csv-text').value = await file.text();
    };
    document.getElementById('staff-csv-form').onsubmit = async (e) => {
      e.preventDefault();
      const csvText = document.getElementById('staff-csv-text').value.trim();
      if (!csvText) {
        showToast('請先選擇 CSV 檔案或貼上內容', 'error');
        return;
      }
      try {
        const res = await apiRequest('/api/admin/users/import-csv', {
          method: 'POST',
          body: { csvText },
        });
        close();
        onImported();
        showBatchCredentialsModal('CSV 批次匯入完成', res.credentials || [], res.errors || []);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function openStudentsCsvModal(onImported) {
  const token = getToken();
  openModal('CSV 批次匯入全校學生名單（相容 WebSAMS）', `
    <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:12px;">
      可直接匯入從 WebSAMS 匯出的學生 CSV（支援欄位：班別、學號、學生姓名、家長聯絡電話）。登入帳號留空會自動以「班別+學號」（如 <code>1a01</code>）建立，密碼留空則自動產生 6 位獨立初始密碼。
    </p>
    <div style="margin-bottom:12px;">
      <a class="btn btn-secondary btn-sm" href="/api/admin/students/import-template.csv?token=${encodeURIComponent(token)}" target="_blank">
        ⬇ 下載學生名單 CSV 範本 (WebSAMS)
      </a>
    </div>
    <form id="stu-csv-form">
      <div class="form-group">
        <label>選擇學生名單 CSV 檔案</label>
        <input class="input" type="file" id="stu-csv-file" accept=".csv,text/csv" />
      </div>
      <div class="form-group">
        <label>或直接貼上 CSV 內容</label>
        <textarea class="textarea" id="stu-csv-text" rows="6" placeholder="班別,學號,學生姓名,登入帳號(留空自動產生),家長聯絡電話,初始密碼(留空自動產生)"></textarea>
      </div>
      <div class="modal-footer">
        <button type="submit" class="btn btn-primary">開始匯入學生並產生密碼表</button>
      </div>
    </form>
  `, (close) => {
    document.getElementById('stu-csv-file').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      document.getElementById('stu-csv-text').value = await file.text();
    };
    document.getElementById('stu-csv-form').onsubmit = async (e) => {
      e.preventDefault();
      const csvText = document.getElementById('stu-csv-text').value.trim();
      if (!csvText) {
        showToast('請先選擇 CSV 檔案或貼上學生名單', 'error');
        return;
      }
      try {
        const res = await apiRequest('/api/admin/students/import-csv', {
          method: 'POST',
          body: { csvText },
        });
        close();
        onImported();
        showBatchCredentialsModal('全校學生匯入完成', res.credentials || [], res.errors || []);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function openResetDataModal(onDone) {
  openModal('清除模擬資料／開新學期', `
    <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:14px;">
      請選擇清理模式（操作不可復原，建議執行前先到「統計與匯出」備份 CSV）：
    </p>
    <div style="display:flex; flex-direction:column; gap:12px;">
      <div class="card" style="padding:14px; border-left:4px solid var(--danger);">
        <strong style="display:block; margin-bottom:4px;">模式一：清除 700 筆模擬示範資料（正式啟用前必做）</strong>
        <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">
          清除全部示範課程、報名、考勤、跟進、700 名模擬學生及預設示範老師；<strong>保留你的管理員帳號及你自行建立的校長／校務處／老師帳號</strong>。
        </div>
        <button type="button" class="btn btn-danger btn-sm" id="btn-do-demo-cleanup">確認清除所有模擬示範資料</button>
      </div>
      <div class="card" style="padding:14px; border-left:4px solid var(--warning);">
        <strong style="display:block; margin-bottom:4px;">模式二：開啟新學期（清空舊課程與報名）</strong>
        <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">
          清空上學期的課程、報名、考勤與跟進紀錄；<strong>完整保留所有教職員與學生帳號</strong>，方便下學期直接開班。
        </div>
        <button type="button" class="btn btn-warning btn-sm" id="btn-do-new-term">確認清空舊學期資料</button>
      </div>
    </div>
  `, (close) => {
    const runReset = async (mode, confirmMsg) => {
      if (!confirm(confirmMsg)) return;
      try {
        const res = await apiRequest('/api/admin/system/reset-data', { method: 'POST', body: { mode } });
        showToast(res.message || '清理完成！', 'success');
        close();
        onDone();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('btn-do-demo-cleanup').onclick = () =>
      runReset('demo_cleanup', '確定要清除全部 700 筆模擬學生、模擬課程、報名、考勤及預設示範老師嗎？（此操作無法復原，但會保留你的管理員與自建教職員帳號）');
    document.getElementById('btn-do-new-term').onclick = () =>
      runReset('new_term', '確定要清空上學期全部課程、報名與考勤紀錄以開啟新學期嗎？（所有老師與學生帳號將會保留）');
  });
}

async function renderLoginLogsTab(subEl) {
  const token = getToken();
  subEl.innerHTML = `
    <div class="kpi-grid" id="logs-kpi-grid"></div>

    <div class="toolbar" style="justify-content:space-between; flex-wrap:wrap; gap:10px;">
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <input class="input" id="logs-search" placeholder="搜尋姓名、帳號或 IP..." style="max-width:220px;" />
        <select class="select" id="logs-role-filter" style="max-width:160px;">
          <option value="all">全部角色</option>
          <option value="principal">校長</option>
          <option value="office_staff">校務處職員</option>
          <option value="teacher">授課老師</option>
          <option value="admin">系統管理員</option>
          <option value="student">學生／家長</option>
        </select>
        <select class="select" id="logs-status-filter" style="max-width:140px;">
          <option value="all">全部結果</option>
          <option value="success">登入成功</option>
          <option value="failed">登入失敗</option>
        </select>
      </div>
      <div style="display:flex; gap:8px;">
        <button class="btn btn-secondary btn-sm" id="btn-refresh-logs">重新整理</button>
        <a class="btn btn-primary btn-sm" href="/api/exports/login-logs.csv?token=${encodeURIComponent(token)}" target="_blank">⬇ 匯出登入紀錄 CSV</a>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap" id="logs-table-wrap"></div>
    </div>
  `;

  async function loadLogs() {
    const role = document.getElementById('logs-role-filter').value;
    const status = document.getElementById('logs-status-filter').value;
    const q = document.getElementById('logs-search').value.trim();
    const params = new URLSearchParams();
    if (role !== 'all') params.set('role', role);
    if (status !== 'all') params.set('status', status);
    if (q) params.set('q', q);

    const { logs, summary } = await apiRequest(`/api/admin/login-logs?${params.toString()}`);

    document.getElementById('logs-kpi-grid').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">今日成功登入次數</div>
        <div class="kpi-value" style="color:var(--primary);">${summary.todayLogins}</div>
        <div class="kpi-sub">今日共有 ${summary.uniqueUsersToday} 位獨立用戶登入</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">今日活躍人數</div>
        <div class="kpi-value" style="color:var(--success);">${summary.uniqueUsersToday}</div>
        <div class="kpi-sub">不重複帳號統計</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">累計成功登入</div>
        <div class="kpi-value">${summary.totalLogins}</div>
        <div class="kpi-sub">系統歷史總登入次數</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">異常／失敗登入次數</div>
        <div class="kpi-value" style="color:${summary.failedLogins > 0 ? 'var(--danger)' : 'var(--text-muted)'};">${summary.failedLogins}</div>
        <div class="kpi-sub">包含密碼錯誤或停用帳號嘗試</div>
      </div>
    `;

    const wrap = document.getElementById('logs-table-wrap');
    if (!logs.length) {
      wrap.innerHTML = '<div class="empty-state">暫無登入紀錄</div>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>登入時間</th>
            <th>用戶</th>
            <th>角色</th>
            <th>結果</th>
            <th>說明</th>
            <th>IP 位址</th>
            <th>裝置／瀏覽器</th>
          </tr>
        </thead>
        <tbody>
          ${logs.map((l) => `
            <tr>
              <td style="white-space:nowrap; font-size:12.5px;">${escapeHtml(l.created_at)}</td>
              <td>
                <strong>${escapeHtml(l.user_name || '-')}</strong>
                <div style="font-size:12px; color:var(--text-muted);"><code>${escapeHtml(l.username)}</code></div>
              </td>
              <td>${l.role ? `<span class="role-tag role-${l.role}">${escapeHtml(ROLE_LABELS[l.role] || l.role)}</span>` : '-'}</td>
              <td>
                <span class="pill ${l.status === 'success' ? 'pill-approved' : 'pill-rejected'}">
                  ${l.status === 'success' ? '成功' : '失敗'}
                </span>
              </td>
              <td style="font-size:12.5px;">${escapeHtml(l.reason || '-')}</td>
              <td style="font-size:12px; font-family:monospace;">${escapeHtml(l.ip_address || '-')}</td>
              <td style="font-size:11.5px; color:var(--text-muted); max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(l.user_agent || '')}">
                ${escapeHtml(l.user_agent || '-')}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  document.getElementById('logs-role-filter').onchange = loadLogs;
  document.getElementById('logs-status-filter').onchange = loadLogs;
  document.getElementById('logs-search').oninput = loadLogs;
  document.getElementById('btn-refresh-logs').onclick = loadLogs;

  await loadLogs();
}

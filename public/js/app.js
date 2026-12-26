import { apiRequest, getToken, setToken, showToast, escapeHtml, ROLE_LABELS, isAdminRole, isStaffRole } from './api.js';
import { renderActivitiesView } from './views/activities.js';
import { renderRegistrationsView } from './views/registrations.js';
import { renderStudentsOverviewView } from './views/students.js';
import { renderAttendanceView } from './views/attendance.js';
import { renderFollowupsView } from './views/followups.js';
import { renderReportsView } from './views/reports.js';
import { renderUsersView } from './views/users.js';

const state = {
  user: null,
  unreadNotifications: 0,
  activeTab: 'activities',
};

const appEl = document.getElementById('app');

async function bootstrap() {
  if (getToken()) {
    try {
      const data = await apiRequest('/api/auth/me');
      state.user = data.user;
      state.unreadNotifications = data.unreadNotifications || 0;
      return renderShell();
    } catch {
      setToken('');
    }
  }
  renderAuthPage();
}

async function renderAuthPage(mode = 'login') {
  let demoAccounts = [];
  try {
    const res = await apiRequest('/api/auth/demo-accounts');
    demoAccounts = res.accounts || [];
  } catch {}

  appEl.innerHTML = `
    <div class="auth-page">
      <div class="auth-container">
        <div class="auth-hero">
          <div>
            <div class="auth-brand">
              <div class="auth-brand-badge">校</div>
              <span>校活通 · 活動課程管理平台</span>
            </div>
            <h1>讓學校活動報名、撞堂偵測、候補審核與課後考勤更高效</h1>
            <p>支援教務處管理員、帶隊授課老師、學生及家長三端協同，電腦與手機瀏覽器均可流暢使用。</p>
            <ul class="auth-feature-list">
              <li>✓ 自動偵測學生報讀課程時間衝突（撞堂警示與清單）</li>
              <li>✓ 名額上限控制、滿額自動候補及空缺自動遞補</li>
              <li>✓ 課次一鍵點名簽到、學生線上請假與出席率統計</li>
              <li>✓ 課後跟進工作紀錄 ＆ 一鍵匯出 Excel 相容 CSV 報表</li>
            </ul>
          </div>
          <div style="font-size:12px; opacity:0.8; margin-top:24px;">
            本地 SQLite 資料持久化 · 示範帳號預設密碼：123456
          </div>
        </div>

        <div class="auth-panel">
          <div class="auth-tabs">
            <button class="auth-tab ${mode === 'login' ? 'active' : ''}" id="tab-login">帳號登入</button>
            <button class="auth-tab ${mode === 'register' ? 'active' : ''}" id="tab-register">學生／家長註冊</button>
          </div>

          ${mode === 'login' ? `
            <form id="login-form">
              <div class="form-group">
                <label>用戶名稱</label>
                <input class="input" name="username" placeholder="例如：admin / teacher_lin / student_li" required />
              </div>
              <div class="form-group">
                <label>密碼</label>
                <input class="input" type="password" name="password" value="123456" required />
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%; margin-top:4px;">登入系統</button>
            </form>
          ` : `
            <form id="register-form">
              <div class="form-row">
                <div class="form-group">
                  <label>登入帳號 *</label>
                  <input class="input" name="username" placeholder="英文／數字，如 student_chen" required />
                </div>
                <div class="form-group">
                  <label>設定密碼 *</label>
                  <input class="input" type="password" name="password" placeholder="至少 4 個字元" required />
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label>學生姓名 *</label>
                  <input class="input" name="name" placeholder="例如：陳小宇" required />
                </div>
                <div class="form-group">
                  <label>年級班別</label>
                  <input class="input" name="grade_class" placeholder="例如：四年級(2)班" />
                </div>
              </div>
              <div class="form-group">
                <label>家長聯絡電話</label>
                <input class="input" name="phone" placeholder="例如：13900001234" />
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%;">註冊並進入系統</button>
            </form>
          `}

          ${demoAccounts.length ? `
            <div class="demo-box">
              <div class="demo-box-title">快捷體驗（點擊以下示範角色一鍵登入）：</div>
              <div class="demo-grid">
                ${demoAccounts.slice(0, 6).map((acc) => `
                  <button type="button" class="demo-btn" data-demo-user="${escapeHtml(acc.username)}">
                    <strong>${escapeHtml(acc.name)}</strong>
                    <span style="color:var(--text-muted);">${ROLE_LABELS[acc.role]} · ${escapeHtml(acc.grade_class)}</span>
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;

  document.getElementById('tab-login').onclick = () => renderAuthPage('login');
  document.getElementById('tab-register').onclick = () => renderAuthPage('register');

  if (mode === 'login') {
    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await doLogin(fd.get('username'), fd.get('password'));
    };
  } else {
    document.getElementById('register-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await apiRequest('/api/auth/register', {
          method: 'POST',
          body: Object.fromEntries(fd.entries()),
        });
        setToken(res.token);
        state.user = res.user;
        state.unreadNotifications = 0;
        state.activeTab = 'activities';
        showToast(`歡迎加入，${res.user.name}！`, 'success');
        renderShell();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  document.querySelectorAll('[data-demo-user]').forEach((btn) => {
    btn.onclick = () => doLogin(btn.dataset.demoUser, '123456');
  });
}

async function doLogin(username, password) {
  try {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    setToken(res.token);
    const me = await apiRequest('/api/auth/me');
    state.user = me.user;
    state.unreadNotifications = me.unreadNotifications || 0;
    state.activeTab = 'activities';
    showToast(`已登入：${me.user.name}`, 'success');
    renderShell();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function getTabsForRole(role) {
  const isStaff = isStaffRole(role);
  const isAdmin = isAdminRole(role);
  const tabs = [
    { id: 'activities', label: '活動課程' },
    { id: 'registrations', label: isStaff ? '報名與撞堂' : '我的報名' },
  ];
  if (isStaff) {
    tabs.push({ id: 'students', label: '學生報讀總覽' });
  }
  tabs.push(
    { id: 'attendance', label: isStaff ? '簽到考勤' : '考勤與請假' },
    { id: 'followups', label: '跟進與通知', badge: state.unreadNotifications }
  );
  if (isStaff) {
    tabs.push({ id: 'reports', label: '統計與匯出' });
  }
  if (isAdmin) {
    tabs.push({ id: 'users', label: '帳號與登入紀錄' });
  }
  return tabs;
}

async function refreshHeader() {
  try {
    const me = await apiRequest('/api/auth/me');
    state.user = me.user;
    state.unreadNotifications = me.unreadNotifications || 0;
    const badgeEl = document.getElementById('nav-notif-badge');
    if (badgeEl) {
      badgeEl.textContent = state.unreadNotifications > 0 ? String(state.unreadNotifications) : '';
      badgeEl.style.display = state.unreadNotifications > 0 ? 'inline-block' : 'none';
    }
  } catch {}
}

async function renderShell() {
  const { user } = state;
  const tabs = getTabsForRole(user.role);
  if (!tabs.some((t) => t.id === state.activeTab)) {
    state.activeTab = 'activities';
  }

  appEl.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <div class="logo">
            <div class="logo-icon">校</div>
            <span>校活通</span>
          </div>
          <nav class="nav-links">
            ${tabs.map((t) => `
              <button class="nav-btn ${state.activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">
                <span>${t.label}</span>
                ${t.id === 'followups'
                  ? `<span id="nav-notif-badge" class="badge-dot" style="display:${t.badge > 0 ? 'inline-block' : 'none'}">${t.badge || ''}</span>`
                  : ''}
              </button>
            `).join('')}
          </nav>
        </div>

        <div class="topbar-right">
          <div class="user-chip">
            <span class="role-tag role-${user.role}">${ROLE_LABELS[user.role]}</span>
            <strong>${escapeHtml(user.name)}</strong>
          </div>
          <button class="btn btn-secondary btn-sm" id="btn-logout">切換帳號</button>
        </div>
      </header>

      <main class="main-content" id="view-root"></main>
    </div>
  `;

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      state.activeTab = btn.dataset.tab;
      renderShell();
    };
  });

  document.getElementById('btn-logout').onclick = async () => {
    try { await apiRequest('/api/auth/logout', { method: 'POST' }); } catch {}
    setToken('');
    state.user = null;
    renderAuthPage('login');
  };

  const viewRoot = document.getElementById('view-root');
  const ctx = { user: state.user, refreshHeader };

  try {
    if (state.activeTab === 'activities') await renderActivitiesView(viewRoot, ctx);
    else if (state.activeTab === 'registrations') await renderRegistrationsView(viewRoot, ctx);
    else if (state.activeTab === 'students') await renderStudentsOverviewView(viewRoot, ctx);
    else if (state.activeTab === 'attendance') await renderAttendanceView(viewRoot, ctx);
    else if (state.activeTab === 'followups') await renderFollowupsView(viewRoot, ctx);
    else if (state.activeTab === 'reports') await renderReportsView(viewRoot, ctx);
    else if (state.activeTab === 'users') await renderUsersView(viewRoot, ctx);
  } catch (err) {
    if (err.status === 401) {
      setToken('');
      state.user = null;
      showToast('登入狀態已失效，請重新登入', 'error');
      return renderAuthPage('login');
    }
    viewRoot.innerHTML = `<div class="card empty-state">載入失敗：${escapeHtml(err.message)}</div>`;
  }
}

bootstrap();

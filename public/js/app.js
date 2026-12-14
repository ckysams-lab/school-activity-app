import { apiRequest, getToken, setToken, showToast, escapeHtml, ROLE_LABELS } from './api.js';
import { renderActivitiesView } from './views/activities.js';
import { renderRegistrationsView } from './views/registrations.js';
import { renderAttendanceView } from './views/attendance.js';
import { renderFollowupsView } from './views/followups.js';
import { renderReportsView } from './views/reports.js';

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
              <span>校活通 · 活动课程管理平台</span>
            </div>
            <h1>让学校活动报名、候补审核与课后考勤跟进更高效</h1>
            <p>支持教务处管理员、带队授课老师、学生与家长三端协同，电脑与手机浏览器均可流畅访问。</p>
            <ul class="auth-feature-list">
              <li>✓ 名额上限控制、满额自动候补与空缺自动递补</li>
              <li>✓ 老师在线审批报名，状态变更自动站内通知</li>
              <li>✓ 课次一键点名签到、学生在线请假与出勤率统计</li>
              <li>✓ 课后跟进工作记录 & 一键导出 Excel 兼容 CSV 报表</li>
            </ul>
          </div>
          <div style="font-size:12px; opacity:0.8; margin-top:24px;">
            本地 SQLite 数据持久化 · 演示账号默认密码：123456
          </div>
        </div>

        <div class="auth-panel">
          <div class="auth-tabs">
            <button class="auth-tab ${mode === 'login' ? 'active' : ''}" id="tab-login">账号登录</button>
            <button class="auth-tab ${mode === 'register' ? 'active' : ''}" id="tab-register">学生/家长注册</button>
          </div>

          ${mode === 'login' ? `
            <form id="login-form">
              <div class="form-group">
                <label>用户名</label>
                <input class="input" name="username" placeholder="例如：admin / teacher_lin / student_li" required />
              </div>
              <div class="form-group">
                <label>密码</label>
                <input class="input" type="password" name="password" value="123456" required />
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%; margin-top:4px;">登录系统</button>
            </form>
          ` : `
            <form id="register-form">
              <div class="form-row">
                <div class="form-group">
                  <label>登录账号 *</label>
                  <input class="input" name="username" placeholder="英文/数字，如 student_chen" required />
                </div>
                <div class="form-group">
                  <label>设置密码 *</label>
                  <input class="input" type="password" name="password" placeholder="至少4位" required />
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label>学生姓名 *</label>
                  <input class="input" name="name" placeholder="例如：陈小宇" required />
                </div>
                <div class="form-group">
                  <label>年级班级</label>
                  <input class="input" name="grade_class" placeholder="例如：四年级(2)班" />
                </div>
              </div>
              <div class="form-group">
                <label>家长联系电话</label>
                <input class="input" name="phone" placeholder="例如：13900001234" />
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%;">注册并进入系统</button>
            </form>
          `}

          ${demoAccounts.length ? `
            <div class="demo-box">
              <div class="demo-box-title">快捷体验（点击以下演示角色一键登录）：</div>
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
        showToast(`欢迎加入，${res.user.name}！`, 'success');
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
    showToast(`已登录：${me.user.name}`, 'success');
    renderShell();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function getTabsForRole(role) {
  const isStaff = role === 'admin' || role === 'teacher';
  const tabs = [
    { id: 'activities', label: '活动课程' },
    { id: 'registrations', label: isStaff ? '报名与候补' : '我的报名' },
    { id: 'attendance', label: isStaff ? '签到考勤' : '考勤与请假' },
    { id: 'followups', label: '跟进与通知', badge: state.unreadNotifications },
  ];
  if (isStaff) {
    tabs.push({ id: 'reports', label: '统计与导出' });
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
          <button class="btn btn-secondary btn-sm" id="btn-logout">切换账号</button>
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
    else if (state.activeTab === 'attendance') await renderAttendanceView(viewRoot, ctx);
    else if (state.activeTab === 'followups') await renderFollowupsView(viewRoot, ctx);
    else if (state.activeTab === 'reports') await renderReportsView(viewRoot, ctx);
  } catch (err) {
    viewRoot.innerHTML = `<div class="card empty-state">加载失败：${escapeHtml(err.message)}</div>`;
  }
}

bootstrap();

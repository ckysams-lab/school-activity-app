import { apiRequest, getToken, escapeHtml } from '../api.js';

export async function renderReportsView(container) {
  const { kpis, activityBreakdown } = await apiRequest('/api/reports/overview');
  const token = encodeURIComponent(getToken());

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>数据统计与报表导出</h2>
        <div class="page-subtitle">全局查看各活动课程的录取率、候补积压、出勤统计，并支持一键导出 Excel 兼容 CSV 报表</div>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <a class="btn btn-primary" href="/api/exports/registrations.csv?token=${token}" download>导出报名名单 (CSV)</a>
        <a class="btn btn-secondary" href="/api/exports/attendance.csv?token=${token}" download>导出考勤记录 (CSV)</a>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">活动课程总数</div>
        <div class="kpi-value">${kpis.totalActivities}</div>
        <div class="kpi-sub">开放报名中 ${kpis.openActivities} 门</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">已录取学生人次</div>
        <div class="kpi-value" style="color:var(--success);">${kpis.approvedCount}</div>
        <div class="kpi-sub">待审核 ${kpis.pendingCount} · 候补 ${kpis.waitlistedCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">整体平均出勤率</div>
        <div class="kpi-value" style="color:var(--primary);">${kpis.overallAttendanceRate}%</div>
        <div class="kpi-sub">含正常出勤与迟到</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">待处理后续跟进</div>
        <div class="kpi-value" style="color:var(--warning);">${kpis.openFollowups}</div>
        <div class="kpi-sub">课堂任务 / 提醒 / 沟通</div>
      </div>
    </div>

    <div class="card">
      <h3 style="font-size:16px; margin-bottom:14px;">各活动课程运行明细</h3>
      <div class="table-wrap">
        ${activityBreakdown.length ? `
          <table>
            <thead>
              <tr>
                <th>活动课程</th>
                <th>类别</th>
                <th>负责老师</th>
                <th>录取 / 名额</th>
                <th>待审 / 候补</th>
                <th>已排课次</th>
                <th>平均出勤率</th>
                <th>单项导出</th>
              </tr>
            </thead>
            <tbody>
              ${activityBreakdown.map((a) => `
                <tr>
                  <td><strong>${escapeHtml(a.title)}</strong></td>
                  <td><span class="pill pill-category">${escapeHtml(a.category)}</span></td>
                  <td>${escapeHtml(a.teacher_name)}</td>
                  <td><strong>${a.approved_count}</strong> / ${a.capacity}</td>
                  <td>${a.pending_count} / ${a.waitlisted_count}</td>
                  <td>${a.session_count} 节</td>
                  <td>
                    <span class="pill ${a.attendance_rate === null ? 'pill-default' : a.attendance_rate >= 80 ? 'pill-approved' : 'pill-absent'}">
                      ${a.attendance_rate === null ? '暂无点名' : `${a.attendance_rate}%`}
                    </span>
                  </td>
                  <td style="white-space:nowrap;">
                    <a class="btn btn-secondary btn-sm" href="/api/exports/registrations.csv?activity_id=${a.id}&token=${token}" download>名单</a>
                    <a class="btn btn-secondary btn-sm" href="/api/exports/attendance.csv?activity_id=${a.id}&token=${token}" download>考勤</a>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : `<div class="empty-state">暂无课程统计数据</div>`}
      </div>
    </div>
  `;
}

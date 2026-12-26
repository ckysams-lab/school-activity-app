import { apiRequest, getToken, escapeHtml, REG_STATUS_LABELS } from '../api.js';

export async function renderReportsView(container) {
  const { kpis, activityBreakdown, clashPairs } = await apiRequest('/api/reports/overview');
  const token = encodeURIComponent(getToken());

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>數據統計、撞堂總覽與報表匯出</h2>
        <div class="page-subtitle">全局查看各活動課程的錄取率、候補積壓、學生撞堂衝突及出席統計，並支援一鍵匯出 Excel 相容 CSV 報表</div>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <a class="btn btn-primary" href="/api/exports/class-roster.csv?token=${token}" download>按班別匯出錄取總表 (CSV)</a>
        <a class="btn btn-secondary" href="/api/exports/registrations.csv?token=${token}" download>匯出報名名單 (CSV)</a>
        <a class="btn btn-secondary" href="/api/exports/attendance.csv?token=${token}" download>匯出考勤紀錄 (CSV)</a>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">活動課程總數</div>
        <div class="kpi-value">${kpis.totalActivities}</div>
        <div class="kpi-sub">開放報名中 ${kpis.openActivities} 門</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">已錄取學生人次</div>
        <div class="kpi-value" style="color:var(--success);">${kpis.approvedCount}</div>
        <div class="kpi-sub">待審核 ${kpis.pendingCount} · 候補 ${kpis.waitlistedCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">偵測到撞堂衝突</div>
        <div class="kpi-value" style="color:${kpis.clashCount > 0 ? 'var(--danger)' : 'var(--success)'};">${kpis.clashCount}</div>
        <div class="kpi-sub">${kpis.clashCount > 0 ? '請前往「報名與撞堂」跟進' : '目前無時間衝突'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">整體平均出席率</div>
        <div class="kpi-value" style="color:var(--primary);">${kpis.overallAttendanceRate}%</div>
        <div class="kpi-sub">含正常出席與遲到</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">待處理後續跟進</div>
        <div class="kpi-value" style="color:var(--warning);">${kpis.openFollowups}</div>
        <div class="kpi-sub">課堂任務／提醒／聯絡</div>
      </div>
    </div>

    ${clashPairs?.length ? `
      <div class="clash-alert-box">
        <div class="clash-alert-title">⚠ 學生課程撞堂衝突明細（共 ${clashPairs.length} 組）</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>學生姓名</th>
                <th>年級班別</th>
                <th>衝突時段</th>
                <th>課程 A</th>
                <th>課程 B</th>
              </tr>
            </thead>
            <tbody>
              ${clashPairs.slice(0, 20).map((c) => `
                <tr>
                  <td><strong>${escapeHtml(c.student_name)}</strong></td>
                  <td>${escapeHtml(c.grade_class)}</td>
                  <td><span class="pill pill-clash">${escapeHtml(c.weekday_label || '時間重疊')}</span></td>
                  <td>${escapeHtml(c.class_a.title)}（${escapeHtml(c.class_a.schedule_text)} · ${REG_STATUS_LABELS[c.class_a.status]}）</td>
                  <td>${escapeHtml(c.class_b.title)}（${escapeHtml(c.class_b.schedule_text)} · ${REG_STATUS_LABELS[c.class_b.status]}）</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          ${clashPairs.length > 20 ? `<div style="font-size:12.5px; color:#991b1b; margin-top:8px;">此處預覽前 20 組衝突（全校共 ${clashPairs.length} 組），請前往「報名與撞堂」篩選處理或匯出 CSV。</div>` : ''}
        </div>
      </div>
    ` : ''}

    <div class="card">
      <h3 style="font-size:16px; margin-bottom:14px;">各活動課程運行明細</h3>
      <div class="table-wrap">
        ${activityBreakdown.length ? `
          <table>
            <thead>
              <tr>
                <th>活動課程</th>
                <th>上課時段</th>
                <th>負責老師</th>
                <th>錄取／名額</th>
                <th>待審／候補</th>
                <th>已排課次</th>
                <th>平均出席率</th>
                <th>單項匯出</th>
              </tr>
            </thead>
            <tbody>
              ${activityBreakdown.map((a) => `
                <tr>
                  <td>
                    <strong>${escapeHtml(a.title)}</strong>
                    <div><span class="pill pill-category">${escapeHtml(a.category)}</span></div>
                  </td>
                  <td style="font-size:12.5px;">${escapeHtml(a.schedule_text || '-')}</td>
                  <td>${escapeHtml(a.teacher_name)}</td>
                  <td><strong>${a.approved_count}</strong> / ${a.capacity}</td>
                  <td>${a.pending_count} / ${a.waitlisted_count}</td>
                  <td>${a.session_count} 節</td>
                  <td>
                    <span class="pill ${a.attendance_rate === null ? 'pill-default' : a.attendance_rate >= 80 ? 'pill-approved' : 'pill-absent'}">
                      ${a.attendance_rate === null ? '暫無點名' : `${a.attendance_rate}%`}
                    </span>
                  </td>
                  <td style="white-space:nowrap;">
                    <a class="btn btn-secondary btn-sm" href="/api/exports/registrations.csv?activity_id=${a.id}&token=${token}" download>名單</a>
                    <a class="btn btn-secondary btn-sm" href="/api/exports/attendance.csv?activity_id=${a.id}&token=${token}" download>考勤</a>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : `<div class="empty-state">暫無課程統計數據</div>`}
      </div>
    </div>
  `;
}

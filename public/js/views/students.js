import { apiRequest, showToast, escapeHtml, REG_STATUS_LABELS, WEEKDAY_OPTIONS } from '../api.js';

export async function renderStudentsOverviewView(container, ctx) {
  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>學生報讀總覽（公平分配監察）</h2>
        <div class="page-subtitle">
          以「每位學生」為視角追蹤其全部報讀與錄取進度，即時識別「報讀多班卻 0 錄取」及「同時錄取多班」的學生，避免名額分配不均
        </div>
      </div>
    </div>

    <div class="kpi-grid" id="stu-kpi-grid"></div>

    <div class="toolbar">
      <input class="input" id="stu-search" placeholder="搜尋學生姓名或年級班別..." style="max-width: 240px;" />
      <select class="select" id="stu-filter-fairness" style="max-width: 220px;">
        <option value="all">全部報讀學生</option>
        <option value="zero_approved">🌟 零錄取優先關顧（0 錄取）</option>
        <option value="multi_approved">⚖ 多班錄取（已錄 2 班以上）</option>
        <option value="has_pending">尚有待審核／候補申請</option>
      </select>
      <select class="select" id="stu-filter-weekday" style="max-width: 170px;">
        <option value="all">全部上課星期</option>
        <option value="6">逢星期六（重點檢視）</option>
        ${WEEKDAY_OPTIONS.filter((w) => w.value !== 6).map((w) => `<option value="${w.value}">逢${w.label}</option>`).join('')}
      </select>
    </div>

    <div id="stu-overview-list" style="display:flex; flex-direction:column; gap:14px;"></div>
  `;

  async function loadOverview() {
    const q = document.getElementById('stu-search').value.trim();
    const filter = document.getElementById('stu-filter-fairness').value;
    const weekday = document.getElementById('stu-filter-weekday').value;

    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (filter !== 'all') params.set('filter', filter);
    if (weekday !== 'all') params.set('weekday', weekday);

    const { summary, students } = await apiRequest(`/api/registrations/student-overview?${params.toString()}`);

    document.getElementById('stu-kpi-grid').innerHTML = `
      <div class="kpi-card" style="${summary.zeroApprovedStudents > 0 ? 'border-left:4px solid var(--danger);' : ''}">
        <div class="kpi-label">零錄取風險學生（0 錄取）</div>
        <div class="kpi-value" style="color:${summary.zeroApprovedStudents > 0 ? 'var(--danger)' : 'var(--success)'};">${summary.zeroApprovedStudents}</div>
        <div class="kpi-sub">${summary.zeroApprovedStudents > 0 ? '已報名但尚未獲任何錄取，建議優先處理' : '所有已報名學生均至少錄取 1 班'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">多班錄取學生（≥ 2 班）</div>
        <div class="kpi-value" style="color:var(--purple);">${summary.multiApprovedStudents}</div>
        <div class="kpi-sub">可檢視是否需平衡名額予零錄取同學</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">報讀學生總人數</div>
        <div class="kpi-value">${summary.totalStudents}</div>
        <div class="kpi-sub">${weekday === 'all' ? '全學期所有星期' : `僅統計逢${WEEKDAY_OPTIONS.find((w) => String(w.value) === weekday)?.label || ''}`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">人均已錄取課程數</div>
        <div class="kpi-value" style="color:var(--primary);">${summary.avgApproved}</div>
        <div class="kpi-sub">衡量全體名額分配均衡度</div>
      </div>
    `;

    const listEl = document.getElementById('stu-overview-list');
    if (!students.length) {
      listEl.innerHTML = `<div class="card empty-state">此篩選條件下暫無學生報讀資料</div>`;
      return;
    }

    let visibleLimit = 30;

    function renderStudentCards() {
      const slice = students.slice(0, visibleLimit);
      listEl.innerHTML = slice.map((st) => {
      const isZero = st.fairness_flag === 'zero_approved';
      const isMulti = st.fairness_flag === 'multi_approved';
      const borderStyle = isZero
        ? 'border-left: 4px solid var(--danger);'
        : isMulti
        ? 'border-left: 4px solid var(--purple);'
        : 'border-left: 4px solid var(--success);';

      return `
        <div class="card" style="${borderStyle}">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong style="font-size:17px;">${escapeHtml(st.student_name)}</strong>
                <span style="font-size:13px; color:var(--text-muted);">${escapeHtml(st.grade_class)} · ${escapeHtml(st.parent_contact || '無聯絡方式')}</span>
                ${isZero
                  ? `<span class="pill pill-clash">🌟 0 錄取優先關顧（共報 ${st.total_applied} 班全未錄取）</span>`
                  : isMulti
                  ? `<span class="pill pill-waitlisted">⚖ 已錄取 ${st.approved_count} 班</span>`
                  : `<span class="pill pill-approved">✓ 已錄取 ${st.approved_count} 班</span>`}
              </div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; font-size:12px;">
              <span class="pill pill-default">總報名 ${st.total_applied}</span>
              <span class="pill pill-approved">已錄取 ${st.approved_count}</span>
              ${st.pending_count ? `<span class="pill pill-pending">待審核 ${st.pending_count}</span>` : ''}
              ${st.waitlisted_count ? `<span class="pill pill-waitlisted">候補中 ${st.waitlisted_count}</span>` : ''}
              ${st.rejected_count ? `<span class="pill pill-rejected">未通過 ${st.rejected_count}</span>` : ''}
            </div>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>志願</th>
                  <th>報讀活動課程</th>
                  <th>上課時段與老師</th>
                  <th>目前進度與撞堂</th>
                  <th>快捷調配</th>
                </tr>
              </thead>
              <tbody>
                ${st.applications.map((app) => {
                  let ops = '';
                  if (app.can_review) {
                    if (app.status === 'pending' || app.status === 'waitlisted' || app.status === 'rejected') {
                      const approveLabel = isZero && app.in_reserved_zone
                        ? `🌟 動用預留位錄取（餘 ${app.reserved_remaining}）`
                        : '通過錄取';
                      ops += `<button class="btn ${isZero && app.in_reserved_zone ? 'btn-warning' : 'btn-success'} btn-sm" data-quick-approve="${app.registration_id}">${approveLabel}</button> `;
                    }
                    if (app.status === 'pending' || app.status === 'waitlisted') {
                      ops += `<button class="btn btn-danger btn-sm" data-quick-reject="${app.registration_id}">駁回</button>`;
                    }
                    if (app.status === 'approved') {
                      ops += `<button class="btn btn-secondary btn-sm" data-quick-cancel="${app.registration_id}">釋放名額</button>`;
                    }
                  }
                  return `
                    <tr>
                      <td><span class="pill pill-category">第 ${app.priority_rank} 志願</span></td>
                      <td><strong>${escapeHtml(app.activity_title)}</strong></td>
                      <td style="font-size:12.5px;">${escapeHtml(app.schedule_text || '-')} · ${escapeHtml(app.teacher_name)}</td>
                      <td>
                        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                          <span class="pill pill-${app.status}">${REG_STATUS_LABELS[app.status]}</span>
                          ${app.clashes?.length ? `<span class="pill pill-clash">⚠ 撞堂</span>` : ''}
                        </div>
                      </td>
                      <td style="white-space:nowrap;">${ops || '<span style="color:var(--text-muted); font-size:12px;">他班課程</span>'}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
      }).join('') + (students.length > visibleLimit ? `
        <div style="text-align:center; padding:8px 0;">
          <button class="btn btn-secondary" id="btn-more-students">
            載入更多學生（目前顯示 ${slice.length} / 共 ${students.length} 位）
          </button>
        </div>
      ` : '');

      if (document.getElementById('btn-more-students')) {
        document.getElementById('btn-more-students').onclick = () => {
          visibleLimit += 40;
          renderStudentCards();
        };
      }

      wireStudentActions();
    }

    function wireStudentActions() {

    listEl.querySelectorAll('[data-quick-approve]').forEach((btn) => {
      btn.onclick = async () => {
        const regId = btn.dataset.quickApprove;
        try {
          const res = await apiRequest(`/api/registrations/${regId}/review`, {
            method: 'POST',
            body: { action: 'approve', review_comment: '經公平分配總覽優先審核通過' },
          });
          showToast(
            res.usedReservedSpot ? '已動用「零錄取彈性預留名額」錄取並通知學生／家長！' : '已通過錄取並通知學生／家長！',
            'success'
          );
          await ctx.refreshHeader();
          loadOverview();
        } catch (err) {
          if (err.data?.code === 'RESERVED_SPOT_ONLY') {
            if (confirm(`${err.message}\n\n是否仍要特批動用彈性預留名額？`)) {
              try {
                await apiRequest(`/api/registrations/${regId}/review`, {
                  method: 'POST',
                  body: { action: 'approve', review_comment: '教務特批動用彈性預留名額', use_reserved: true },
                });
                showToast('已特批動用預留位通過錄取', 'success');
                await ctx.refreshHeader();
                loadOverview();
              } catch (e2) {
                showToast(e2.message, 'error');
              }
            }
            return;
          }
          if (err.data?.code === 'APPROVED_CLASH') {
            if (confirm(`${err.message}\n\n是否仍要強制通過此課程？`)) {
              try {
                await apiRequest(`/api/registrations/${regId}/review`, {
                  method: 'POST',
                  body: { action: 'approve', review_comment: '強制審核通過', force_approve: true },
                });
                showToast('已強制審核通過', 'success');
                await ctx.refreshHeader();
                loadOverview();
              } catch (e2) {
                showToast(e2.message, 'error');
              }
            }
            return;
          }
          showToast(err.message, 'error');
        }
      };
    });

    listEl.querySelectorAll('[data-quick-reject]').forEach((btn) => {
      btn.onclick = async () => {
        const regId = btn.dataset.quickReject;
        if (!confirm('確定駁回此筆報名申請嗎？')) return;
        try {
          await apiRequest(`/api/registrations/${regId}/review`, {
            method: 'POST',
            body: { action: 'reject', review_comment: '因名額協調未獲錄取' },
          });
          showToast('已駁回申請', 'success');
          await ctx.refreshHeader();
          loadOverview();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });

    listEl.querySelectorAll('[data-quick-cancel]').forEach((btn) => {
      btn.onclick = async () => {
        const regId = btn.dataset.quickCancel;
        if (!confirm('確定釋放此名額嗎？若隊列中有候補學生將自動遞補。')) return;
        try {
          const res = await apiRequest(`/api/registrations/${regId}/cancel`, { method: 'POST' });
          showToast(
            res.promoted
              ? `名額已釋放，候補學生「${res.promoted.studentName}」已自動遞補！`
              : '名額已釋放',
            'success'
          );
          await ctx.refreshHeader();
          loadOverview();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
    }

    renderStudentCards();
  }

  document.getElementById('stu-search').oninput = loadOverview;
  document.getElementById('stu-filter-fairness').onchange = loadOverview;
  document.getElementById('stu-filter-weekday').onchange = loadOverview;

  await loadOverview();
}

import { apiRequest, getToken, showToast, openModal, escapeHtml, REG_STATUS_LABELS, isStaffRole } from '../api.js';

export async function renderRegistrationsView(container, ctx) {
  const { user } = ctx;
  const isStaff = isStaffRole(user.role);

  const [{ activities }, clashRes] = await Promise.all([
    apiRequest(`/api/activities${user.role === 'teacher' ? '?mine=1' : ''}`),
    apiRequest('/api/registrations/clashes'),
  ]);
  const clashPairs = clashRes.clashes || [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>${isStaff ? '報名審核、候補與撞堂偵測' : '我的活動報名'}</h2>
        <div class="page-subtitle">
          ${isStaff
            ? '支援匯入 eClass 電子通告 CSV 回覆、批次審核與候補管理，並自動偵測學生撞堂衝突'
            : '查看報名審核進度、候補排位、撞堂提示及老師回饋，可隨時取消報名'}
        </div>
      </div>
      ${isStaff ? `
        <button class="btn btn-primary" id="btn-import-eclass-csv">📥 匯入 eClass 報名名單 (CSV)</button>
      ` : ''}
    </div>

    ${clashPairs.length ? `
      <div class="clash-alert-box">
        <div class="clash-alert-title">
          ⚠ 系統偵測到 ${clashPairs.length} 組學生課程時間衝突（撞堂）
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>學生</th>
                <th>衝突星期</th>
                <th>課程 A</th>
                <th>課程 B</th>
                <th>風險等級</th>
              </tr>
            </thead>
            <tbody>
              ${clashPairs.slice(0, 15).map((c) => `
                <tr>
                  <td><strong>${escapeHtml(c.student_name)}</strong> <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(c.grade_class)}</span></td>
                  <td><span class="pill pill-clash">${escapeHtml(c.weekday_label || '時段重疊')}</span></td>
                  <td>
                    <strong>${escapeHtml(c.class_a.title)}</strong>
                    <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(c.class_a.schedule_text)} · <span class="pill pill-${c.class_a.status}">${REG_STATUS_LABELS[c.class_a.status]}</span></div>
                  </td>
                  <td>
                    <strong>${escapeHtml(c.class_b.title)}</strong>
                    <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(c.class_b.schedule_text)} · <span class="pill pill-${c.class_b.status}">${REG_STATUS_LABELS[c.class_b.status]}</span></div>
                  </td>
                  <td>
                    <span class="pill ${c.severity === 'high' ? 'pill-clash' : 'pill-pending'}">
                      ${c.severity === 'high' ? '已雙重錄取（請即處理）' : '潛在撞堂（待審／候補）'}
                    </span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          ${clashPairs.length > 15 ? `<div style="font-size:12.5px; color:#991b1b; margin-top:8px;">僅預覽前 15 組衝突（全校共 ${clashPairs.length} 組），可勾選下方「僅顯示撞堂衝突」逐項處理。</div>` : ''}
        </div>
      </div>
    ` : ''}

    <div class="toolbar">
      ${isStaff ? `
        <select class="select" id="reg-filter-act" style="max-width: 250px;">
          <option value="">全部活動課程</option>
          ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}</option>`).join('')}
        </select>
      ` : ''}
      <select class="select" id="reg-filter-status" style="max-width: 160px;">
        <option value="all">全部狀態</option>
        <option value="pending">待審核</option>
        <option value="waitlisted">候補中</option>
        <option value="approved">已錄取</option>
        <option value="rejected">未通過</option>
        <option value="cancelled">已取消</option>
      </select>
      <label class="checkbox-row" style="margin-left: 6px; color:#b91c1c; font-weight:600;">
        <input type="checkbox" id="reg-filter-clash" /> 僅顯示撞堂衝突
      </label>
    </div>

    <div class="card">
      <div class="table-wrap" id="reg-table-wrap"></div>
    </div>
  `;

  async function loadTable() {
    const actId = document.getElementById('reg-filter-act')?.value || '';
    const status = document.getElementById('reg-filter-status').value;
    const clashOnly = document.getElementById('reg-filter-clash')?.checked ? '1' : '0';
    const params = new URLSearchParams();
    if (actId) params.set('activity_id', actId);
    if (status !== 'all') params.set('status', status);
    if (clashOnly === '1') params.set('clash_only', '1');

    const { registrations } = await apiRequest(`/api/registrations?${params.toString()}`);
    const wrap = document.getElementById('reg-table-wrap');

    if (!registrations.length) {
      wrap.innerHTML = `<div class="empty-state">暫無符合條件的報名紀錄</div>`;
      return;
    }

    let regLimit = 60;
    const selectedIds = new Set();

    function updateBatchBar() {
      const bar = document.getElementById('reg-batch-bar');
      if (!bar) return;
      if (selectedIds.size > 0) {
        bar.style.display = 'flex';
        document.getElementById('reg-batch-count').textContent = String(selectedIds.size);
      } else {
        bar.style.display = 'none';
      }
    }

    async function runBatchReview(action) {
      const ids = Array.from(selectedIds);
      if (!ids.length) return;
      const actionLabel = { approve: '批次通過錄取', waitlist: '批次轉為候補', reject: '批次駁回申請' }[action];
      if (!confirm(`確定要對已勾選的 ${ids.length} 筆報名執行「${actionLabel}」嗎？`)) return;
      try {
        const res = await apiRequest('/api/registrations/batch-review', {
          method: 'POST',
          body: { ids, action },
        });
        if (res.failedCount > 0) {
          const reasons = (res.failures || []).slice(0, 5).map((f) => `${f.student_name}：${f.error}`).join('；');
          showToast(`成功處理 ${res.succeededCount} 筆，另有 ${res.failedCount} 筆略過（${reasons}）`, 'warning');
        } else {
          showToast(`已成功完成 ${res.succeededCount} 筆${actionLabel}！`, 'success');
        }
        await ctx.refreshHeader();
        renderRegistrationsView(container, ctx);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    function renderRegRows() {
      const shown = registrations.slice(0, regLimit);
      wrap.innerHTML = `
      ${isStaff ? `
        <div id="reg-batch-bar" style="display:none; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 14px; margin-bottom:12px;">
          <div style="font-size:13.5px; color:#1e3a8a;">
            已勾選 <strong id="reg-batch-count">0</strong> 筆報名申請
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-success btn-sm" id="btn-batch-approve">✓ 批次通過</button>
            <button type="button" class="btn btn-warning btn-sm" id="btn-batch-waitlist">轉為候補</button>
            <button type="button" class="btn btn-danger btn-sm" id="btn-batch-reject">批次駁回</button>
          </div>
        </div>
      ` : ''}
      <table>
        <thead>
          <tr>
            ${isStaff ? '<th style="width:36px;"><input type="checkbox" id="reg-select-all" title="全選本頁" /></th>' : ''}
            <th>活動課程與時段</th>
            ${isStaff ? '<th>學生資料</th><th>家長聯絡</th>' : '<th>授課老師</th>'}
            <th>報名狀態與撞堂</th>
            <th>報名備註／審核說明</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${shown.map((r) => {
            const rankText = r.status === 'waitlisted' && r.waitlist_rank ? ` (第 ${r.waitlist_rank} 位)` : '';
            const clashes = r.clashes || [];
            let ops = '';

            if (isStaff) {
              if (r.status === 'pending' || r.status === 'waitlisted') {
                ops += `<button class="btn btn-success btn-sm" data-review-id="${r.id}" data-action="approve">通過</button> `;
                ops += `<button class="btn btn-danger btn-sm" data-review-id="${r.id}" data-action="reject">駁回</button> `;
              }
              if (r.status === 'approved') {
                ops += `<button class="btn btn-secondary btn-sm" data-cancel-id="${r.id}">移出名單</button>`;
              }
            } else {
              if (['pending', 'approved', 'waitlisted'].includes(r.status)) {
                ops = `<button class="btn btn-danger btn-sm" data-cancel-id="${r.id}">取消報名</button>`;
              }
            }

            return `
              <tr>
                ${isStaff ? `
                  <td>
                    <input type="checkbox" class="reg-row-check" data-reg-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} />
                  </td>
                ` : ''}
                <td>
                  <strong>${escapeHtml(r.activity_title)}</strong>
                  <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.schedule_text)} · ${escapeHtml(r.location)}</div>
                </td>
                ${isStaff ? `
                  <td>
                    <strong>${escapeHtml(r.student_name)}</strong>
                    <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(r.grade_class)} · 第 ${r.priority_rank || 1} 志願</div>
                    ${r.student_stats ? (
                      r.student_stats.approved_count === 0
                        ? `<div style="margin-top:4px;"><span class="pill pill-pending">🌟 目前 0 錄取（共報 ${r.student_stats.total_applied} 班）</span></div>`
                        : r.student_stats.approved_count >= 2
                        ? `<div style="margin-top:4px;"><span class="pill pill-waitlisted">⚖ 已錄取 ${r.student_stats.approved_count} 班（共報 ${r.student_stats.total_applied} 班）</span></div>`
                        : `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">已錄取 ${r.student_stats.approved_count} / 共報 ${r.student_stats.total_applied} 班</div>`
                    ) : ''}
                  </td>
                  <td>${escapeHtml(r.parent_contact || '-')}</td>
                ` : `
                  <td>
                    <div>${escapeHtml(r.teacher_name)}</div>
                    <div style="font-size:12px; color:var(--text-muted);">第 ${r.priority_rank || 1} 志願</div>
                  </td>
                `}
                <td>
                  <div style="display:flex; flex-direction:column; gap:5px; align-items:flex-start;">
                    <span class="pill pill-${r.status}">${REG_STATUS_LABELS[r.status]}${rankText}</span>
                    ${clashes.length ? `
                      <span class="pill pill-clash" title="上課時間重疊">
                        ⚠ 撞堂：${clashes.map((c) => escapeHtml(c.activity_title)).join('、')}
                      </span>
                    ` : ''}
                  </div>
                </td>
                <td style="max-width:260px;">
                  ${r.note ? `<div style="font-size:12.5px;">備註：${escapeHtml(r.note)}</div>` : ''}
                  ${r.review_comment ? `<div style="font-size:12px; color:var(--text-muted); margin-top:2px;">說明：${escapeHtml(r.review_comment)}</div>` : ''}
                </td>
                <td style="white-space:nowrap;">${ops || '<span style="color:var(--text-muted); font-size:12px;">-</span>'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
      ${registrations.length > regLimit ? `
        <div style="text-align:center; padding:14px 0 4px;">
          <button class="btn btn-secondary" id="btn-more-regs">
            載入更多報名紀錄（目前顯示 ${shown.length} / 共 ${registrations.length} 筆）
          </button>
        </div>
      ` : ''}
    `;

      if (isStaff) {
        const selectAll = document.getElementById('reg-select-all');
        if (selectAll) {
          selectAll.onchange = () => {
            wrap.querySelectorAll('.reg-row-check').forEach((cb) => {
              cb.checked = selectAll.checked;
              const id = Number(cb.dataset.regId);
              if (selectAll.checked) selectedIds.add(id);
              else selectedIds.delete(id);
            });
            updateBatchBar();
          };
        }
        wrap.querySelectorAll('.reg-row-check').forEach((cb) => {
          cb.onchange = () => {
            const id = Number(cb.dataset.regId);
            if (cb.checked) selectedIds.add(id);
            else selectedIds.delete(id);
            updateBatchBar();
          };
        });
        document.getElementById('btn-batch-approve').onclick = () => runBatchReview('approve');
        document.getElementById('btn-batch-waitlist').onclick = () => runBatchReview('waitlist');
        document.getElementById('btn-batch-reject').onclick = () => runBatchReview('reject');
        updateBatchBar();
      }

      if (document.getElementById('btn-more-regs')) {
        document.getElementById('btn-more-regs').onclick = () => {
          regLimit += 80;
          renderRegRows();
        };
      }

      wrap.querySelectorAll('[data-review-id]').forEach((btn) => {
      btn.onclick = () => {
        const reg = registrations.find((x) => x.id === Number(btn.dataset.reviewId));
        openReviewModal(reg, btn.dataset.action);
      };
    });

    wrap.querySelectorAll('[data-cancel-id]').forEach((btn) => {
      btn.onclick = async () => {
        const msg = isStaff
          ? '確認將該學生移出錄取名單嗎？若隊列中有候補學生，系統將自動按順序遞補！'
          : '確定取消此課程報名嗎？';
        if (!confirm(msg)) return;
        try {
          const res = await apiRequest(`/api/registrations/${btn.dataset.cancelId}/cancel`, { method: 'POST' });
          if (res.promoted) {
            showToast(`已取消，且候補學生「${res.promoted.studentName}」已自動遞補！`, 'success');
          } else {
            showToast('報名已取消', 'success');
          }
          await ctx.refreshHeader();
          renderRegistrationsView(container, ctx);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
    }

    renderRegRows();
  }

  function openReviewModal(reg, action) {
    const label = action === 'approve' ? '通過錄取' : '駁回申請';
    const clashes = reg.clashes || [];
    const st = reg.student_stats;
    const fairnessBanner = st
      ? st.approved_count === 0
        ? `<div style="background:var(--warning-soft); border:1px solid #fcd34d; color:#92400e; border-radius:var(--radius-sm); padding:8px 10px; font-size:12.5px; margin-bottom:12px;">
            🌟 <strong>公平分配提示：</strong>該學生共報名 <strong>${st.total_applied}</strong> 班（此班為第 ${reg.priority_rank || 1} 志願），目前 <strong>尚未錄取任何課程（0 錄取）</strong>，建議優先考慮！
          </div>`
        : st.approved_count >= 2
        ? `<div style="background:var(--purple-soft); border:1px solid #ddd6fe; color:#5b21b6; border-radius:var(--radius-sm); padding:8px 10px; font-size:12.5px; margin-bottom:12px;">
            ⚖ <strong>名額平衡提示：</strong>該學生目前已經錄取 <strong>${st.approved_count}</strong> 門活動課程（共報 ${st.total_applied} 班），請留意把名額保留予尚未錄取的同學。
          </div>`
        : ''
      : '';
    const html = `
      <p style="font-size:13.5px; margin-bottom:14px;">
        學生：<strong>${escapeHtml(reg.student_name)}</strong>（${escapeHtml(reg.grade_class)}）<br/>
        課程：<strong>${escapeHtml(reg.activity_title)}</strong>（${escapeHtml(reg.schedule_text)} · 第 ${reg.priority_rank || 1} 志願）
      </p>
      ${fairnessBanner}
      ${clashes.length && action === 'approve' ? `
        <div class="clash-inline-warn" style="margin-bottom:14px;">
          ⚠ <strong>撞堂警告：</strong>該學生同時報讀了時間重疊的 ${clashes.map((c) => `《${escapeHtml(c.activity_title)}》（${REG_STATUS_LABELS[c.registration_status]}）`).join('、')}。
        </div>
      ` : ''}
      <form id="review-form">
        <div class="form-group">
          <label>審核說明（將同步發送站內通知給學生／家長）</label>
          <textarea class="textarea" name="review_comment" placeholder="${action === 'approve' ? '例如：歡迎加入，請提前準備器材' : '例如：因與機械人班上課時間重疊，建議改報其他時段'}"></textarea>
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn ${action === 'approve' ? 'btn-success' : 'btn-danger'}">確認${label}</button>
        </div>
      </form>
    `;
    openModal(`報名審核 · ${label}`, html, (close) => {
      document.getElementById('review-form').onsubmit = async (e) => {
        e.preventDefault();
        const review_comment = new FormData(e.target).get('review_comment');
        try {
          const res = await apiRequest(`/api/registrations/${reg.id}/review`, {
            method: 'POST',
            body: { action, review_comment },
          });
          showToast(
            res.usedReservedSpot ? `已動用零錄取彈性預留名額通過錄取！` : `已完成審核：${label}`,
            'success'
          );
          close();
          await ctx.refreshHeader();
          renderRegistrationsView(container, ctx);
        } catch (err) {
          if (err.data?.code === 'RESERVED_SPOT_ONLY') {
            if (confirm(`${err.message}\n\n是否確定要特批動用彈性預留名額錄取此學生？`)) {
              try {
                await apiRequest(`/api/registrations/${reg.id}/review`, {
                  method: 'POST',
                  body: { action, review_comment, use_reserved: true },
                });
                showToast('已特批動用彈性預留名額通過錄取', 'success');
                close();
                await ctx.refreshHeader();
                renderRegistrationsView(container, ctx);
              } catch (err2) {
                showToast(err2.message, 'error');
              }
            }
            return;
          }
          if (err.data?.code === 'APPROVED_CLASH') {
            if (confirm(`${err.message}\n\n是否確定要強制同時錄取該學生？`)) {
              try {
                await apiRequest(`/api/registrations/${reg.id}/review`, {
                  method: 'POST',
                  body: { action, review_comment, force_approve: true },
                });
                showToast(`已強制審核通過（請留意撞堂安排）`, 'success');
                close();
                await ctx.refreshHeader();
                renderRegistrationsView(container, ctx);
              } catch (err2) {
                showToast(err2.message, 'error');
              }
            }
            return;
          }
          showToast(err.message, 'error');
        }
      };
    });
  }

  if (document.getElementById('reg-filter-act')) {
    document.getElementById('reg-filter-act').onchange = loadTable;
  }
  if (isStaff && document.getElementById('btn-import-eclass-csv')) {
    document.getElementById('btn-import-eclass-csv').onclick = () => {
      const token = encodeURIComponent(getToken());
      openModal('匯入 eClass 電子通告報名名單 (CSV)', `
        <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:12px;">
          若每門活動課程各有獨立的 <strong>eClass 電子通告</strong>，請在下方直接選擇對應的活動課程，再上傳該通告匯出的學生回覆 CSV（無須在 CSV 內加填課程名稱，系統會自動略過「未簽署／不參加」的學生並自動偵測跨班撞堂）。
        </p>
        <div style="margin-bottom:12px; display:flex; gap:8px; flex-wrap:wrap;">
          <a class="btn btn-secondary btn-sm" href="/api/registrations/import-template.csv?mode=single&token=${token}" target="_blank">
            ⬇ 下載單一課程名單範本 (CSV)
          </a>
          <a class="btn btn-secondary btn-sm" href="/api/registrations/import-template.csv?token=${token}" target="_blank">
            ⬇ 下載多課程合併範本 (CSV)
          </a>
        </div>
        <form id="eclass-csv-form">
          <div class="form-group">
            <label>匯入目標活動課程（每班獨立名單請直接在此選擇）</label>
            <select class="select" id="eclass-target-act">
              ${activities.map((a) => `<option value="${a.id}">${escapeHtml(a.title)}（${escapeHtml(a.schedule_text || '未設時段')}）</option>`).join('')}
              <option value="">—— 改由 CSV 內「活動課程」欄位自動識別多門課程 ——</option>
            </select>
          </div>
          <div class="form-group">
            <label>匯入後的預設報名狀態</label>
            <select class="select" id="eclass-default-mode">
              <option value="pending">全部設為「待審核」（推薦：先檢查撞堂與 0 錄取，再批次審核）</option>
              <option value="auto">按課程名額與審核規則自動判定（待審核／免審核錄取／滿額候補）</option>
              <option value="approved">直接設為「已錄取」（若已額滿則自動轉候補）</option>
            </select>
          </div>
          <div class="form-group">
            <label>選擇該課程的 eClass 回覆 CSV 檔案</label>
            <input class="input" type="file" id="eclass-csv-file" accept=".csv,text/csv" />
          </div>
          <div class="form-group">
            <label>或直接貼上 CSV 內容</label>
            <textarea class="textarea" id="eclass-csv-text" rows="5" placeholder="班別,學號,學生姓名,家長聯絡電話,簽署狀態,參加意願,備註"></textarea>
          </div>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">開始匯入此班報名名單</button>
          </div>
        </form>
      `, (close) => {
        // 若頁面上方已篩選了某一門課程，自動幫老師預選該課程
        const currentFilterAct = document.getElementById('reg-filter-act')?.value;
        if (currentFilterAct) {
          document.getElementById('eclass-target-act').value = currentFilterAct;
        }
        document.getElementById('eclass-csv-file').onchange = async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          document.getElementById('eclass-csv-text').value = await file.text();
        };
        document.getElementById('eclass-csv-form').onsubmit = async (e) => {
          e.preventDefault();
          const csvText = document.getElementById('eclass-csv-text').value.trim();
          const default_mode = document.getElementById('eclass-default-mode').value;
          const activityIdVal = document.getElementById('eclass-target-act').value;
          if (!csvText) {
            showToast('請先選擇 CSV 檔案或貼上內容', 'error');
            return;
          }
          try {
            const res = await apiRequest('/api/registrations/import-csv', {
              method: 'POST',
              body: {
                csvText,
                default_mode,
                activity_id: activityIdVal ? Number(activityIdVal) : undefined,
              },
            });
            close();
            const msg = `成功匯入 ${res.importedCount} 筆報名（自動新建 ${res.newStudentsCreated} 位學生，偵測到 ${res.clashCount} 組撞堂）`;
            showToast(msg, res.errors?.length ? 'warning' : 'success');
            if (res.errors?.length) {
              openModal('eClass 報名匯入完成（部分略過）', `
                <p style="font-size:13.5px; margin-bottom:10px;">
                  成功匯入 <strong>${res.importedCount}</strong> 筆報名，自動新建 <strong>${res.newStudentsCreated}</strong> 位學生，目前共偵測到 <strong>${res.clashCount}</strong> 組撞堂。
                </p>
                <div style="font-size:12.5px; color:#b91c1c; max-height:240px; overflow-y:auto;">
                  <strong>未能自動配對而略過的項目（請確認課程名稱是否已建立）：</strong>
                  <ul style="margin:6px 0 0 18px;">
                    ${res.errors.map((err) => `<li>第 ${err.row} 列：${escapeHtml(err.message)}</li>`).join('')}
                  </ul>
                </div>
              `);
            }
            renderRegistrationsView(container, ctx);
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    };
  }

  document.getElementById('reg-filter-status').onchange = loadTable;
  document.getElementById('reg-filter-clash').onchange = loadTable;

  await loadTable();
}

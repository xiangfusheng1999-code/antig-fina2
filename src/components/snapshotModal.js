/**
 * @file snapshotModal.js
 * @brief 历史资产快照管理与补录弹窗组件
 * @details 支持单日录入/编辑（含当日净转入本金）、批量 CSV 粘贴补录以及历史快照删除
 */
import { snapshotService, getLocalDateKey } from '../services/snapshotService.js';
import { formatCurrency } from '../services/exchangeRate.js';
import { icons } from './navbar.js';

/**
 * @brief 将来源标识转换为中文可读标签
 * @param {string} source 快照来源标识
 * @return {string} 中文标签
 */
function formatSourceLabel(source) {
    const labels = {
        auto_open: '启动同步',
        manual_refresh: '手动刷新',
        asset_change: '持仓变更',
        dashboard_auto: '总览补记',
        scheduled: '云端定时',
        manual: '手工录入',
        import: '批量导入'
    };
    return labels[source] || source || '自动';
}

/**
 * @brief 解析多行 CSV 文本为快照导入数组
 * @param {string} text 多行 CSV（格式：YYYY-MM-DD,总资产,净转入[可选]）
 * @return {Array<Object>} 合法快照条目数组
 */
function parseSnapshotCsv(text) {
    const lines = String(text || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const rows = [];
    for (const line of lines) {
        if (/^(date|日期)/i.test(line)) continue;
        const parts = line.split(/[,\t]+/).map(s => s.trim());
        if (parts.length < 2) continue;

        const date = parts[0];
        const totalCNY = parseFloat(parts[1]);
        const netFlowCNY = parts[2] !== undefined && parts[2] !== '' ? parseFloat(parts[2]) : 0;

        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(totalCNY)) {
            continue;
        }
        rows.push({
            date,
            totalCNY,
            netFlowCNY: Number.isFinite(netFlowCNY) ? netFlowCNY : 0,
            source: 'import'
        });
    }
    return rows;
}

/**
 * @brief 打开历史资产快照管理弹窗
 * @param {Object|null} currentTotals 当前总资产汇总（{ totalCNY, byMarket, assetCount }）
 * @param {Array<Object>} initialSnapshots 当前已知的历史快照列表
 */
export function showSnapshotManagerModal(currentTotals = null, initialSnapshots = []) {
    const existing = document.querySelector('#snapshot-modal');
    if (existing) existing.remove();

    let snapshots = [...initialSnapshots].sort((a, b) => b.date.localeCompare(a.date));
    const todayKey = getLocalDateKey();
    const todaySnapshot = snapshots.find(s => s.date === todayKey);
    const defaultTotal = todaySnapshot?.totalCNY ?? currentTotals?.totalCNY ?? '';
    const defaultNetFlow = todaySnapshot?.netFlowCNY ?? 0;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'snapshot-modal';

    overlay.innerHTML = `
      <div class="modal modal-wide">
        <div class="modal-header">
          <h3 class="modal-title">历史快照管理</h3>
          <button class="modal-close" id="snapshot-modal-close">${icons.close}</button>
        </div>
        <div class="modal-body flex flex-col gap-5">
          <div id="snapshot-feedback" class="hidden"></div>

          <!-- 单条录入 / 编辑 -->
          <form id="snapshot-form" class="flex flex-col gap-3">
            <div class="form-row form-row-3">
              <div class="form-group">
                <label class="form-label" for="snap-date">日期</label>
                <input type="date" class="form-input" id="snap-date" value="${todayKey}" required>
              </div>
              <div class="form-group">
                <label class="form-label" for="snap-total">总资产 (CNY)</label>
                <input type="number" step="0.01" class="form-input" id="snap-total" placeholder="例如 500000" value="${defaultTotal !== '' ? Number(defaultTotal).toFixed(2) : ''}" required>
              </div>
              <div class="form-group">
                <label class="form-label" for="snap-flow">当日净转入 (CNY)</label>
                <input type="number" step="0.01" class="form-input" id="snap-flow" placeholder="转入填正，转出填负" value="${defaultNetFlow}">
              </div>
            </div>
            <div class="flex justify-between items-center gap-3">
              <span class="text-xs text-secondary">净转入用于剔除加减仓/存取本金对投资收益的干扰，无资金进出填 0 即可。</span>
              <button type="submit" class="btn btn-primary btn-sm" id="snap-save-btn">保存快照</button>
            </div>
          </form>

          <!-- 批量粘贴导入 -->
          <details class="snapshot-bulk-box">
            <summary class="text-sm font-medium" style="cursor: pointer;">批量补录历史快照（CSV 粘贴）</summary>
            <div class="flex flex-col gap-3 mt-3">
              <p class="text-xs text-secondary">每行一条，格式：<code>YYYY-MM-DD,总资产,净转入</code>（净转入可省略，默认 0）。示例：<code>2026-10-31,480000,20000</code></p>
              <textarea class="form-input" id="snap-bulk-input" rows="4" placeholder="2026-10-31,480000,0&#10;2026-11-30,512000,20000"></textarea>
              <div class="flex justify-end">
                <button type="button" class="btn btn-secondary btn-sm" id="snap-bulk-btn">批量导入</button>
              </div>
            </div>
          </details>

          <!-- 已有快照记录 -->
          <div>
            <div class="flex justify-between items-center mb-2">
              <span class="text-sm font-medium">已记录快照（共 <span id="snap-count">${snapshots.length}</span> 条）</span>
            </div>
            <div class="table-container" style="max-height: 260px; overflow-y: auto; border: 1px solid var(--color-border); border-radius: var(--radius-lg);">
              <table class="table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th class="text-right">总资产</th>
                    <th class="text-right">净转入</th>
                    <th>来源</th>
                    <th class="text-right">操作</th>
                  </tr>
                </thead>
                <tbody id="snap-list-body"></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('active'));

    const closeModal = () => {
        overlay.classList.remove('active');
        setTimeout(() => overlay.remove(), 200);
    };

    const feedbackEl = overlay.querySelector('#snapshot-feedback');
    const showFeedback = (msg, type = 'success') => {
        feedbackEl.className = `alert alert-${type}`;
        feedbackEl.textContent = msg;
        feedbackEl.classList.remove('hidden');
    };

    const dateInput = overlay.querySelector('#snap-date');
    const totalInput = overlay.querySelector('#snap-total');
    const flowInput = overlay.querySelector('#snap-flow');
    const listBody = overlay.querySelector('#snap-list-body');
    const countEl = overlay.querySelector('#snap-count');

    const renderList = () => {
        snapshots.sort((a, b) => b.date.localeCompare(a.date));
        countEl.textContent = String(snapshots.length);

        if (snapshots.length === 0) {
            listBody.innerHTML = '<tr><td colspan="5" class="text-center text-secondary">暂无历史快照记录</td></tr>';
            return;
        }

        listBody.innerHTML = snapshots.map(item => `
          <tr>
            <td class="font-medium">${item.date}</td>
            <td class="text-right">${formatCurrency(item.totalCNY, 'CNY')}</td>
            <td class="text-right ${item.netFlowCNY > 0 ? 'text-danger' : (item.netFlowCNY < 0 ? 'text-success' : 'text-secondary')}">
              ${item.netFlowCNY ? formatCurrency(item.netFlowCNY, 'CNY') : '-'}
            </td>
            <td><span class="badge badge-primary">${formatSourceLabel(item.source)}</span></td>
            <td class="text-right">
              <div class="table-actions" style="justify-content: flex-end;">
                <button type="button" class="btn btn-ghost btn-sm snap-edit-btn" data-date="${item.date}">编辑</button>
                <button type="button" class="btn btn-ghost btn-sm text-danger snap-del-btn" data-date="${item.date}">删除</button>
              </div>
            </td>
          </tr>
        `).join('');
    };

    renderList();

    overlay.querySelector('#snapshot-modal-close')?.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
    });

    // 日期切换时自动回填对应日期已有记录
    dateInput.addEventListener('change', () => {
        const hit = snapshots.find(s => s.date === dateInput.value);
        if (hit) {
            totalInput.value = Number(hit.totalCNY).toFixed(2);
            flowInput.value = Number(hit.netFlowCNY) || 0;
        }
    });

    // 保存单条快照
    overlay.querySelector('#snapshot-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const date = dateInput.value;
        const totalCNY = parseFloat(totalInput.value);
        const netFlowCNY = parseFloat(flowInput.value) || 0;

        if (!date || !Number.isFinite(totalCNY)) {
            showFeedback('请输入有效的日期与总资产金额', 'warning');
            return;
        }

        const saveBtn = overlay.querySelector('#snap-save-btn');
        saveBtn.disabled = true;
        try {
            const payload = {
                date,
                totalCNY,
                netFlowCNY,
                source: 'manual',
                ...(date === todayKey && currentTotals ? {
                    byMarket: currentTotals.byMarket,
                    assetCount: currentTotals.assetCount
                } : {})
            };
            await snapshotService.saveSnapshot(payload, { preserveNetFlow: false });
            snapshots = await snapshotService.getAll();
            renderList();
            showFeedback(`已保存 ${date} 快照`, 'success');
        } catch (err) {
            showFeedback(`保存失败: ${err.message}`, 'danger');
        } finally {
            saveBtn.disabled = false;
        }
    });

    // 批量导入 CSV
    overlay.querySelector('#snap-bulk-btn').addEventListener('click', async () => {
        const bulkText = overlay.querySelector('#snap-bulk-input').value;
        const rows = parseSnapshotCsv(bulkText);
        if (rows.length === 0) {
            showFeedback('未解析到有效记录，请检查格式：YYYY-MM-DD,总资产,净转入', 'warning');
            return;
        }

        const btn = overlay.querySelector('#snap-bulk-btn');
        btn.disabled = true;
        try {
            const count = await snapshotService.bulkImport(rows);
            snapshots = await snapshotService.getAll();
            renderList();
            overlay.querySelector('#snap-bulk-input').value = '';
            showFeedback(`成功批量导入 ${count} 条历史快照`, 'success');
        } catch (err) {
            showFeedback(`批量导入失败: ${err.message}`, 'danger');
        } finally {
            btn.disabled = false;
        }
    });

    // 列表编辑 / 删除事件委托
    listBody.addEventListener('click', async (e) => {
        const editBtn = e.target.closest('.snap-edit-btn');
        if (editBtn) {
            const hit = snapshots.find(s => s.date === editBtn.dataset.date);
            if (hit) {
                dateInput.value = hit.date;
                totalInput.value = Number(hit.totalCNY).toFixed(2);
                flowInput.value = Number(hit.netFlowCNY) || 0;
                totalInput.focus();
            }
            return;
        }

        const delBtn = e.target.closest('.snap-del-btn');
        if (delBtn) {
            const dateKey = delBtn.dataset.date;
            if (!confirm(`确定删除 ${dateKey} 的资产快照吗？`)) return;
            try {
                await snapshotService.deleteSnapshot(dateKey);
                snapshots = snapshots.filter(s => s.date !== dateKey);
                renderList();
                showFeedback(`已删除 ${dateKey} 快照`, 'success');
            } catch (err) {
                showFeedback(`删除失败: ${err.message}`, 'danger');
            }
        }
    });
}

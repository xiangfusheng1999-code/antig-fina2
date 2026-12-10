/**
 * @file assetList.js
 * @brief 资产分组列表组件（支持按市场合并现金与按证券账户分开展示）
 */
import { assetService } from '../db/database.js';
import { formatCurrency, convertToCNY } from '../services/exchangeRate.js';
import { icons, getMarketBadgeClass } from './navbar.js';
import { showEditAssetModal } from './assetForm.js';
import { requireUnlock } from './unlockDialog.js';
import { normalizeAccountName, normalizeMarketCategory } from '../services/accountSyncService.js';
import { buildAssetListGroups, formatAccountCashName, isCashAsset } from '../services/assetGrouping.js';
import { decodeUnicodeEscapes } from '../services/stockApi.js';

/**
 * @brief 渲染单条普通资产或现金子行 HTML
 * @param {Object} asset 资产对象
 * @param {'market'|'account'} groupBy 当前分组维度
 * @param {boolean} [isChildRow=false] 是否为合并现金展开后的子行
 * @return {string} 表格行 HTML
 */
function renderAssetRowHtml(asset, groupBy, isChildRow = false) {
  const accountName = normalizeAccountName(asset.account);
  const displayMarket = normalizeMarketCategory(asset.market);
  const displayName = groupBy === 'account' && isCashAsset(asset)
    ? formatAccountCashName(asset)
    : decodeUnicodeEscapes(asset.name);

  return `
    <tr data-id="${asset.id}" class="${isChildRow ? 'cash-child-row hidden' : ''}">
      <td>
        <div class="font-medium">${isChildRow ? `↳ ${accountName} · ` : ''}${isChildRow ? decodeUnicodeEscapes(asset.name) : displayName}</div>
        <div class="flex items-center gap-2 mt-1">
          ${groupBy === 'account'
            ? `<span class="badge ${getMarketBadgeClass(displayMarket)}">${displayMarket}</span>`
            : `<span class="text-xs text-secondary">${accountName}</span>`
          }
        </div>
      </td>
      <td class="hide-mobile">
        <span class="text-secondary">${asset.type || '-'}</span>
      </td>
      <td class="text-right font-mono">${formatNumber(asset.quantity)}</td>
      <td class="text-right font-mono">${formatCurrency(asset.price, asset.currency)}</td>
      <td class="text-right">
        <div class="font-medium font-mono">${formatCurrency(asset.totalValue, asset.currency)}</div>
        ${asset.currency !== 'CNY' ? `
          <div class="text-xs text-secondary font-mono">≈ ${formatCurrency(asset.totalValueCNY, 'CNY')}</div>
        ` : ''}
      </td>
      <td class="text-right">
        <div class="table-actions justify-end">
          <button class="btn btn-ghost btn-sm edit-btn" data-id="${asset.id}" title="编辑">
            ${icons.edit}
          </button>
          <button class="btn btn-ghost btn-sm delete-btn" data-id="${asset.id}" title="删除">
            ${icons.trash}
          </button>
        </div>
      </td>
    </tr>
  `;
}

/**
 * @brief 渲染合并现金摘要行及其可展开的各账户子行 HTML
 * @param {Object} mergedCash 合并现金对象
 * @param {'market'|'account'} groupBy 当前分组维度
 * @return {string} 表格行组合 HTML
 */
function renderMergedCashRowsHtml(mergedCash, groupBy) {
  const childCount = mergedCash.children?.length || 0;
  const accountsText = (mergedCash.accounts || []).join('、');
  const summaryRow = `
    <tr class="merged-cash-row">
      <td>
        <div class="font-medium">${mergedCash.name}</div>
        <div class="text-xs text-secondary mt-1">合并 ${childCount} 个账户：${accountsText}</div>
      </td>
      <td class="hide-mobile"><span class="text-secondary">现金及等价物</span></td>
      <td class="text-right font-mono">${formatNumber(mergedCash.quantity)}</td>
      <td class="text-right font-mono">${formatCurrency(1, 'CNY')}</td>
      <td class="text-right">
        <div class="font-medium font-mono">${formatCurrency(mergedCash.totalValueCNY, 'CNY')}</div>
      </td>
      <td class="text-right">
        <button type="button" class="btn btn-secondary btn-sm toggle-cash-details-btn" data-expanded="false">
          展开明细 (${childCount})
        </button>
      </td>
    </tr>
  `;
  const childRows = (mergedCash.children || [])
    .map(child => renderAssetRowHtml(child, groupBy, true))
    .join('');
  return summaryRow + childRows;
}

/**
 * @brief 创建资产分组列表组件
 * @param {HTMLElement} container 挂载容器
 * @param {Function} onUpdate 增删改后的回调
 * @param {Array<Object>|null} [assetsOverride=null] 预加载资产数组
 * @param {'market'|'account'} [groupBy='market'] 分组方式（按市场或按所属账户）
 */
export async function createAssetList(container, onUpdate, assetsOverride = null, groupBy = 'market') {
  const assets = assetsOverride || await assetService.getAll();

  if (assets.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icons.empty}</div>
        <h3 class="empty-state-title">暂无资产数据</h3>
        <p class="empty-state-text">点击上方“智能同步”或“添加资产”按钮，快速录入跨平台持仓。</p>
      </div>
    `;
    return;
  }

  // 计算每条资产的当前估值与折算人民币市值
  for (const asset of assets) {
    asset.totalValue = (Number(asset.quantity) || 0) * (Number(asset.price) || 0);
    asset.totalValueCNY = await convertToCNY(asset.totalValue, asset.currency);
  }

  const groups = buildAssetListGroups(assets, groupBy);

  let html = `<div class="asset-groups-list">`;

  for (const group of groups) {
    const badgeClass = groupBy === 'account' ? 'badge-primary' : getMarketBadgeClass(group.key);

    html += `
      <div class="card mb-6">
        <div class="card-header">
          <div>
            <h3 class="card-title flex items-center gap-2">
              <span class="badge ${badgeClass}">${group.key}</span>
              <span class="text-secondary text-sm font-medium">${group.rawCount} 项</span>
            </h3>
          </div>
          <div class="text-right">
            <span class="text-xs text-secondary">分组市值</span>
            <div class="font-semibold font-mono">${formatCurrency(group.totalCNY, 'CNY')}</div>
          </div>
        </div>
        <div class="table-container">
          <table class="table">
            <thead>
              <tr>
                <th>名称 / 账户</th>
                <th class="hide-mobile">类型</th>
                <th class="text-right">数量</th>
                <th class="text-right">单价</th>
                <th class="text-right">市值</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              ${group.items.map(item => (
                item.isMergedCash
                  ? renderMergedCashRowsHtml(item, groupBy)
                  : renderAssetRowHtml(item, groupBy, false)
              )).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  html += `</div>`;
  container.innerHTML = html;

  // 合并现金明细展开/收起切换
  container.querySelectorAll('.toggle-cash-details-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tbody = btn.closest('tbody');
      if (!tbody) return;
      const expanded = btn.dataset.expanded === 'true';
      const nextExpanded = !expanded;
      btn.dataset.expanded = String(nextExpanded);
      const childCount = tbody.querySelectorAll('.cash-child-row').length;
      btn.textContent = nextExpanded ? '收起明细' : `展开明细 (${childCount})`;
      tbody.querySelectorAll('.cash-child-row').forEach(row => {
        row.classList.toggle('hidden', !nextExpanded);
      });
    });
  });

  // Add event listeners for edit buttons
  container.querySelectorAll('.edit-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      requireUnlock(async () => {
        const id = btn.dataset.id;
        const asset = await assetService.getById(id);
        if (asset) {
          showEditAssetModal(asset, onUpdate);
        }
      });
    });
  });

  // Add event listeners for delete buttons
  container.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      requireUnlock(() => {
        const id = btn.dataset.id;
        console.log('Delete button clicked, id:', id);

        // 使用自定义确认对话框
        showDeleteConfirmModal(async () => {
          try {
            await assetService.delete(id);
            console.log('Asset deleted successfully');
            if (onUpdate) onUpdate();
          } catch (error) {
            console.error('Delete failed:', error);
            alert('删除失败: ' + error.message);
          }
        });
      });
    });
  });
}

/**
 * Show custom delete confirmation modal
 */
function showDeleteConfirmModal(onConfirm) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'delete-confirm-modal';
  overlay.innerHTML = `
    <div class="modal" style="max-width: 400px;">
      <div class="modal-header">
        <h3 class="modal-title">确认删除</h3>
      </div>
      <div class="modal-body">
        <p style="color: var(--color-text-primary);">确定要删除这项资产吗？此操作不可撤销。</p>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="delete-cancel">取消</button>
        <button class="btn btn-danger" id="delete-confirm">删除</button>
      </div>
    </div>
  `;

  const closeModal = () => {
    overlay.classList.remove('active');
    setTimeout(() => overlay.remove(), 200);
  };

  overlay.querySelector('#delete-cancel').addEventListener('click', closeModal);
  overlay.querySelector('#delete-confirm').addEventListener('click', async () => {
    closeModal();
    await onConfirm();
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('active'));
}

/**
 * Format number with commas
 */
function formatNumber(num) {
  return new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: 4
  }).format(num);
}


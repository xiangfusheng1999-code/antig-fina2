/**
 * Asset List Component
 */
import { assetService } from '../db/database.js';
import { formatCurrency, convertToCNY } from '../services/exchangeRate.js';
import { icons, getMarketBadgeClass } from './navbar.js';
import { showEditAssetModal } from './assetForm.js';
import { requireUnlock } from './unlockDialog.js';

/**
 * Create asset list component
 */
export async function createAssetList(container, onUpdate, assetsOverride = null) {
  const assets = assetsOverride || await assetService.getAll();

  if (assets.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icons.empty}</div>
        <h3 class="empty-state-title">暂无资产数据</h3>
        <p class="empty-state-text">点击上方"添加资产"按钮开始录入您的资产信息，或导入CSV文件批量添加。</p>
      </div>
    `;
    return;
  }

  // Group assets by market
  const grouped = {};
  for (const asset of assets) {
    if (!grouped[asset.market]) {
      grouped[asset.market] = [];
    }
    grouped[asset.market].push(asset);
  }

  // Calculate total values
  for (const market in grouped) {
    for (const asset of grouped[market]) {
      asset.totalValue = asset.quantity * asset.price;
      asset.totalValueCNY = await convertToCNY(asset.totalValue, asset.currency);
    }
  }

  const marketOrder = ['A股', '美股', '港股', '现金', '国债'];
  const sortedMarkets = Object.keys(grouped).sort((a, b) => {
    return marketOrder.indexOf(a) - marketOrder.indexOf(b);
  });

  let html = `<div class="table-container">`;

  for (const market of sortedMarkets) {
    const marketAssets = grouped[market];
    const marketTotal = marketAssets.reduce((sum, a) => sum + a.totalValueCNY, 0);

    html += `
      <div class="card mb-6">
        <div class="card-header">
          <div>
            <h3 class="card-title flex items-center gap-2">
              <span class="badge ${getMarketBadgeClass(market)}">${market}</span>
              <span class="text-secondary text-sm font-medium">${marketAssets.length} 项</span>
            </h3>
          </div>
          <div class="text-right">
            <span class="text-sm text-secondary">市值</span>
            <div class="font-semibold">${formatCurrency(marketTotal, 'CNY')}</div>
          </div>
        </div>
        <table class="table">
          <thead>
            <tr>
              <th>名称</th>
              <th>类型</th>
              <th class="text-right">数量</th>
              <th class="text-right">单价</th>
              <th class="text-right">市值</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            ${marketAssets.map(asset => `
              <tr data-id="${asset.id}">
                <td>
                  <div class="font-medium">${asset.name}</div>
                </td>
                <td>
                  <span class="text-secondary">${asset.type || '-'}</span>
                </td>
                <td class="text-right">${formatNumber(asset.quantity)}</td>
                <td class="text-right">${formatCurrency(asset.price, asset.currency)}</td>
                <td class="text-right">
                  <div class="font-medium">${formatCurrency(asset.totalValue, asset.currency)}</div>
                  ${asset.currency !== 'CNY' ? `
                    <div class="text-xs text-secondary">≈ ${formatCurrency(asset.totalValueCNY, 'CNY')}</div>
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
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  html += `</div>`;
  container.innerHTML = html;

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


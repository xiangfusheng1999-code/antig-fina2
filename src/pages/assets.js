/**
 * Assets Management Page
 */
import { assetService } from '../db/database.js';
import { icons } from '../components/navbar.js';
import { showAddAssetModal } from '../components/assetForm.js';
import { createAssetList } from '../components/assetList.js';
import { showSmartSyncModal } from '../components/smartSyncModal.js';
import { importFromCSV, downloadSampleCSV } from '../services/csvParser.js';
import { refreshAllPrices, syncTodaySnapshot } from '../services/priceRefreshService.js';
import { requireUnlock } from '../components/unlockDialog.js';

/**
 * Render assets page
 */
export async function renderAssets(container) {
  container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header flex justify-between items-center" style="flex-wrap: wrap; gap: 16px;">
          <div>
            <h1 class="page-title">资产管理</h1>
            <p class="page-subtitle">添加、编辑、导入持仓，并支持一键同步最新免费行情</p>
          </div>
          <div class="flex gap-2 mobile-action-grid" style="flex-wrap: wrap;">
            <button class="btn btn-primary" id="smart-sync-btn" title="截图 AI 识别 / 文本快录 / IBKR 一键同步">
              ${icons.upload}
              智能同步
            </button>
            <button class="btn btn-secondary" id="refresh-all-btn" title="刷新所有股票价格">
              ${icons.refresh}
              刷新价格
            </button>
            <label class="btn btn-secondary btn-file-label" for="csv-import" title="从 CSV 导入持仓">
              ${icons.upload}
              <span>导入 CSV</span>
              <input type="file" id="csv-import" accept=".csv,.txt">
            </label>
            <button class="btn btn-outline" id="add-asset-btn">
              ${icons.plus}
              添加资产
            </button>
          </div>
        </div>

        <!-- 分组视角切换 -->
        <div class="flex justify-between items-center mb-4" style="flex-wrap: wrap; gap: 12px;">
          <div class="segmented-control">
            <button type="button" class="segmented-btn active" data-asset-groupby="market">按市场分类（现金及等价物合并）</button>
            <button type="button" class="segmented-btn" data-asset-groupby="account">按证券账户分类（各账户分开）</button>
          </div>
          <span class="text-xs text-secondary">按账户查看各券商独立资产；按市场查看时现金及短债合并展示（可展开明细）</span>
        </div>
        
        <!-- Refresh Status -->
        <div id="refresh-status" class="mb-6 hidden"></div>
        
        <!-- Import Status -->
        <div id="import-status" class="mb-6 hidden"></div>
        
        <!-- Asset List -->
        <div id="asset-list-container">
          <div class="page-loading" style="height: 220px;">
            <div class="loading-spinner"></div>
            <span class="text-secondary text-sm">正在加载资产列表...</span>
          </div>
        </div>
      </div>
    </div>
  `;

  const listContainer = container.querySelector('#asset-list-container');
  const importStatus = container.querySelector('#import-status');
  const refreshStatus = container.querySelector('#refresh-status');
  const refreshBtn = container.querySelector('#refresh-all-btn');

  const runRefreshAllPrices = async () => {
    refreshBtn.disabled = true;
    refreshStatus.classList.remove('hidden');

    refreshStatus.innerHTML = `
          <div class="alert alert-primary" style="display: flex; align-items: center; gap: 12px;">
            <span class="alert-icon">${icons.refresh}</span>
            <div>
              <div id="refresh-progress">正在准备刷新价格...</div>
              <div class="text-sm" style="opacity: 0.7; margin-top: 4px;">请稍等，每个股票间隔 1 秒以避免 API 限流</div>
            </div>
          </div>
        `;

    const progressEl = refreshStatus.querySelector('#refresh-progress');

    try {
      const result = await refreshAllPrices((current, total, name) => {
        progressEl.textContent = `正在刷新 (${current}/${total}): ${name}`;
      }, { source: 'manual_refresh' });

      if (result.total === 0) {
        refreshStatus.innerHTML = `
                  <div class="alert alert-warning">
                    <span class="alert-icon">${icons.warning}</span>
                    <div>没有找到需要刷新的股票资产（需要有股票代码的资产）</div>
                  </div>
                `;
      } else {
        const alertType = result.updated > 0 ? 'success' : (result.failed > 0 ? 'warning' : 'primary');
        let message = `价格刷新完成！`;

        const details = [];
        if (result.updated > 0) details.push(`成功更新 ${result.updated} 项`);
        if (result.unchanged > 0) details.push(`${result.unchanged} 项价格未变`);
        if (result.failed > 0) details.push(`${result.failed} 项失败`);

        if (details.length > 0) {
          message += details.join('，');
        }

        let failedDetails = '';
        if (result.failedAssets && result.failedAssets.length > 0) {
          failedDetails = `
            <div class="text-sm" style="margin-top: 8px; opacity: 0.9;">
              <strong>失败详情：</strong>
              <ul style="margin: 4px 0 0 20px; padding: 0;">
                ${result.failedAssets.slice(0, 5).map(f => `<li>${f.name} (${f.symbol}): ${f.reason}</li>`).join('')}
                ${result.failedAssets.length > 5 ? `<li>还有 ${result.failedAssets.length - 5} 项...</li>` : ''}
              </ul>
            </div>
          `;
        }

        refreshStatus.innerHTML = `
          <div class="alert alert-${alertType}">
            <span class="alert-icon">${icons.chart}</span>
            <div>
              ${message}
              ${failedDetails}
            </div>
          </div>
        `;

        // 只有当有实际更新时才刷新列表
        if (result.updated > 0) {
          await refreshList();
        }
      }

      // Hide status after 5 seconds
      setTimeout(() => {
        refreshStatus.classList.add('hidden');
      }, 5000);

    } catch (error) {
      console.error('Refresh all prices error:', error);
      refreshStatus.innerHTML = `
              <div class="alert alert-danger">
                <span class="alert-icon">${icons.warning}</span>
                <div>刷新失败: ${error.message}</div>
              </div>
            `;
    } finally {
      refreshBtn.disabled = false;
    }
  };

  let currentGroupBy = 'market';

  /**
   * @brief 刷新资产列表并同步今日资产快照
   */
  async function refreshList() {
    const assets = await assetService.getAll();
    await createAssetList(listContainer, handleAssetMutation, assets, currentGroupBy);
  }
  async function handleAssetMutation() {
    await refreshList();
    await syncTodaySnapshot('asset_change');
  }
  async function renderListFromAssets(assets) {
    await createAssetList(listContainer, handleAssetMutation, assets, currentGroupBy);
  }

  // 分组视角切换（按市场 / 按账户）
  container.querySelectorAll('[data-asset-groupby]').forEach(btn => {
    btn.addEventListener('click', async () => {
      currentGroupBy = btn.dataset.assetGroupby || 'market';
      container.querySelectorAll('[data-asset-groupby]').forEach(b => b.classList.toggle('active', b === btn));
      await refreshList();
    });
  });

  // 智能同步弹窗
  container.querySelector('#smart-sync-btn')?.addEventListener('click', () => {
    requireUnlock(() => showSmartSyncModal(async () => {
      await handleAssetMutation();
    }));
  });

  // Refresh all prices button
  refreshBtn.addEventListener('click', () => {
    requireUnlock(runRefreshAllPrices);
  });

  // Add asset button
  container.querySelector('#add-asset-btn').addEventListener('click', () => {
    requireUnlock(() => showAddAssetModal(handleAssetMutation));
  });

  // CSV import
  container.querySelector('#csv-import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    // Check if unlocked
    requireUnlock(async () => {
      importStatus.classList.remove('hidden');
      importStatus.innerHTML = `
        <div class="alert alert-primary">
          <div>正在导入 "${file.name}"...</div>
        </div>
      `;

      try {
        const result = await importFromCSV(file);

        if (result.imported > 0) {
          importStatus.innerHTML = `
            <div class="alert alert-success">
              <span class="alert-icon">${icons.chart}</span>
              <div>
                成功导入 ${result.imported} 项资产
                ${result.failed > 0 ? `，${result.failed} 项失败` : ''}
              </div>
            </div>
          `;
          await refreshList();
          await syncTodaySnapshot('asset_change');
        } else {
          importStatus.innerHTML = `
            <div class="alert alert-warning">
              <span class="alert-icon">${icons.warning}</span>
              <div>
                没有成功导入任何资产。请检查 CSV 格式是否正确。
                <button class="btn btn-ghost btn-sm mt-2" id="download-sample">下载示例文件</button>
              </div>
            </div>
          `;
          importStatus.querySelector('#download-sample')?.addEventListener('click', downloadSampleCSV);
        }

        // Clear file input
        e.target.value = '';

        // Hide status after 5 seconds
        setTimeout(() => {
          importStatus.classList.add('hidden');
        }, 5000);

      } catch (error) {
        console.error('CSV import error:', error);
        importStatus.innerHTML = `
          <div class="alert alert-danger">
            <span class="alert-icon">${icons.warning}</span>
            <div>
              导入失败: ${error.message}
              <button class="btn btn-ghost btn-sm mt-2" id="download-sample">下载示例文件</button>
            </div>
          </div>
        `;
        importStatus.querySelector('#download-sample')?.addEventListener('click', downloadSampleCSV);
        e.target.value = '';
      }
    });
  });

  // Initial load + realtime sync
  await refreshList();
  assetService.subscribe(renderListFromAssets);
}


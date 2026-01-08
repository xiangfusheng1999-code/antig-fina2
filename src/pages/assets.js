/**
 * Assets Management Page
 */
import { assetService } from '../db/database.js';
import { icons } from '../components/navbar.js';
import { showAddAssetModal } from '../components/assetForm.js';
import { createAssetList } from '../components/assetList.js';
import { importFromCSV, downloadAssetsCSV } from '../services/csvParser.js';
import { getStockQuote } from '../services/stockApi.js';

/**
 * Refresh all stock prices
 * @param {Function} onProgress - Progress callback (current, total)
 * @returns {Promise<{updated: number, failed: number}>}
 */
async function refreshAllPrices(onProgress) {
  const assets = await assetService.getAll();

  // Filter assets that have stock symbols (stocks only, not cash/bonds)
  const stockAssets = assets.filter(asset =>
    asset.symbol &&
    !['现金', '国债'].includes(asset.market)
  );

  let updated = 0;
  let failed = 0;

  for (let i = 0; i < stockAssets.length; i++) {
    const asset = stockAssets[i];

    if (onProgress) {
      onProgress(i + 1, stockAssets.length, asset.name);
    }

    try {
      const quote = await getStockQuote(asset.symbol);

      if (quote && quote.price) {
        await assetService.update(asset.id, {
          ...asset,
          price: quote.price
        });
        updated++;
      } else {
        failed++;
      }
    } catch (error) {
      console.error(`Failed to update price for ${asset.symbol}:`, error);
      failed++;
    }

    // Rate limiting: wait 1.5 seconds between API calls to avoid throttling
    if (i < stockAssets.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }

  return { updated, failed, total: stockAssets.length };
}

/**
 * Render assets page
 */
export async function renderAssets(container) {
  container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header flex justify-between items-center">
          <div>
            <h1 class="page-title">资产管理</h1>
            <p class="page-subtitle">添加、编辑和管理您的资产信息</p>
          </div>
          <div class="flex gap-3">
            <button class="btn btn-secondary" id="refresh-all-btn" title="刷新所有股票价格">
              ${icons.refresh}
              刷新价格
            </button>
            <button class="btn btn-secondary" id="export-csv-btn">
              ${icons.download}
              导出 CSV
            </button>
            <div class="file-input-wrapper">
              <input type="file" class="file-input" id="csv-import" accept=".csv,.txt">
              <label class="file-input-label" for="csv-import">
                ${icons.upload}
                导入 CSV
              </label>
            </div>
            <button class="btn btn-primary" id="add-asset-btn">
              ${icons.plus}
              添加资产
            </button>
          </div>
        </div>
        
        <!-- Refresh Status -->
        <div id="refresh-status" class="mb-6 hidden"></div>
        
        <!-- Import Status -->
        <div id="import-status" class="mb-6 hidden"></div>
        
        <!-- Asset List -->
        <div id="asset-list-container">
          <div class="flex justify-center items-center" style="height: 200px;">
            <div class="text-secondary">加载中...</div>
          </div>
        </div>
      </div>
    </div>
  `;

  const listContainer = container.querySelector('#asset-list-container');
  const importStatus = container.querySelector('#import-status');
  const refreshStatus = container.querySelector('#refresh-status');
  const refreshBtn = container.querySelector('#refresh-all-btn');
  const exportCsvBtn = container.querySelector('#export-csv-btn');

  // Refresh function
  const refreshList = async () => {
    await createAssetList(listContainer, refreshList);
  };

  // Refresh all prices button
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshStatus.classList.remove('hidden');

    refreshStatus.innerHTML = `
          <div class="alert alert-primary" style="display: flex; align-items: center; gap: 12px;">
            <span class="alert-icon">${icons.refresh}</span>
            <div>
              <div id="refresh-progress">正在准备刷新价格...</div>
              <div class="text-sm" style="opacity: 0.7; margin-top: 4px;">请稍等，每个股票间隔 1.5 秒以避免 API 限流</div>
            </div>
          </div>
        `;

    const progressEl = refreshStatus.querySelector('#refresh-progress');

    try {
      const result = await refreshAllPrices((current, total, name) => {
        progressEl.textContent = `正在刷新 (${current}/${total}): ${name}`;
      });

      if (result.total === 0) {
        refreshStatus.innerHTML = `
                  <div class="alert alert-warning">
                    <span class="alert-icon">${icons.warning}</span>
                    <div>没有找到需要刷新的股票资产（需要有股票代码的资产）</div>
                  </div>
                `;
      } else {
        refreshStatus.innerHTML = `
                  <div class="alert alert-success">
                    <span class="alert-icon">${icons.chart}</span>
                    <div>
                      价格刷新完成！成功更新 ${result.updated} 项
                      ${result.failed > 0 ? `，${result.failed} 项失败` : ''}
                    </div>
                  </div>
                `;
        await refreshList();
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
  });

  // Export CSV button
  exportCsvBtn.addEventListener('click', () => {
    downloadAssetsCSV();
  });

  // Add asset button
  container.querySelector('#add-asset-btn').addEventListener('click', () => {
    showAddAssetModal(refreshList);
  });

  // CSV import
  container.querySelector('#csv-import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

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
      } else {
        importStatus.innerHTML = `
          <div class="alert alert-warning">
            <span class="alert-icon">${icons.warning}</span>
            <div>
              没有成功导入任何资产。请检查 CSV 格式是否正确。
              <button class="btn btn-ghost btn-sm mt-2" id="download-sample">下载当前数据 CSV</button>
            </div>
          </div>
        `;
        importStatus.querySelector('#download-sample')?.addEventListener('click', downloadAssetsCSV);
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
            <button class="btn btn-ghost btn-sm mt-2" id="download-sample">下载当前数据 CSV</button>
          </div>
        </div>
      `;
      importStatus.querySelector('#download-sample')?.addEventListener('click', downloadAssetsCSV);
    }
  });

  // Initial load
  await refreshList();
}


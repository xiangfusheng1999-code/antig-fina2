/**
 * Assets Management Page
 */
import { assetService } from '../db/database.js';
import { icons } from '../components/navbar.js';
import { showAddAssetModal } from '../components/assetForm.js';
import { createAssetList } from '../components/assetList.js';
import { importFromCSV, downloadSampleCSV } from '../services/csvParser.js';
import { getStockQuote } from '../services/stockApi.js';
import { requireUnlock } from '../components/unlockDialog.js';

let hasAutoRefreshed = false;

/**
 * Refresh all stock prices
 * @param {Function} onProgress - Progress callback (current, total)
 * @returns {Promise<{updated: number, failed: number}>}
 */
async function refreshAllPrices(onProgress) {
  const assets = await assetService.getAll();

  // 兼容 CSV 导入未带 symbol 的情况，尝试从名称中提取
  const normalizeSymbol = (symbol, market) => {
    if (!symbol) return null;
    const trimmed = symbol.trim().toUpperCase();
    if (market === 'A股') {
      if (/^\d{6}\.(SS|SZ|SHH|SHZ)$/.test(trimmed)) return trimmed;
      if (/^\d{6}$/.test(trimmed)) return trimmed.startsWith('6') ? `${trimmed}.SS` : `${trimmed}.SZ`;
    }
    if (market === '港股') {
      if (/^\d{4,5}\.HK$/.test(trimmed)) return trimmed;
      if (/^\d{4,5}$/.test(trimmed)) return `${trimmed}.HK`;
    }
    return trimmed;
  };

  const extractSymbolFromName = (name) => {
    if (!name) return null;
    const match = name.match(/^\s*([A-Za-z0-9.\-]+)\s*[-–—]/);
    if (match && match[1]) return match[1];
    const leadingToken = name.match(/^\s*([A-Za-z0-9.\-]{2,})\s+/);
    if (leadingToken && leadingToken[1]) return leadingToken[1];
    if (/^[A-Za-z0-9.\-]+$/.test(name.trim())) return name.trim();
    if (/^\d{6}/.test(name.trim())) return name.trim().slice(0, 6);
    return null;
  };

  for (const asset of assets) {
    if (!asset.symbol && !['现金', '国债'].includes(asset.market)) {
      const inferred = normalizeSymbol(extractSymbolFromName(asset.name), asset.market);
      if (inferred) {
        await assetService.update(asset.id, { ...asset, symbol: inferred });
        asset.symbol = inferred;
      }
    }
  }

  // Filter assets that have stock symbols (stocks only, not cash/bonds)
  const stockAssets = assets.filter(asset =>
    asset.symbol &&
    !['现金', '国债'].includes(asset.market)
  );

  let updated = 0;
  let failed = 0;
  let unchanged = 0;
  const failedAssets = [];

  for (let i = 0; i < stockAssets.length; i++) {
    const asset = stockAssets[i];

    if (onProgress) {
      onProgress(i + 1, stockAssets.length, asset.name);
    }

    try {
      const quote = await getStockQuote(asset.symbol);

      if (quote && quote.price) {
        const oldPrice = asset.price;
        const newPrice = quote.price;

        // 只有价格实际发生变化时才更新
        if (Math.abs(newPrice - oldPrice) > 0.001) {
          await assetService.update(asset.id, {
            ...asset,
            price: newPrice
          });
          updated++;
          console.log(`[Refresh] Updated ${asset.symbol}: ${oldPrice} → ${newPrice}`);
        } else {
          unchanged++;
          console.log(`[Refresh] ${asset.symbol} price unchanged: ${oldPrice}`);
        }
      } else {
        failed++;
        failedAssets.push({ name: asset.name, symbol: asset.symbol, reason: '无法获取价格' });
        console.error(`[Refresh] Failed to get price for ${asset.symbol}`);
      }
    } catch (error) {
      console.error(`[Refresh] Error updating ${asset.symbol}:`, error);
      failed++;
      failedAssets.push({ name: asset.name, symbol: asset.symbol, reason: error.message });
    }

    // Rate limiting: wait 1 second between API calls (Sina API has relaxed limits)
    if (i < stockAssets.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  return { updated, failed, unchanged, total: stockAssets.length, failedAssets };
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
      });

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

  // Refresh function
  async function refreshList() {
    const assets = await assetService.getAll();
    await createAssetList(listContainer, refreshList, assets);
  }
  async function renderListFromAssets(assets) {
    await createAssetList(listContainer, refreshList, assets);
  }

  // Refresh all prices button
  refreshBtn.addEventListener('click', () => {
    requireUnlock(runRefreshAllPrices);
  });

  // Add asset button
  container.querySelector('#add-asset-btn').addEventListener('click', () => {
    requireUnlock(() => showAddAssetModal(refreshList));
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

  if (!hasAutoRefreshed) {
    hasAutoRefreshed = true;
    await runRefreshAllPrices();
  }
}


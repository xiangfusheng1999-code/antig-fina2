/**
 * @file settings.js
 * @brief 系统设置页面：实时汇率、AI 截图识别云端配置、数据备份与恢复
 */
import { assetService, exchangeRateService, cloudSettingsService } from '../db/database.js';
import { refreshExchangeRates, getExchangeRates, formatCurrency } from '../services/exchangeRate.js';
import { downloadSampleCSV } from '../services/csvParser.js';
import { testGeminiApiKey } from '../services/accountSyncService.js';
import { icons } from '../components/navbar.js';
import { requireUnlock } from '../components/unlockDialog.js';
import { snapshotService } from '../services/snapshotService.js';

/**
 * Export all assets to JSON file
 */
async function exportData() {
  try {
    const assets = await assetService.getAll();
    const rates = await exchangeRateService.getAll();
    const snapshots = await snapshotService.getAll();

    const exportData = {
      version: '1.1',
      exportedAt: new Date().toISOString(),
      assets: assets,
      exchangeRates: rates,
      snapshots: snapshots
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `财务数据备份_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    return { success: true, count: assets.length };
  } catch (error) {
    console.error('Export failed:', error);
    throw error;
  }
}

/**
 * Import assets from JSON file
 */
async function importData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = async (e) => {
      try {
        const data = JSON.parse(e.target.result);

        if (!data.assets || !Array.isArray(data.assets)) {
          throw new Error('无效的备份文件格式');
        }

        // Import assets
        let imported = 0;
        for (const asset of data.assets) {
          // Remove id to create new records
          const { id, ...assetData } = asset;
          await assetService.add(assetData);
          imported++;
        }

        // Import exchange rates if present
        if (data.exchangeRates && Array.isArray(data.exchangeRates)) {
          for (const rate of data.exchangeRates) {
            await exchangeRateService.set(rate.currency, rate.rate);
          }
        }

        // 兼容恢复历史资产快照
        if (data.snapshots && Array.isArray(data.snapshots) && data.snapshots.length > 0) {
          await snapshotService.bulkImport(data.snapshots);
        }

        resolve({ success: true, imported });
      } catch (error) {
        reject(error);
      }
    };

    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

/**
 * Render settings page
 */
export async function renderSettings(container, options = {}) {
  const rates = await getExchangeRates();
  const cachedRates = await exchangeRateService.getAll();
  const assets = await assetService.getAll();
  const cloudGeminiKey = await cloudSettingsService.getGeminiApiKey().catch(() => '');
  const iconsLocal = {
    refresh: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>',
    download: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    upload: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>',
    trash: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>',
    warning: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    activity: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>',
    terminal: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>'
  };

  const lastUpdate = cachedRates.length > 0
    ? new Date(cachedRates[0].updatedAt).toLocaleString('zh-CN')
    : '从未更新';

  // Default options
  const { mcpExpanded = false, mcpProxyMode = true } = options;

  container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header">
          <h1 class="page-title">系统设置</h1>
          <p class="page-subtitle">管理汇率基准、数据备份恢复与系统说明</p>
        </div>
        
        <div class="settings-grid">
          <!-- Exchange Rates -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">实时汇率</h3>
                <p class="card-subtitle">用于折算多币种资产为人民币</p>
              </div>
              <span class="badge badge-primary">OpenER API</span>
            </div>
            <div class="flex flex-col gap-4">
              <div class="rate-cards">
                <div class="rate-box">
                  <span class="rate-code">1 USD 兑 CNY</span>
                  <span class="rate-value">¥${rates.USD?.toFixed(4) || '-'}</span>
                </div>
                <div class="rate-box">
                  <span class="rate-code">1 HKD 兑 CNY</span>
                  <span class="rate-value">¥${rates.HKD?.toFixed(4) || '-'}</span>
                </div>
              </div>
              <div class="text-xs text-secondary">
                上次更新: ${lastUpdate}
              </div>
              
              <div class="flex gap-2">
                <button class="btn btn-secondary flex-1" id="refresh-rates">
                    ${iconsLocal.refresh}
                    刷新汇率
                </button>
                <button class="btn ${mcpExpanded ? 'btn-primary' : 'btn-outline'}" id="toggle-mcp-debug" title="Alpha Vantage MCP 调试">
                    ${iconsLocal.terminal}
                    MCP 调试
                </button>
              </div>

              <!-- Collapsible MCP Console -->
              <div id="mcp-debug-area" class="${mcpExpanded ? '' : 'hidden'}" style="border-top: 1px solid var(--color-border); padding-top: 1rem; margin-top: 0.25rem;">
                <div class="flex justify-between items-center mb-2">
                    <span class="text-sm font-medium">MCP 实时调试终端</span>
                    <button class="btn btn-sm btn-primary" id="run-mcp-test">
                        开始测试
                    </button>
                </div>
                <div class="mcp-console" id="mcp-console">
                    <div class="text-secondary mb-2" style="border-bottom: 1px solid var(--color-border); padding-bottom: 4px;">> 等待指令... (自动代理模式)</div>
                    <div id="mcp-logs" class="flex flex-col gap-1"></div>
                </div>
                <div class="text-xs text-secondary mt-2">
                    * 请求通过 Vite 开发服务器代理转发至 mcp.alphavantage.co（需配置环境变量 Key）。
                </div>
              </div>
            </div>
          </div>
          
          <!-- Cloud AI Key Settings -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">AI 截图识别配置</h3>
                <p class="card-subtitle">云端保存 Google AI Studio API Key，电脑与手机共享</p>
              </div>
              <span class="badge ${cloudGeminiKey ? 'badge-success' : 'badge-warning'}" id="gemini-config-badge">
                ${cloudGeminiKey ? '云端已配置' : '未配置'}
              </span>
            </div>
            <div class="flex flex-col gap-4">
              <div id="gemini-key-feedback" class="hidden"></div>
              <div class="form-group">
                <label class="form-label" for="gemini-api-key-input">Google AI Studio API Key</label>
                <div class="flex gap-2">
                  <input
                    type="password"
                    class="form-input flex-1"
                    id="gemini-api-key-input"
                    value="${cloudGeminiKey}"
                    placeholder="粘贴 AIza... 或 AQ.... 开头的 Key"
                    autocomplete="off"
                  >
                  <button type="button" class="btn btn-secondary btn-sm" id="toggle-gemini-key-vis">显示</button>
                </div>
              </div>
              <div class="flex gap-2">
                <button type="button" class="btn btn-primary flex-1" id="save-gemini-key">保存到云端</button>
                <button type="button" class="btn btn-secondary" id="test-gemini-key">测试连通性</button>
              </div>
              <div class="text-xs text-secondary">
                提示：保存后会同步至 Firestore 云端，手机浏览器打开「智能同步」即可直接粘贴截图识别持仓。
              </div>
            </div>
          </div>

          <!-- Data Backup -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">数据备份与恢复</h3>
                <p class="card-subtitle">导出或恢复全部持仓、汇率与历史快照</p>
              </div>
              <span class="badge badge-success font-mono">${assets.length} 项资产</span>
            </div>
            <div class="flex flex-col gap-4">
              <div class="alert alert-primary">
                <span class="alert-icon">${iconsLocal.activity}</span>
                <div>备份文件将完整包含当前持仓及历史收益快照，方便迁移或回滚。</div>
              </div>
              
              <div>
                <div class="font-medium text-sm mb-2">导出 JSON 备份</div>
                <button class="btn btn-primary" id="export-data" ${assets.length === 0 ? 'disabled' : ''}>
                  ${iconsLocal.download}
                  导出完整备份
                </button>
              </div>
              
              <hr style="border: none; border-top: 1px solid var(--color-border);">
              
              <div>
                <div class="font-medium text-sm mb-2">从备份文件恢复</div>
                <div class="file-input-wrapper" style="width: 100%;">
                  <input type="file" class="file-input" id="import-backup" accept=".json">
                  <label class="file-input-label" for="import-backup">
                    ${iconsLocal.upload}
                    点击或拖拽 JSON 备份文件
                  </label>
                </div>
              </div>
            </div>
          </div>
          
          <!-- Data Management -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">数据工具与清理</h3>
                <p class="card-subtitle">模板下载与危险操作区</p>
              </div>
            </div>
            <div class="flex flex-col gap-4">
              <div class="flex justify-between items-center gap-3">
                <div>
                  <div class="font-medium text-sm">CSV 导入模板</div>
                  <p class="text-xs text-secondary">获取标准列格式，快速批量导入持仓</p>
                </div>
                <button class="btn btn-secondary btn-sm" id="download-sample">
                  ${iconsLocal.download}
                  下载示例
                </button>
              </div>
              
              <hr style="border: none; border-top: 1px solid var(--color-border);">
              
              <div class="flex justify-between items-center gap-3">
                <div>
                  <div class="font-medium text-sm text-danger">清空云端持仓数据</div>
                  <p class="text-xs text-secondary">永久删除所有资产记录，不可恢复</p>
                </div>
                <button class="btn btn-danger btn-sm" id="clear-data">
                  ${iconsLocal.trash}
                  清空数据
                </button>
              </div>
            </div>
          </div>
          
          <!-- About -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">关于系统</h3>
                <p class="card-subtitle">Private Wealth Dashboard v2.0</p>
              </div>
              <span class="badge badge-bond">云端同步</span>
            </div>
            <div class="flex flex-col gap-2 text-sm text-secondary">
              <p><strong style="color: var(--color-text-primary);">个人跨市场财务汇总 Dashboard</strong></p>
              <p>数据源：腾讯 Smartbox/Gtimg 主源 + 新浪财经兜底（A股 / 港股 / 美股），OpenER 实时汇率。</p>
              <p>存储与自动化：Firestore 云端同步 + 每日 06:30（北京时间）云端自动快照 + 页面打开自动刷新。</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  // --- Event Listeners ---

  // Toggle MCP Debug
  container.querySelector('#toggle-mcp-debug')?.addEventListener('click', () => {
    const area = container.querySelector('#mcp-debug-area');
    const isHidden = area.classList.toggle('hidden');

    const btn = container.querySelector('#toggle-mcp-debug');
    if (isHidden) {
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-outline');
    } else {
      btn.classList.remove('btn-outline');
      btn.classList.add('btn-primary');
    }
  });

  // Run MCP Test (Real)
  container.querySelector('#run-mcp-test')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const logsDiv = container.querySelector('#mcp-logs');
    const consoleDiv = container.querySelector('#mcp-console');

    btn.disabled = true;
    btn.textContent = '测试中...';
    logsDiv.innerHTML = '';

    const log = (msg, color = '#d4d4d4') => {
      const div = document.createElement('div');
      div.style.color = color;
      div.textContent = msg;
      logsDiv.appendChild(div);
      consoleDiv.scrollTop = consoleDiv.scrollHeight;
    };

    const appendCode = (code) => {
      const pre = document.createElement('pre');
      pre.style.color = '#b5cea8';
      pre.style.margin = '4px 0';
      pre.style.fontSize = '11px';
      pre.textContent = typeof code === 'string' ? code : JSON.stringify(code, null, 2);
      logsDiv.appendChild(pre);
    };

    try {
      // Use Vite proxy path
      const baseUrl = '/mcp-proxy';

      log(`开始 MCP 连接测试 (Vite Proxy)...`, '#9cdcfe');
      /** @brief 从环境变量读取可选的 Alpha Vantage Key，未配置时提示已切换免费数据源 */
      const apiKey = import.meta.env.VITE_ALPHA_VANTAGE_API_KEY || '';
      if (!apiKey) {
        log('⚠️ 未配置 VITE_ALPHA_VANTAGE_API_KEY（项目已切换为免费腾讯/新浪与 OpenER 数据源，不再内置 Alpha Vantage Key）。', '#dcdcaa');
        return;
      }
      const MCP_URL = `${baseUrl}?apikey=${encodeURIComponent(apiKey)}`;

      // 1. Initialize
      log(`\n> POST /initialize`, '#ce9178');
      const initPayload = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'antig-fina-client', version: '1.0.0' }
        }
      };

      const initResp = await fetch(MCP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(initPayload)
      });

      if (!initResp.ok) {
        const errText = await initResp.text().catch(() => '');
        throw new Error(`HTTP Error: ${initResp.status} ${errText}`);
      }

      const initResult = await initResp.json();
      log('< Response:', '#6a9955');
      appendCode(initResult);

      // 2. List Tools
      log(`\n> POST /tools/list`, '#ce9178');
      const listPayload = {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {}
      };
      const listResp = await fetch(MCP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(listPayload)
      });
      const listResult = await listResp.json();
      log('< Response (Tools Count: ' + (listResult.result?.tools?.length || 0) + '):', '#6a9955');

      // 3. Call Tool
      log(`\n> POST /tools/call (CURRENCY_EXCHANGE_RATE)`, '#ce9178');
      const callPayload = {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'CURRENCY_EXCHANGE_RATE',
          arguments: { from_currency: 'USD', to_currency: 'CNY' }
        }
      };

      const callResp = await fetch(MCP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callPayload)
      });
      const callResult = await callResp.json();
      log('< Response:', '#6a9955');
      appendCode(callResult);

      log('\n测试完成。', '#9cdcfe');

    } catch (error) {
      log('\n!! 发生错误 !!', '#f14c4c');
      log(error.toString(), '#f14c4c');
      if (error.message.includes('404')) {
        log('提示: 如果收到 404，请确认已重启开发服务器以加载新的代理配置。', '#dcdcaa');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '开始测试';
    }
  });

  // Refresh rates button
  container.querySelector('#refresh-rates')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const originalText = btn.innerHTML;

    // Capture current state before locking UI
    const isMcpVisible = !container.querySelector('#mcp-debug-area').classList.contains('hidden');

    btn.disabled = true;
    btn.innerHTML = `${iconsLocal.refresh} 刷新中...`;

    try {
      await refreshExchangeRates();
      // Re-render page to show new rates, passing state (no proxy toggle anymore)
      await renderSettings(container, { mcpExpanded: isMcpVisible });
    } catch (error) {
      console.error('Failed to refresh rates:', error);
      alert('刷新汇率失败，请稍后重试');
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  });

  // Export data button
  container.querySelector('#export-data')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = `${iconsLocal.download} 导出中...`;

    try {
      const result = await exportData();
      alert(`成功导出 ${result.count} 项资产数据`);
    } catch (error) {
      console.error('Export failed:', error);
      alert('导出失败，请重试');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${iconsLocal.download} 导出备份`;
    }
  });

  // Import backup file
  container.querySelector('#import-backup')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (confirm(`确定要从 "${file.name}" 恢复数据吗？这将添加备份中的资产到当前列表。`)) {
      try {
        const result = await importData(file);
        alert(`成功恢复 ${result.imported} 项资产数据`);
        // Re-render page to update asset count
        await renderSettings(container);
      } catch (error) {
        console.error('Import failed:', error);
        alert(`恢复失败: ${error.message}`);
      }
    }

    // Clear file input
    e.target.value = '';
  });

  // Download sample button
  container.querySelector('#download-sample')?.addEventListener('click', () => {
    downloadSampleCSV();
  });

  // Clear data button
  container.querySelector('#clear-data')?.addEventListener('click', async () => {
    requireUnlock(() => {
      if (confirm('确定要清空所有资产数据吗？此操作不可恢复！')) {
        if (confirm('再次确认：这将删除所有资产记录，确定继续吗？')) {
          (async () => {
            try {
              await assetService.clearAll();
              alert('数据已清空');
              // Navigate to dashboard
              window.dispatchEvent(new CustomEvent('navigate', { detail: 'dashboard' }));
            } catch (error) {
              console.error('Failed to clear data:', error);
              alert('清空数据失败');
            }
          })();
        }
      }
    });
  });

  // Toggle Gemini Key visibility
  const geminiKeyInput = container.querySelector('#gemini-api-key-input');
  const geminiFeedbackEl = container.querySelector('#gemini-key-feedback');
  const geminiBadgeEl = container.querySelector('#gemini-config-badge');

  const showGeminiFeedback = (msg, type = 'primary') => {
    if (!geminiFeedbackEl) return;
    geminiFeedbackEl.className = `alert alert-${type}`;
    geminiFeedbackEl.textContent = msg;
    geminiFeedbackEl.classList.remove('hidden');
  };

  container.querySelector('#toggle-gemini-key-vis')?.addEventListener('click', (e) => {
    if (!geminiKeyInput) return;
    const isPassword = geminiKeyInput.type === 'password';
    geminiKeyInput.type = isPassword ? 'text' : 'password';
    e.currentTarget.textContent = isPassword ? '隐藏' : '显示';
  });

  // Save Gemini API Key to cloud
  container.querySelector('#save-gemini-key')?.addEventListener('click', () => {
    requireUnlock(async () => {
      const btn = container.querySelector('#save-gemini-key');
      const nextKey = geminiKeyInput?.value?.trim() || '';
      btn.disabled = true;
      btn.textContent = '保存中...';
      try {
        await cloudSettingsService.setGeminiApiKey(nextKey);
        if (geminiBadgeEl) {
          geminiBadgeEl.className = `badge ${nextKey ? 'badge-success' : 'badge-warning'}`;
          geminiBadgeEl.textContent = nextKey ? '云端已配置' : '未配置';
        }
        showGeminiFeedback(
          nextKey ? 'API Key 已保存到云端 Firestore，手机端可直接使用。' : '已清空云端 API Key。',
          'success'
        );
      } catch (error) {
        showGeminiFeedback(`保存失败: ${error.message}`, 'danger');
      } finally {
        btn.disabled = false;
        btn.textContent = '保存到云端';
      }
    });
  });

  // Test Gemini API Key connectivity
  container.querySelector('#test-gemini-key')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const nextKey = geminiKeyInput?.value?.trim() || '';
    btn.disabled = true;
    btn.textContent = '测试中...';
    try {
      const result = await testGeminiApiKey(nextKey);
      showGeminiFeedback(result.message, result.ok ? 'success' : 'warning');
    } catch (error) {
      showGeminiFeedback(`连通性检测失败: ${error.message}`, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '测试连通性';
    }
  });
}

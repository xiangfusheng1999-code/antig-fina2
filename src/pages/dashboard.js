/**
 * @file dashboard.js
 * @brief 资产总览页面：Hero 资产总览、全宽总资产走势图、日/月/年收益走势图与分布分析
 */
import { assetService } from '../db/database.js';
import { convertToCNY, formatCurrency, getExchangeRates } from '../services/exchangeRate.js';
import { decodeUnicodeEscapes } from '../services/stockApi.js';
import { icons } from '../components/navbar.js';
import {
    createPieChart,
    createChartLegend,
    createAssetTrendChart,
    createProfitTrendChart
} from '../components/charts.js';
import {
    snapshotService,
    getLocalDateKey,
    filterSnapshotsByRange,
    calculateProfitSeries,
    calculateAnnualizedStats,
    recordTodaySnapshot
} from '../services/snapshotService.js';
import { showSnapshotManagerModal } from '../components/snapshotModal.js';
import { requireUnlock } from '../components/unlockDialog.js';

const RISK_THRESHOLDS = {
    singleAsset: 0.30,
    singleMarket: 0.50,
    riskAssetRatio: 0.80
};

// 保留用户的交互选择，避免实时数据刷新重置 Tab
const dashboardState = {
    trendRange: '30d',
    profitPeriod: 'day',
    profitMetric: 'amount',
    lastSyncDetail: null,
    hasAutoRecordedToday: false
};

let activeRefreshStatusHandler = null;
let activeThemeChangedHandler = null;

/**
 * @brief 渲染同步状态胶囊内容
 * @param {HTMLElement|null} el 状态容器元素
 * @param {Object|null} detail 状态详情
 */
function updateSyncPill(el, detail) {
    if (!el || !detail) return;
    el.className = `sync-pill ${detail.status || ''}`;
    el.textContent = detail.message || '准备同步...';
}

/**
 * @brief 计算最近一期收益变动，用于 Hero 卡片展示
 * @param {Array<Object>} snapshots 历史快照数组
 * @return {Object|null} 最新一期日收益摘要或 null
 */
function getLatestDailyDelta(snapshots = []) {
    const { items } = calculateProfitSeries(snapshots, 'day');
    if (items.length === 0) return null;
    return items[items.length - 1];
}

/**
 * @brief 渲染总览页（Hero 资产总览、全宽走势图、配置饼图与持仓明细）
 * @param {HTMLElement} container 页面挂载容器
 */
export async function renderDashboard(container) {
    container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header flex justify-between items-center" style="flex-wrap: wrap; gap: 12px;">
          <div>
            <h1 class="page-title">资产总览</h1>
            <p class="page-subtitle">跨市场资产配置、历史净值与收益表现</p>
          </div>
          <div id="sync-status-pill" class="sync-pill">准备同步行情...</div>
        </div>
        
        <div id="dashboard-content">
          <div class="page-loading">
            <div class="loading-spinner"></div>
            <span class="text-secondary text-sm">正在加载资产总览...</span>
          </div>
        </div>
      </div>
    </div>
  `;

    const syncPillEl = container.querySelector('#sync-status-pill');
    if (dashboardState.lastSyncDetail) {
        updateSyncPill(syncPillEl, dashboardState.lastSyncDetail);
    }

    if (activeRefreshStatusHandler) {
        window.removeEventListener('app:refresh-status', activeRefreshStatusHandler);
    }
    activeRefreshStatusHandler = (event) => {
        dashboardState.lastSyncDetail = event.detail;
        if (container.isConnected) {
            updateSyncPill(container.querySelector('#sync-status-pill'), event.detail);
        }
    };
    window.addEventListener('app:refresh-status', activeRefreshStatusHandler);

    const contentContainer = container.querySelector('#dashboard-content');
    let latestAssets = [];
    let latestTotals = null;
    let latestSnapshots = [];
    let latestByMarket = {};
    let latestTop10Assets = {};

    /**
     * @brief 渲染饼图区域（用于初始绘制与主题切换重绘）
     */
    const renderPieSection = () => {
        const marketCanvas = contentContainer.querySelector('#market-chart');
        const assetCanvas = contentContainer.querySelector('#asset-chart');
        if (!marketCanvas || !assetCanvas) return;

        createPieChart(marketCanvas, latestByMarket);
        const marketLegend = contentContainer.querySelector('#market-legend');
        if (marketLegend) marketLegend.innerHTML = createChartLegend(latestByMarket);

        createPieChart(assetCanvas, latestTop10Assets);
        const assetLegend = contentContainer.querySelector('#asset-legend');
        if (assetLegend) assetLegend.innerHTML = createChartLegend(latestTop10Assets);
    };

    /**
     * @brief 仅重绘趋势与收益走势区域（不重置饼图与用户选中的周期 Tab）
     */
    const renderTrendSection = () => {
        const assetChartWrap = contentContainer.querySelector('#asset-trend-body');
        const profitChartWrap = contentContainer.querySelector('#profit-trend-body');
        if (!assetChartWrap || !profitChartWrap) return;

        contentContainer.querySelectorAll('[data-trend-range]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.trendRange === dashboardState.trendRange);
        });
        contentContainer.querySelectorAll('[data-profit-period]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.profitPeriod === dashboardState.profitPeriod);
        });
        contentContainer.querySelectorAll('[data-profit-metric]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.profitMetric === dashboardState.profitMetric);
        });

        // 刷新 Hero 卡片最新一期涨跌胶囊
        const heroDeltaEl = contentContainer.querySelector('#hero-delta-pill');
        if (heroDeltaEl) {
            const latestDelta = getLatestDailyDelta(latestSnapshots);
            if (latestDelta) {
                const sign = latestDelta.profit > 0 ? '+' : '';
                const pctSign = latestDelta.returnPct > 0 ? '+' : '';
                const dirClass = latestDelta.profit > 0 ? 'up' : (latestDelta.profit < 0 ? 'down' : '');
                heroDeltaEl.className = `hero-delta-pill ${dirClass}`;
                heroDeltaEl.textContent = `最新期 ${sign}${formatCurrency(latestDelta.profit, 'CNY')} (${pctSign}${latestDelta.returnPct.toFixed(2)}%)`;
            } else {
                heroDeltaEl.className = 'hero-delta-pill';
                heroDeltaEl.textContent = `已记录 ${latestSnapshots.length} 天快照`;
            }
        }

        // 刷新 Hero 卡片年化收益率指标
        const annValueEl = contentContainer.querySelector('#hero-annualized-value');
        const annSubEl = contentContainer.querySelector('#hero-annualized-sub');
        if (annValueEl && annSubEl) {
            const annStats = calculateAnnualizedStats(latestSnapshots);
            if (annStats.snapshotCount < 2 || annStats.spanDays === 0) {
                annValueEl.className = 'metric-tile-value text-secondary';
                annValueEl.textContent = '--';
                annSubEl.textContent = '需至少 2 天快照';
            } else if (annStats.isShortSpan) {
                const cumSign = annStats.twrReturnPct > 0 ? '+' : '';
                annValueEl.className = 'metric-tile-value text-secondary';
                annValueEl.style.fontSize = '1.25rem';
                annValueEl.textContent = '待满7天';
                annSubEl.textContent = `已统计 ${annStats.spanDays} 天 · 累计 ${cumSign}${annStats.twrReturnPct.toFixed(2)}%`;
            } else {
                const annVal = annStats.annualizedReturnPct;
                const annSign = annVal > 0 ? '+' : '';
                const cumSign = annStats.twrReturnPct > 0 ? '+' : '';
                const annColor = annVal > 0 ? 'text-danger' : (annVal < 0 ? 'text-success' : '');
                annValueEl.style.fontSize = '';
                annValueEl.className = `metric-tile-value ${annColor}`;
                annValueEl.textContent = `${annSign}${annVal.toFixed(2)}%`;
                const shortHint = annStats.spanDays < 30 ? ' · 短期推算' : '';
                annSubEl.textContent = `统计 ${annStats.spanDays} 天 · 累计 ${cumSign}${annStats.twrReturnPct.toFixed(2)}%${shortHint}`;
            }
        }

        // 1. 渲染总资产走势图
        const filteredSnaps = filterSnapshotsByRange(latestSnapshots, dashboardState.trendRange);
        if (filteredSnaps.length === 0) {
            assetChartWrap.innerHTML = `
              <div class="flex flex-col items-center justify-center text-secondary" style="height: 280px; gap: 10px;">
                <div>暂无历史资产快照，刷新行情或点击“管理快照”可立即补录。</div>
              </div>
            `;
        } else {
            assetChartWrap.innerHTML = '<div class="chart-container-tall"><canvas id="asset-trend-chart"></canvas></div>';
            createAssetTrendChart(assetChartWrap.querySelector('#asset-trend-chart'), filteredSnaps);
        }

        // 2. 渲染日/月/年收益走势图
        const { items, summary } = calculateProfitSeries(latestSnapshots, dashboardState.profitPeriod);
        const periodLabels = { day: '日', month: '月', year: '年' };
        const periodName = periodLabels[dashboardState.profitPeriod] || '日';

        if (items.length === 0) {
            profitChartWrap.innerHTML = `
              <div class="flex flex-col items-center justify-center text-secondary text-center" style="height: 280px; gap: 12px; padding: 0 16px;">
                <div>当前已记录 <strong>${latestSnapshots.length}</strong> 天快照，至少需要 <strong>2 个</strong>不同日期（或跨${periodName}）快照才能计算${periodName}收益走势。</div>
                <button type="button" class="btn btn-secondary btn-sm" id="quick-backfill-btn">立即补录历史快照</button>
              </div>
            `;
            profitChartWrap.querySelector('#quick-backfill-btn')?.addEventListener('click', () => {
                requireUnlock(() => showSnapshotManagerModal(latestTotals, latestSnapshots));
            });
            return;
        }

        const totalSign = summary.totalProfit > 0 ? '+' : '';
        const pctSign = summary.totalReturnPct > 0 ? '+' : '';
        const profitColorClass = summary.totalProfit > 0
            ? 'text-danger'
            : (summary.totalProfit < 0 ? 'text-success' : 'text-secondary');

        let windowAnnText = '不足7天';
        let windowAnnClass = 'text-secondary';
        if (!summary.isShortSpan && summary.annualizedReturnPct !== null) {
            const wSign = summary.annualizedReturnPct > 0 ? '+' : '';
            windowAnnText = `${wSign}${summary.annualizedReturnPct.toFixed(2)}%`;
            windowAnnClass = summary.annualizedReturnPct > 0
                ? 'text-danger'
                : (summary.annualizedReturnPct < 0 ? 'text-success' : 'text-secondary');
        }

        profitChartWrap.innerHTML = `
          <div class="profit-summary-bar">
            <div class="profit-summary-item">
              <span class="text-secondary">区间累计收益</span>
              <strong class="${profitColorClass}">${totalSign}${formatCurrency(summary.totalProfit, 'CNY')}</strong>
            </div>
            <div class="profit-summary-item">
              <span class="text-secondary">区间累计收益率</span>
              <strong class="${profitColorClass}">${pctSign}${summary.totalReturnPct.toFixed(2)}%</strong>
            </div>
            <div class="profit-summary-item">
              <span class="text-secondary">折合年化收益率</span>
              <strong class="${windowAnnClass}">${windowAnnText}</strong>
            </div>
            <div class="profit-summary-item">
              <span class="text-secondary">盈利${periodName}数 / 胜率</span>
              <strong>${summary.winCount} / ${summary.totalCount} (${summary.winRate.toFixed(1)}%)</strong>
            </div>
          </div>
          <div class="chart-container-tall"><canvas id="profit-trend-chart"></canvas></div>
        `;

        createProfitTrendChart(
            profitChartWrap.querySelector('#profit-trend-chart'),
            items,
            dashboardState.profitMetric
        );
    };

    if (activeThemeChangedHandler) {
        window.removeEventListener('app:theme-changed', activeThemeChangedHandler);
    }
    activeThemeChangedHandler = () => {
        if (container.isConnected) {
            renderTrendSection();
            renderPieSection();
        }
    };
    window.addEventListener('app:theme-changed', activeThemeChangedHandler);

    const renderWithAssets = async (assets) => {
        latestAssets = assets || [];

        if (!latestAssets || latestAssets.length === 0) {
            contentContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icons.chart}</div>
          <h3 class="empty-state-title">暂无资产数据</h3>
          <p class="empty-state-text">请先在“资产管理”页面添加您的股票、现金或国债持仓</p>
          <button class="btn btn-primary" id="go-to-assets">
            ${icons.plus}
            添加资产
          </button>
        </div>
      `;

            contentContainer.querySelector('#go-to-assets')?.addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('navigate', { detail: 'assets' }));
            });
            return;
        }

        const { totalCNY, byMarket, byAsset, riskMetrics } = await calculateAssetData(latestAssets);
        latestTotals = { totalCNY, byMarket, assetCount: latestAssets.length };
        latestByMarket = byMarket;

        const top10Assets = {};
        const sortedAssets = Object.entries(byAsset).sort((a, b) => b[1] - a[1]).slice(0, 10);
        sortedAssets.forEach(([name, value]) => {
            top10Assets[name] = value;
        });
        latestTop10Assets = top10Assets;

        // 今日尚无快照时自动补记一条
        const todayKey = getLocalDateKey();
        if (!dashboardState.hasAutoRecordedToday && !latestSnapshots.some(s => s.date === todayKey)) {
            dashboardState.hasAutoRecordedToday = true;
            getExchangeRates()
                .then(rates => recordTodaySnapshot(latestAssets, rates, 'dashboard_auto'))
                .catch(err => console.error('Auto record today snapshot failed:', err));
        }

        const riskPct = (riskMetrics.riskAssetRatio * 100).toFixed(1);
        const safePct = (riskMetrics.safeAssetRatio * 100).toFixed(1);
        const riskWarn = riskMetrics.riskAssetRatio > RISK_THRESHOLDS.riskAssetRatio;

        contentContainer.innerHTML = `
      <!-- Hero 总资产横幅 -->
      <div class="hero-wealth-card mb-6">
        <div class="hero-main">
          <span class="hero-label">总净资产 · NET WORTH (CNY)</span>
          <div class="hero-amount">${formatCurrency(totalCNY, 'CNY')}</div>
          <div class="hero-subrow">
            <span class="badge badge-primary font-mono">${formatCurrencyShort(totalCNY)}</span>
            <span id="hero-delta-pill" class="hero-delta-pill">已记录 ${latestSnapshots.length} 天快照</span>
          </div>
          <div class="hero-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="manage-snapshots-btn">
              ${icons.chart}
              管理历史快照
            </button>
            <button type="button" class="btn btn-ghost btn-sm" id="goto-assets-btn">
              前往调仓 →
            </button>
          </div>
        </div>

        <div class="hero-metrics-grid">
          <div class="metric-tile">
            <span class="metric-tile-label">年化收益率 (TWR)</span>
            <span class="metric-tile-value text-secondary" id="hero-annualized-value">--</span>
            <span class="metric-tile-sub" id="hero-annualized-sub">正在计算历史跨度</span>
          </div>

          <div class="metric-tile">
            <span class="metric-tile-label">持有资产</span>
            <span class="metric-tile-value">${latestAssets.length}</span>
            <span class="metric-tile-sub">覆盖 ${Object.keys(byMarket).length} 个市场</span>
          </div>

          <div class="metric-tile">
            <span class="metric-tile-label">风险资产占比</span>
            <span class="metric-tile-value ${riskWarn ? 'text-warning' : ''}">${riskPct}%</span>
            <div class="progress-track">
              <div class="progress-fill ${riskWarn ? 'warning' : ''}" style="width: ${Math.min(100, Number(riskPct))}%"></div>
            </div>
            <span class="metric-tile-sub">股票类资产</span>
          </div>

          <div class="metric-tile">
            <span class="metric-tile-label">稳健防御占比</span>
            <span class="metric-tile-value text-success">${safePct}%</span>
            <div class="progress-track">
              <div class="progress-fill safe" style="width: ${Math.min(100, Number(safePct))}%"></div>
            </div>
            <span class="metric-tile-sub">现金 + 国债</span>
          </div>
        </div>
      </div>

      <!-- Risk Alerts -->
      <div id="risk-alerts" class="mb-6"></div>

      <!-- 全宽双走势图卡片 -->
      <div class="flex flex-col gap-5 mb-6">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">总资产走势</h3>
              <p class="card-subtitle">按日记录的净资产历史曲线，支持悬浮查看当日收益与净转入</p>
            </div>
            <div class="trend-controls">
              <div class="segmented-control">
                <button type="button" class="segmented-btn" data-trend-range="30d">近30天</button>
                <button type="button" class="segmented-btn" data-trend-range="90d">近90天</button>
                <button type="button" class="segmented-btn" data-trend-range="1y">近1年</button>
                <button type="button" class="segmented-btn" data-trend-range="all">全部</button>
              </div>
            </div>
          </div>
          <div id="asset-trend-body"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">收益走势</h3>
              <p class="card-subtitle">按日 / 月 / 年聚合表现，已自动剔除本金净转入（红涨绿跌）</p>
            </div>
            <div class="trend-controls">
              <div class="segmented-control">
                <button type="button" class="segmented-btn" data-profit-period="day">日</button>
                <button type="button" class="segmented-btn" data-profit-period="month">月</button>
                <button type="button" class="segmented-btn" data-profit-period="year">年</button>
              </div>
              <div class="segmented-control">
                <button type="button" class="segmented-btn" data-profit-metric="amount">收益额</button>
                <button type="button" class="segmented-btn" data-profit-metric="percent">收益率</button>
              </div>
            </div>
          </div>
          <div id="profit-trend-body"></div>
        </div>
      </div>

      <!-- 配置分布饼图 -->
      <div class="grid-charts">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">市场分布</h3>
              <p class="card-subtitle">跨市场敞口配置比例</p>
            </div>
          </div>
          <div class="chart-container">
            <canvas id="market-chart"></canvas>
          </div>
          <div class="chart-legend" id="market-legend"></div>
        </div>
        
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">持仓分布 (Top 10)</h3>
              <p class="card-subtitle">前十大重仓资产权重</p>
            </div>
          </div>
          <div class="chart-container">
            <canvas id="asset-chart"></canvas>
          </div>
          <div class="chart-legend" id="asset-legend"></div>
        </div>
      </div>
      
      <!-- 持仓明细 -->
      <div class="card mt-6">
        <div class="card-header">
          <div>
            <h3 class="card-title">重点持仓明细</h3>
            <p class="card-subtitle">按人民币折算市值降序排列（展示前 10 项）</p>
          </div>
        </div>
        <div class="table-container">
          <table class="table">
            <thead>
              <tr>
                <th>资产名称</th>
                <th>市场</th>
                <th class="text-right">市值 (CNY)</th>
                <th class="text-right">仓位占比</th>
              </tr>
            </thead>
            <tbody>
              ${latestAssets
                .sort((a, b) => b.valueCNY - a.valueCNY)
                .slice(0, 10)
                .map(asset => {
                    const pct = totalCNY > 0 ? (asset.valueCNY / totalCNY) * 100 : 0;
                    return `
                  <tr>
                    <td class="font-medium">${decodeUnicodeEscapes(asset.name)}</td>
                    <td><span class="badge badge-${getMarketBadgeColor(asset.market)}">${asset.market}</span></td>
                    <td class="text-right font-mono">${formatCurrency(asset.valueCNY, 'CNY')}</td>
                    <td class="text-right">
                      <div class="ratio-cell">
                        <div class="ratio-bar">
                          <div class="ratio-bar-fill" style="width: ${Math.min(100, pct)}%"></div>
                        </div>
                        <span class="font-mono" style="min-width: 46px;">${pct.toFixed(1)}%</span>
                      </div>
                    </td>
                  </tr>
                `;
                }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

        contentContainer.querySelectorAll('[data-trend-range]').forEach(btn => {
            btn.addEventListener('click', () => {
                dashboardState.trendRange = btn.dataset.trendRange;
                renderTrendSection();
            });
        });

        contentContainer.querySelectorAll('[data-profit-period]').forEach(btn => {
            btn.addEventListener('click', () => {
                dashboardState.profitPeriod = btn.dataset.profitPeriod;
                renderTrendSection();
            });
        });

        contentContainer.querySelectorAll('[data-profit-metric]').forEach(btn => {
            btn.addEventListener('click', () => {
                dashboardState.profitMetric = btn.dataset.profitMetric;
                renderTrendSection();
            });
        });

        contentContainer.querySelector('#manage-snapshots-btn')?.addEventListener('click', () => {
            requireUnlock(() => showSnapshotManagerModal(latestTotals, latestSnapshots));
        });

        contentContainer.querySelector('#goto-assets-btn')?.addEventListener('click', () => {
            window.dispatchEvent(new CustomEvent('navigate', { detail: 'assets' }));
        });

        renderRiskAlerts(contentContainer.querySelector('#risk-alerts'), riskMetrics);
        renderTrendSection();
        renderPieSection();
    };

    const renderError = (error) => {
        console.error('Failed to render dashboard:', error);
        contentContainer.innerHTML = `
      <div class="alert alert-danger">
        <span class="alert-icon">${icons.warning}</span>
        <div>加载数据失败: ${error.message}</div>
      </div>
    `;
    };

    try {
        const [assets, snapshots] = await Promise.all([
            assetService.getAll(),
            snapshotService.getAll().catch(() => [])
        ]);
        latestSnapshots = snapshots;
        await renderWithAssets(assets);
    } catch (error) {
        renderError(error);
    }

    assetService.subscribe((assets) => {
        renderWithAssets(assets).catch(renderError);
    });

    snapshotService.subscribe((snapshots) => {
        latestSnapshots = snapshots;
        if (container.isConnected) {
            renderTrendSection();
        }
    });
}

/**
 * @brief 计算资产汇总数据与集中度风险指标
 * @param {Array<Object>} assets 资产列表
 * @return {Promise<Object>} 汇总指标对象
 */
async function calculateAssetData(assets) {
    let totalCNY = 0;
    const byMarket = {};
    const byAsset = {};

    for (const asset of assets) {
        const value = asset.quantity * asset.price;
        const valueCNY = await convertToCNY(value, asset.currency);
        asset.valueCNY = valueCNY;

        totalCNY += valueCNY;
        byMarket[asset.market] = (byMarket[asset.market] || 0) + valueCNY;
        byAsset[decodeUnicodeEscapes(asset.name)] = (byAsset[decodeUnicodeEscapes(asset.name)] || 0) + valueCNY;
    }

    const riskAssets = ['A股', '美股', '港股'];
    const safeAssets = ['现金', '国债'];

    let riskTotal = 0;
    let safeTotal = 0;

    for (const [market, value] of Object.entries(byMarket)) {
        if (riskAssets.includes(market)) {
            riskTotal += value;
        } else if (safeAssets.includes(market)) {
            safeTotal += value;
        }
    }

    const concentrationRisks = [];

    for (const [name, value] of Object.entries(byAsset)) {
        const ratio = totalCNY > 0 ? value / totalCNY : 0;
        if (ratio > RISK_THRESHOLDS.singleAsset) {
            concentrationRisks.push({
                type: 'asset',
                name,
                ratio,
                threshold: RISK_THRESHOLDS.singleAsset
            });
        }
    }

    for (const [market, value] of Object.entries(byMarket)) {
        const ratio = totalCNY > 0 ? value / totalCNY : 0;
        if (ratio > RISK_THRESHOLDS.singleMarket) {
            concentrationRisks.push({
                type: 'market',
                name: market,
                ratio,
                threshold: RISK_THRESHOLDS.singleMarket
            });
        }
    }

    const riskMetrics = {
        riskAssetRatio: totalCNY > 0 ? riskTotal / totalCNY : 0,
        safeAssetRatio: totalCNY > 0 ? safeTotal / totalCNY : 0,
        concentrationRisks
    };

    return { totalCNY, byMarket, byAsset, riskMetrics };
}

/**
 * @brief 渲染风险集中度提示条
 * @param {HTMLElement} container 提示容器
 * @param {Object} riskMetrics 风险指标对象
 */
function renderRiskAlerts(container, riskMetrics) {
    const alerts = [];

    if (riskMetrics.riskAssetRatio > RISK_THRESHOLDS.riskAssetRatio) {
        alerts.push({
            type: 'warning',
            message: `风险资产占比过高 (${(riskMetrics.riskAssetRatio * 100).toFixed(1)}%)，建议适当配置无风险资产`
        });
    }

    for (const risk of riskMetrics.concentrationRisks) {
        if (risk.type === 'asset') {
            alerts.push({
                type: 'warning',
                message: `“${risk.name}” 占比 ${(risk.ratio * 100).toFixed(1)}%，超过单一资产 ${(risk.threshold * 100)}% 警戒线`
            });
        } else if (risk.type === 'market') {
            alerts.push({
                type: 'warning',
                message: `${risk.name}市场占比 ${(risk.ratio * 100).toFixed(1)}%，超过单一市场 ${(risk.threshold * 100)}% 警戒线`
            });
        }
    }

    if (alerts.length === 0) {
        container.innerHTML = `
      <div class="alert alert-success">
        <span class="alert-icon">${icons.chart}</span>
        <div>资产配置结构均衡，未发现单一标的配置超限风险</div>
      </div>
    `;
        return;
    }

    container.innerHTML = alerts.map(alert => `
    <div class="alert alert-${alert.type} mb-3">
      <span class="alert-icon">${icons.warning}</span>
      <div>${alert.message}</div>
    </div>
  `).join('');
}

/**
 * @brief 获取市场徽章颜色后缀
 * @param {string} market 市场名称
 * @return {string} 样式后缀
 */
function getMarketBadgeColor(market) {
    const colors = {
        'A股': 'a-share',
        '美股': 'us-stock',
        '港股': 'hk-stock',
        '现金': 'cash',
        '国债': 'bond'
    };
    return colors[market] || 'primary';
}

/**
 * @brief 格式化简短人民币金额
 * @param {number} amount 金额
 * @return {string} 格式化字符串
 */
function formatCurrencyShort(amount) {
    if (amount >= 100000000) {
        return `¥${(amount / 100000000).toFixed(2)}亿`;
    } else if (amount >= 10000) {
        return `¥${(amount / 10000).toFixed(2)}万`;
    } else {
        return `¥${amount.toFixed(2)}`;
    }
}

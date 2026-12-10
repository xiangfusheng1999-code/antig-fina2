/**
 * @file dashboard.js
 * @brief 资产总览页面：Hero 资产总览、全宽总资产走势图、日/月/年收益走势图与分布分析
 */
import { assetService, cloudSettingsService } from '../db/database.js';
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
import { buildDashboardViewData, isCashAsset } from '../services/assetGrouping.js';
import { normalizeMarketCategory } from '../services/accountSyncService.js';
import {
    DEFAULT_DASHBOARD_SECTION_ORDER,
    DASHBOARD_SECTION_META,
    normalizeSectionOrder,
    moveSection,
    reorderSection
} from '../services/dashboardLayout.js';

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
    groupMode: 'market',
    sectionOrder: cloudSettingsService.getLocalDashboardSectionOrder(),
    layoutEditMode: false,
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
 * @brief 生成单个总览板块顶部的排序工具栏 HTML
 * @param {string} sectionId 板块唯一标识
 * @return {string} 工具栏 HTML 字符串
 */
function buildSectionOrderBarHtml(sectionId) {
    const title = DASHBOARD_SECTION_META[sectionId]?.title || sectionId;
    return `
      <div class="section-order-bar hidden">
        <div class="section-order-left">
          <span class="drag-handle" title="拖拽调整板块顺序">⋮⋮</span>
          <span class="font-medium text-sm">${title}</span>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" class="btn btn-secondary btn-sm section-move-btn" data-move-section="${sectionId}" data-move-dir="up" title="上移">↑ 上移</button>
          <button type="button" class="btn btn-secondary btn-sm section-move-btn" data-move-section="${sectionId}" data-move-dir="down" title="下移">↓ 下移</button>
        </div>
      </div>
    `;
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
          <div class="flex items-center gap-2" style="flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="toggle-layout-edit-btn">调整板块顺序</button>
            <div id="sync-status-pill" class="sync-pill">准备同步行情...</div>
          </div>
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
    const toggleLayoutBtn = container.querySelector('#toggle-layout-edit-btn');
    let latestAssets = [];
    let latestTotals = null;
    let latestSnapshots = [];

    /**
     * @brief 同步刷新排序按钮与板块 DOM 顺序
     */
    const applySectionOrderToDom = () => {
        const order = normalizeSectionOrder(dashboardState.sectionOrder);
        dashboardState.sectionOrder = order;

        if (toggleLayoutBtn) {
            toggleLayoutBtn.textContent = dashboardState.layoutEditMode ? '完成布局' : '调整板块顺序';
            toggleLayoutBtn.className = `btn btn-sm ${dashboardState.layoutEditMode ? 'btn-primary' : 'btn-secondary'}`;
        }

        const bannerEl = contentContainer.querySelector('#layout-edit-banner');
        if (bannerEl) {
            bannerEl.classList.toggle('hidden', !dashboardState.layoutEditMode);
        }

        const sectionsWrap = contentContainer.querySelector('#dashboard-sections');
        if (!sectionsWrap) return;

        order.forEach((secId, idx) => {
            const secEl = sectionsWrap.querySelector(`.dashboard-section[data-section-id="${secId}"]`);
            if (!secEl) return;
            sectionsWrap.appendChild(secEl);
            secEl.classList.toggle('is-editing', dashboardState.layoutEditMode);
            secEl.setAttribute('draggable', dashboardState.layoutEditMode ? 'true' : 'false');

            const bar = secEl.querySelector('.section-order-bar');
            if (bar) {
                bar.classList.toggle('hidden', !dashboardState.layoutEditMode);
            }
            const upBtn = secEl.querySelector('[data-move-dir="up"]');
            const downBtn = secEl.querySelector('[data-move-dir="down"]');
            if (upBtn) upBtn.disabled = idx === 0;
            if (downBtn) downBtn.disabled = idx === order.length - 1;
        });
    };

    /**
     * @brief 应用新的板块顺序并同步持久化到云端与本地缓存
     * @param {Array<string>} nextOrder 新板块顺序
     */
    const persistSectionOrder = (nextOrder) => {
        dashboardState.sectionOrder = normalizeSectionOrder(nextOrder);
        applySectionOrderToDom();
        cloudSettingsService.setDashboardSectionOrder(dashboardState.sectionOrder).catch(err => {
            console.warn('[DashboardLayout] 同步云端板块顺序失败:', err?.message || err);
        });
    };

    toggleLayoutBtn?.addEventListener('click', () => {
        dashboardState.layoutEditMode = !dashboardState.layoutEditMode;
        applySectionOrderToDom();
    });

    /**
     * @brief 根据当前分类视角（按市场/按证券账户）渲染饼图与重点持仓明细
     */
    const renderDistributionSection = () => {
        const marketCanvas = contentContainer.querySelector('#market-chart');
        const assetCanvas = contentContainer.querySelector('#asset-chart');
        const tbodyEl = contentContainer.querySelector('#top-holdings-tbody');
        if (!marketCanvas || !assetCanvas || !tbodyEl) return;

        const isAccountMode = dashboardState.groupMode === 'account';
        contentContainer.querySelectorAll('[data-dashboard-group]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.dashboardGroup === dashboardState.groupMode);
        });

        const viewData = buildDashboardViewData(latestAssets, dashboardState.groupMode);
        const totalCNY = latestTotals?.totalCNY || 0;

        const primaryTitleEl = contentContainer.querySelector('#primary-dist-title');
        const primarySubEl = contentContainer.querySelector('#primary-dist-subtitle');
        const holdingTitleEl = contentContainer.querySelector('#holding-dist-title');
        const holdingSubEl = contentContainer.querySelector('#holding-dist-subtitle');
        const detailSubEl = contentContainer.querySelector('#detail-table-subtitle');

        if (primaryTitleEl) primaryTitleEl.textContent = isAccountMode ? '证券账户分布' : '市场分布';
        if (primarySubEl) primarySubEl.textContent = isAccountMode ? '各券商与平台账户净值占比' : '跨市场敞口配置比例';
        if (holdingTitleEl) holdingTitleEl.textContent = isAccountMode ? '持仓与账户资金分布 (Top 10)' : '持仓分布 (Top 10)';
        if (holdingSubEl) holdingSubEl.textContent = isAccountMode ? '不同账户的现金及等价物分开展示' : '各账户现金及等价物已合并计算权重';
        if (detailSubEl) {
            detailSubEl.textContent = isAccountMode
                ? '按证券账户视角排列，不同账户的现金与短债分开展示（前 10 项）'
                : '按人民币折算市值降序排列，所有账户现金及等价物合并展示（前 10 项）';
        }

        createPieChart(marketCanvas, viewData.primaryDistribution);
        const marketLegend = contentContainer.querySelector('#market-legend');
        if (marketLegend) marketLegend.innerHTML = createChartLegend(viewData.primaryDistribution);

        createPieChart(assetCanvas, viewData.holdingDistribution);
        const assetLegend = contentContainer.querySelector('#asset-legend');
        if (assetLegend) assetLegend.innerHTML = createChartLegend(viewData.holdingDistribution);

        tbodyEl.innerHTML = viewData.detailRows.map(row => {
            const pct = totalCNY > 0 ? (row.valueCNY / totalCNY) * 100 : 0;
            const barWidth = Math.max(0, Math.min(100, pct));
            const displayMarket = normalizeMarketCategory(row.market);
            const subHint = row.isMergedCash && row.accounts?.length > 1
                ? `<div class="text-xs text-secondary mt-1">含 ${row.accounts.join('、')}</div>`
                : (isAccountMode
                    ? `<div class="text-xs text-secondary mt-1">账户: ${row.accountName}</div>`
                    : (row.accountName ? `<div class="text-xs text-secondary mt-1">${row.accountName}</div>` : ''));

            return `
              <tr>
                <td>
                  <div class="font-medium">${row.displayName}</div>
                  ${subHint}
                </td>
                <td><span class="badge badge-${getMarketBadgeColor(displayMarket)}">${displayMarket}</span></td>
                <td class="text-right font-mono">${formatCurrency(row.valueCNY, 'CNY')}</td>
                <td class="text-right">
                  <div class="ratio-cell">
                    <div class="ratio-bar">
                      <div class="ratio-bar-fill" style="width: ${barWidth}%"></div>
                    </div>
                    <span class="font-mono" style="min-width: 46px;">${pct.toFixed(1)}%</span>
                  </div>
                </td>
              </tr>
            `;
        }).join('');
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

        const suspectDates = summary.suspectDates || [];
        const suspectBannerHtml = suspectDates.length > 0
            ? `
              <div class="alert alert-warning mb-3" style="font-size: var(--font-size-xs); align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
                <div class="flex items-center gap-2">
                  <span class="alert-icon">${icons.warning}</span>
                  <div>
                    <strong>护栏提醒</strong>：${suspectDates.join('、')} 检测到未填净转入的单日大额跳变（多因补录历史持仓或未记银证转账），建议前往「管理历史快照」补记 <code>netFlowCNY</code>，或前往<strong>「收益对账」</strong>模块核对官方流水。
                  </div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="goto-reconciliation-btn">查看收益对账 →</button>
              </div>
            `
            : '';

        profitChartWrap.innerHTML = `
          ${suspectBannerHtml}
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

        profitChartWrap.querySelector('#goto-reconciliation-btn')?.addEventListener('click', () => {
            window.dispatchEvent(new CustomEvent('navigate', { detail: 'reconciliation' }));
        });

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
            renderDistributionSection();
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

        const { totalCNY, byMarket, riskMetrics } = await calculateAssetData(latestAssets);
        latestTotals = { totalCNY, byMarket, assetCount: latestAssets.length };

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
            <span class="metric-tile-sub">现金及等价物（含短债/货基）</span>
          </div>
        </div>
      </div>

      <!-- Risk Alerts -->
      <div id="risk-alerts" class="mb-6"></div>

      <!-- 布局调整提示栏 -->
      <div id="layout-edit-banner" class="layout-edit-banner hidden mb-4">
        <div class="text-sm">
          <strong>板块排序模式</strong>：电脑端可直接拖拽板块卡片，手机端可点击「↑ 上移 / ↓ 下移」，调整后会自动同步云端。
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="reset-layout-btn">恢复默认</button>
      </div>

      <!-- 可自定义顺序的核心板块容器 -->
      <div id="dashboard-sections" class="dashboard-sections">
        <section class="dashboard-section" data-section-id="assetTrend">
          ${buildSectionOrderBarHtml('assetTrend')}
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
        </section>

        <section class="dashboard-section" data-section-id="profitTrend">
          ${buildSectionOrderBarHtml('profitTrend')}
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
        </section>

        <section class="dashboard-section" data-section-id="distribution">
          ${buildSectionOrderBarHtml('distribution')}
          <!-- 分布视角切换 -->
          <div class="flex justify-between items-center mb-4" style="flex-wrap: wrap; gap: 12px;">
            <div class="segmented-control">
              <button type="button" class="segmented-btn" data-dashboard-group="market">按市场分类（现金及等价物合并）</button>
              <button type="button" class="segmented-btn" data-dashboard-group="account">按证券账户分类（各账户分开）</button>
            </div>
            <span class="text-xs text-secondary">切换分类视角查看跨市场分布或各证券账户独立资产</span>
          </div>

          <!-- 配置分布饼图 -->
          <div class="grid-charts">
            <div class="card">
              <div class="card-header">
                <div>
                  <h3 class="card-title" id="primary-dist-title">市场分布</h3>
                  <p class="card-subtitle" id="primary-dist-subtitle">跨市场敞口配置比例</p>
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
                  <h3 class="card-title" id="holding-dist-title">持仓分布 (Top 10)</h3>
                  <p class="card-subtitle" id="holding-dist-subtitle">前十大重仓资产权重</p>
                </div>
              </div>
              <div class="chart-container">
                <canvas id="asset-chart"></canvas>
              </div>
              <div class="chart-legend" id="asset-legend"></div>
            </div>
          </div>
        </section>

        <section class="dashboard-section" data-section-id="topHoldings">
          ${buildSectionOrderBarHtml('topHoldings')}
          <!-- 持仓明细 -->
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">重点持仓明细</h3>
                <p class="card-subtitle" id="detail-table-subtitle">按人民币折算市值降序排列（展示前 10 项）</p>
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
                <tbody id="top-holdings-tbody"></tbody>
              </table>
            </div>
          </div>
        </section>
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

        contentContainer.querySelectorAll('[data-dashboard-group]').forEach(btn => {
            btn.addEventListener('click', () => {
                dashboardState.groupMode = btn.dataset.dashboardGroup || 'market';
                renderDistributionSection();
            });
        });

        contentContainer.querySelector('#manage-snapshots-btn')?.addEventListener('click', () => {
            requireUnlock(() => showSnapshotManagerModal(latestTotals, latestSnapshots));
        });

        contentContainer.querySelector('#goto-assets-btn')?.addEventListener('click', () => {
            window.dispatchEvent(new CustomEvent('navigate', { detail: 'assets' }));
        });

        // 板块排序按钮与恢复默认
        contentContainer.querySelector('#reset-layout-btn')?.addEventListener('click', () => {
            persistSectionOrder(DEFAULT_DASHBOARD_SECTION_ORDER);
        });

        contentContainer.querySelectorAll('.section-move-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const secId = btn.dataset.moveSection;
                const dir = btn.dataset.moveDir;
                persistSectionOrder(moveSection(dashboardState.sectionOrder, secId, dir));
            });
        });

        // 电脑端拖拽排序事件绑定
        const sectionsWrap = contentContainer.querySelector('#dashboard-sections');
        if (sectionsWrap) {
            let draggingId = null;

            sectionsWrap.querySelectorAll('.dashboard-section').forEach(secEl => {
                secEl.addEventListener('dragstart', (e) => {
                    if (!dashboardState.layoutEditMode) {
                        e.preventDefault();
                        return;
                    }
                    draggingId = secEl.dataset.sectionId;
                    secEl.classList.add('is-dragging');
                    if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', draggingId || '');
                    }
                });

                secEl.addEventListener('dragover', (e) => {
                    if (!dashboardState.layoutEditMode || !draggingId) return;
                    const targetId = secEl.dataset.sectionId;
                    if (!targetId || targetId === draggingId) return;
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                    secEl.classList.add('drag-over');
                });

                secEl.addEventListener('dragleave', () => {
                    secEl.classList.remove('drag-over');
                });

                secEl.addEventListener('drop', (e) => {
                    if (!dashboardState.layoutEditMode) return;
                    e.preventDefault();
                    secEl.classList.remove('drag-over');
                    const sourceId = draggingId || e.dataTransfer?.getData('text/plain');
                    const targetId = secEl.dataset.sectionId;
                    if (sourceId && targetId && sourceId !== targetId) {
                        persistSectionOrder(reorderSection(dashboardState.sectionOrder, sourceId, targetId));
                    }
                });

                secEl.addEventListener('dragend', () => {
                    draggingId = null;
                    sectionsWrap.querySelectorAll('.dashboard-section').forEach(el => {
                        el.classList.remove('is-dragging', 'drag-over');
                    });
                });
            });
        }

        renderRiskAlerts(contentContainer.querySelector('#risk-alerts'), riskMetrics);
        renderTrendSection();
        renderDistributionSection();
        applySectionOrderToDom();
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
        const [assets, snapshots, cloudOrder] = await Promise.all([
            assetService.getAll(),
            snapshotService.getAll().catch(() => []),
            cloudSettingsService.getDashboardSectionOrder().catch(() => dashboardState.sectionOrder)
        ]);
        dashboardState.sectionOrder = normalizeSectionOrder(cloudOrder);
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
    const nonCashByAsset = {};

    const riskAssets = ['A股', '美股', '港股'];
    const safeAssets = ['现金及等价物', '现金', '国债'];

    for (const asset of assets) {
        const value = asset.quantity * asset.price;
        const valueCNY = await convertToCNY(value, asset.currency);
        asset.valueCNY = valueCNY;

        totalCNY += valueCNY;
        const effectiveMarket = isCashAsset(asset) ? '现金及等价物' : (asset.market || '其他');
        byMarket[effectiveMarket] = (byMarket[effectiveMarket] || 0) + valueCNY;
        if (!safeAssets.includes(effectiveMarket)) {
            const assetName = decodeUnicodeEscapes(asset.name);
            nonCashByAsset[assetName] = (nonCashByAsset[assetName] || 0) + valueCNY;
        }
    }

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

    for (const [name, value] of Object.entries(nonCashByAsset)) {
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
        if (safeAssets.includes(market)) continue;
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

    return { totalCNY, byMarket, byAsset: nonCashByAsset, riskMetrics };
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
        '现金及等价物': 'cash',
        '现金': 'cash',
        '现金等价物': 'cash',
        '国债': 'cash'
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

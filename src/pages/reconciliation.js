/**
 * @file reconciliation.js
 * @brief 券商收益对账与全组合年化分析独立页面
 * @details 展示全账户汇总总年化收益（XIRR 与资金加权 TWR）、各券商账户独立对账指标、
 *          个股累计盈亏排行，以及静态对账截至日期与实时持仓参考的明确口径区分。
 */

import { assetService } from '../db/database.js';
import { getExchangeRates, formatCurrency } from '../services/exchangeRate.js';
import { decodeUnicodeEscapes } from '../services/stockApi.js';
import { icons } from '../components/navbar.js';
import { showSmartSyncModal } from '../components/smartSyncModal.js';
import { requireUnlock } from '../components/unlockDialog.js';
import {
    ledgerService,
    summarizeBrokerLedger,
    buildHoldingsAccountAudit,
    computePortfolioCombinedAudit
} from '../services/ledgerService.js';
import { sliceNavSeriesForRange } from '../services/dongwuNavReconstructor.js';
import {
    createNavBenchmarkChart,
    createDrawdownChart,
    createNavScaleChart
} from '../components/charts.js';

/** @brief 收益对账页交互状态（切换账户、净值图区间或子页签时不丢失） */
const reconciliationState = {
    selectedAccount: null,
    subTab: 'stocks',
    navRange: 'all',
    navMode: 'benchmark'
};

/**
 * @brief 渲染券商收益对账独立页面
 * @param {HTMLElement} container 页面挂载容器
 * @return {Promise<void>} 异步渲染完成承诺
 */
export async function renderReconciliation(container) {
    container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header flex justify-between items-center" style="flex-wrap: wrap; gap: 12px;">
          <div>
            <h1 class="page-title">收益对账与真实年化</h1>
            <p class="page-subtitle">跨账户官方活动报表核算（静态至导表日）与待导入持仓参考口径分离展示</p>
          </div>
          <div class="flex items-center gap-3">
            <button type="button" class="btn btn-primary btn-sm" id="reconcile-import-csv-btn">
              ${icons.upload}
              导入券商对账单
            </button>
          </div>
        </div>

        <div id="reconciliation-content">
          <div class="page-loading">
            <div class="loading-spinner"></div>
            <span class="text-secondary text-sm">正在核对券商账期流水与实时持仓...</span>
          </div>
        </div>
      </div>
    </div>
  `;

    const contentContainer = container.querySelector('#reconciliation-content');
    let latestAssets = [];
    let latestStatements = [];
    let latestLedger = [];
    let latestNavCurves = [];
    let latestRates = { USD: 7.25, HKD: 0.93, CNY: 1 };

    /**
     * @brief 为已核对券商账户匹配对应的重建历史净值曲线数据
     * @param {Object} acc 已核对账户摘要对象
     * @return {Object|null} 匹配到的净值曲线对象
     */
    const findAccountNavCurve = (acc) => {
        if (!acc || !Array.isArray(latestNavCurves) || latestNavCurves.length === 0) return null;
        return latestNavCurves.find(c =>
            (acc.accountId && c.accountId === acc.accountId) ||
            (acc.account && c.account === acc.account)
        ) || null;
    };

    const formatSignedMoney = (val, currency = 'USD') => {
        const num = Number(val) || 0;
        const sign = num > 0 ? '+' : '';
        return `${sign}${formatCurrency(num, currency)}`;
    };

    const formatSignedPct = (val) => {
        if (val === null || val === undefined || !Number.isFinite(Number(val))) return '--';
        const num = Number(val);
        return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
    };

    const pctColorClass = (val) => {
        const num = Number(val);
        if (!Number.isFinite(num) || num === 0) return 'text-secondary';
        return num > 0 ? 'text-danger' : 'text-success';
    };

    const escapeHtml = (text) => String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    /**
     * @brief 将数字四舍五入至两位小数
     * @param {number} val 原始数值
     * @return {number} 舍入后的两位小数
     */
    const roundVal = (val) => Math.round((Number(val) || 0) * 100) / 100;

    /**
     * @brief 渲染全组合汇总年化收益卡片
     * @param {Object} combined 组合汇总结果
     * @return {string} 卡片 HTML 字符串
     */
    const renderPortfolioSummaryCard = (combined) => {
        const usdRate = Number(latestRates?.USD) || 7.25;
        if (!combined.hasVerifiedAccounts) {
            return `
              <div class="card mb-6">
                <div class="card-header">
                  <div>
                    <h3 class="card-title flex items-center gap-2">
                      <span>全账户汇总与总年化收益</span>
                      <span class="badge badge-warning">待导入对账单</span>
                    </h3>
                    <p class="card-subtitle">导入至少一个券商的官方历史对账单后，将自动汇总计算全组合 XIRR 与资金加权年化收益</p>
                  </div>
                </div>
                <div class="alert alert-warning">
                  <span class="alert-icon">${icons.warning}</span>
                  <div>当前尚无已核对的券商官方流水，请点击右上角「导入对账单 CSV」上传 IBKR / 国内券商历史账单。</div>
                </div>
              </div>
            `;
        }

        const includedNames = combined.includedAccounts.map(a => escapeHtml(a.account)).join('、');
        const pendingNames = combined.pendingAccounts.map(p => escapeHtml(p.account)).join('、');
        const pendingBadge = combined.pendingCount > 0
            ? `<span class="badge badge-warning">待纳入 ${combined.pendingCount} 账户</span>`
            : '<span class="badge badge-success">全账户已纳入</span>';

        const pendingNoticeHtml = combined.pendingCount > 0
            ? `
              <div class="audit-sub-summary mt-4">
                <span>尚未计入总年化（缺历史出入金）：<strong>${pendingNames}</strong></span>
                ${combined.pendingAccounts.map(p => {
                    const pnlText = p.currentUnrealizedPnlCNY !== null
                        ? ` · 持仓浮盈 ${formatSignedMoney(p.currentUnrealizedPnlCNY, 'CNY')}`
                        : '';
                    return `<span>${escapeHtml(p.account)} 实时估值 <strong>${formatCurrency(p.totalValueCNY, 'CNY')}</strong>${pnlText}</span>`;
                }).join('')}
              </div>
            `
            : '';

        return `
          <div class="card mb-6">
            <div class="card-header">
              <div>
                <h3 class="card-title flex items-center gap-2" style="flex-wrap: wrap;">
                  <span>全账户汇总与总年化收益</span>
                  <span class="badge badge-primary">静态对账 截至 ${combined.latestDate}</span>
                  ${pendingBadge}
                </h3>
                <p class="card-subtitle">已按实时汇率（USD ${usdRate.toFixed(2)}）统一折算人民币核算全组合真实年化表现</p>
              </div>
            </div>

            <div class="alert alert-primary mb-4" style="font-size: var(--font-size-xs);">
              <span class="alert-icon">${icons.chart}</span>
              <div>
                <strong>统计口径说明</strong>：当前组合总年化基于 <strong>${includedNames}</strong> 的官方历史活动报表（<strong>静态数据，截至 ${combined.latestDate}</strong>；重新导入新导出 CSV 后自动滚动更新）。${combined.pendingCount > 0 ? `<strong>${pendingNames}</strong> 因尚未导入交割单/资金流水，暂不混入组合总年化，避免因缺失入金时点导致失真。` : '全部证券账户已完成流水归并。'}
              </div>
            </div>

            <div class="audit-kpi-grid">
              <div class="metric-tile">
                <span class="metric-tile-label">全组合总年化 (XIRR)</span>
                <span class="metric-tile-value ${pctColorClass(combined.combinedXirrPct)}">${formatSignedPct(combined.combinedXirrPct)}</span>
                <span class="metric-tile-sub">内部收益率（按每笔入金日期精算）</span>
              </div>
              <div class="metric-tile">
                <span class="metric-tile-label">资金加权年化 (综合)</span>
                <span class="metric-tile-value ${pctColorClass(combined.weightedAnnualizedTwrPct)}">${formatSignedPct(combined.weightedAnnualizedTwrPct)}</span>
                <span class="metric-tile-sub">按各已核对账户投入规模加权（TWR / XIRR）</span>
              </div>
              <div class="metric-tile">
                <span class="metric-tile-label">已核对累计净投入 (CNY)</span>
                <span class="metric-tile-value">${formatCurrency(combined.totalNetDepositsCNY, 'CNY')}</span>
                <span class="metric-tile-sub">已覆盖 ${combined.verifiedCount} 个已对账账户</span>
              </div>
              <div class="metric-tile">
                <span class="metric-tile-label">已核对期末净值 (CNY)</span>
                <span class="metric-tile-value">${formatCurrency(combined.totalEndingNavCNY, 'CNY')}</span>
                <span class="metric-tile-sub">截至 ${combined.latestDate}（静态对账期末）</span>
              </div>
              <div class="metric-tile">
                <span class="metric-tile-label">已核对真实总收益 (CNY)</span>
                <span class="metric-tile-value ${pctColorClass(combined.totalProfitCNY)}">${formatSignedMoney(combined.totalProfitCNY, 'CNY')}</span>
                <span class="metric-tile-sub">统计 ${combined.earliestDate} ~ ${combined.latestDate}（${combined.spanDays}天）</span>
              </div>
            </div>

            ${pendingNoticeHtml}
          </div>
        `;
    };

    /**
     * @brief 渲染单个已核对券商账户明细主体（含双口径年化 KPI、净值基准走势图与分项子页签）
     * @param {Object} acc 已核对账户汇总数据
     * @return {{ html: string, activeSlice: Object|null }} HTML 字符串与当前切片数据
     */
    const renderVerifiedAccountDetail = (acc) => {
        const rate = acc.baseCurrency === 'CNY' ? 1 : (Number(latestRates?.[acc.baseCurrency]) || 1);
        const toCnyApprox = (val) => formatCurrency((Number(val) || 0) * rate, 'CNY');
        const periodTwrHints = (acc.periodRows || [])
            .filter(r => r.twrPct !== null)
            .map(r => `${r.startDate.slice(0, 4)}年 ${r.twrPct > 0 ? '+' : ''}${r.twrPct.toFixed(2)}%`)
            .join(' · ');
        const navCurve = findAccountNavCurve(acc);
        const recSummary = acc.reconstructedTwr || navCurve?.summary || null;
        const capProfile = recSummary?.capitalProfile || null;

        const hasNavSeries = Array.isArray(navCurve?.series) && navCurve.series.length > 1;
        const hasLongEmptyPeriod = Boolean(recSummary?.hasLongEmptyPeriod);
        if (reconciliationState.navRange === 'pre_exit' && !hasLongEmptyPeriod) {
            reconciliationState.navRange = 'all';
        }
        const activeSlice = hasNavSeries ? sliceNavSeriesForRange(navCurve.series, reconciliationState.navRange) : null;

        const catLabelMap = {
            dividend: '现金股息',
            withholding_tax: '预扣税',
            interest: '利息收支',
            fee: '费用与市场数据'
        };

        let tableHtml = '';
        if (reconciliationState.subTab === 'stocks') {
            const ranking = acc.stockPnlRanking || [];
            const maxAbsPnl = Math.max(1, ...ranking.map(s => Math.abs(s.totalPnl)));
            tableHtml = ranking.length === 0
                ? '<div class="p-4 text-center text-secondary">暂无个股盈亏明细</div>'
                : `
                  <table class="table">
                    <thead>
                      <tr>
                        <th style="width: 56px;">排名</th>
                        <th>标的代码</th>
                        <th class="text-right">当前持仓</th>
                        <th class="hide-mobile" style="min-width: 150px;">盈亏贡献可视化</th>
                        <th class="text-right">累计总盈亏 (${acc.baseCurrency})</th>
                        <th class="text-right">已实现盈亏</th>
                        <th class="text-right">期末未实现</th>
                        <th class="text-right">股息净额</th>
                        <th class="text-right">交易佣金</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${ranking.map((s, idx) => {
                          const pClass = pctColorClass(s.totalPnl);
                          const uClass = pctColorClass(s.unrealizedPnl);
                          const barDir = s.totalPnl >= 0 ? 'up' : 'down';
                          const barWidth = Math.min(100, (Math.abs(s.totalPnl) / maxAbsPnl) * 100).toFixed(1);
                          const hasDistinctName = s.name && s.name !== s.symbol;
                          return `
                            <tr>
                              <td class="font-mono text-secondary">#${idx + 1}</td>
                              <td>
                                ${hasDistinctName ? `<div class="font-medium">${escapeHtml(s.name)}</div>` : ''}
                                <span class="font-mono ${hasDistinctName ? 'text-xs text-secondary' : 'font-semibold'}">${escapeHtml(s.symbol)}</span>
                              </td>
                              <td class="text-right font-mono">${s.currentQty !== 0 ? s.currentQty : '<span class="text-secondary">已清仓</span>'}</td>
                              <td class="hide-mobile">
                                <div class="pnl-rank-bar-track">
                                  <div class="pnl-rank-bar-fill ${barDir}" style="width: ${barWidth}%;"></div>
                                </div>
                              </td>
                              <td class="text-right font-mono font-semibold ${pClass}">${formatSignedMoney(s.totalPnl, acc.baseCurrency)}</td>
                              <td class="text-right font-mono">${formatSignedMoney(s.realizedPnl, acc.baseCurrency)}</td>
                              <td class="text-right font-mono ${uClass}">${s.unrealizedPnl !== 0 ? formatSignedMoney(s.unrealizedPnl, acc.baseCurrency) : '-'}</td>
                              <td class="text-right font-mono">${s.netDividends !== 0 ? formatSignedMoney(s.netDividends, acc.baseCurrency) : '-'}</td>
                              <td class="text-right font-mono text-secondary">${formatCurrency(s.commissions, acc.baseCurrency)}</td>
                            </tr>
                          `;
                      }).join('')}
                    </tbody>
                  </table>
                `;
        } else if (reconciliationState.subTab === 'periods') {
            const annualRows = recSummary?.annualReturns || [];
            if (annualRows.length > 0) {
                tableHtml = `
                  <table class="table">
                    <thead>
                      <tr>
                        <th>年度</th>
                        <th class="text-right">期初资产</th>
                        <th class="text-right">当年净转入</th>
                        <th class="text-right">期末资产</th>
                        <th class="text-right">当年盈亏</th>
                        <th class="text-right">账户 TWR</th>
                        <th class="text-right">同期沪深300</th>
                        <th class="text-right">同期标普500</th>
                        <th class="text-right">年内最大回撤</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${annualRows.map(r => `
                        <tr>
                          <td class="font-mono text-sm font-semibold">${escapeHtml(r.year)}</td>
                          <td class="text-right font-mono">${formatCurrency(r.beginningNav, acc.baseCurrency)}</td>
                          <td class="text-right font-mono">${formatSignedMoney(r.netDeposits, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-medium">${formatCurrency(r.endingNav, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-semibold ${pctColorClass(r.profit)}">${formatSignedMoney(r.profit, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-semibold ${pctColorClass(r.twrPct)}">${formatSignedPct(r.twrPct)}</td>
                          <td class="text-right font-mono ${pctColorClass(r.csi300Pct)}">${formatSignedPct(r.csi300Pct)}</td>
                          <td class="text-right font-mono ${pctColorClass(r.spxPct)}">${formatSignedPct(r.spxPct)}</td>
                          <td class="text-right font-mono text-secondary">${formatSignedPct(r.maxDrawdownPct)}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                    <tfoot>
                      <tr style="background: var(--color-background-tertiary); font-weight: 600;">
                        <td class="font-mono text-sm">全周期合计</td>
                        <td class="text-right font-mono">${formatCurrency(acc.beginningNav, acc.baseCurrency)}</td>
                        <td class="text-right font-mono">${formatSignedMoney(acc.totalNetDeposits, acc.baseCurrency)}</td>
                        <td class="text-right font-mono">${formatCurrency(acc.endingNav, acc.baseCurrency)}</td>
                        <td class="text-right font-mono ${pctColorClass(acc.totalProfit)}">${formatSignedMoney(acc.totalProfit, acc.baseCurrency)}</td>
                        <td class="text-right font-mono ${pctColorClass(acc.chainedTwrPct)}">${formatSignedPct(acc.chainedTwrPct)}</td>
                        <td class="text-right font-mono ${pctColorClass(recSummary.csi300CumulativePct)}">${formatSignedPct(recSummary.csi300CumulativePct)}</td>
                        <td class="text-right font-mono ${pctColorClass(recSummary.spxCumulativePct)}">${formatSignedPct(recSummary.spxCumulativePct)}</td>
                        <td class="text-right font-mono text-secondary">${formatSignedPct(recSummary.maxDrawdownPct)}</td>
                      </tr>
                    </tfoot>
                  </table>
                `;
            } else {
                tableHtml = `
                  <table class="table">
                    <thead>
                      <tr>
                        <th>账期区间</th>
                        <th class="text-right">期初净值</th>
                        <th class="text-right">净转入本金</th>
                        <th class="text-right">期末净值</th>
                        <th class="text-right">真实净赚</th>
                        <th class="text-right">官方 TWR</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${acc.periodRows.map(r => `
                        <tr>
                          <td class="font-mono text-sm">${r.startDate} ~ ${r.endDate}</td>
                          <td class="text-right font-mono">${formatCurrency(r.beginningNav, acc.baseCurrency)}</td>
                          <td class="text-right font-mono">${formatSignedMoney(r.netDeposits, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-medium">${formatCurrency(r.endingNav, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-semibold ${pctColorClass(r.profit)}">${formatSignedMoney(r.profit, acc.baseCurrency)}</td>
                          <td class="text-right font-mono font-semibold ${pctColorClass(r.twrPct)}">${formatSignedPct(r.twrPct)}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `;
            }
        } else if (reconciliationState.subTab === 'flows') {
            tableHtml = `
              <table class="table">
                <thead>
                  <tr>
                    <th>结算日期</th>
                    <th>币种</th>
                    <th>摘要说明</th>
                    <th class="text-right">金额</th>
                  </tr>
                </thead>
                <tbody>
                  ${acc.externalFlows.map(e => `
                    <tr>
                      <td class="font-mono text-sm">${e.date}</td>
                      <td><span class="badge badge-primary">${escapeHtml(e.currency)}</span></td>
                      <td>${escapeHtml(e.description || '出入金')}</td>
                      <td class="text-right font-mono font-medium ${pctColorClass(e.amount)}">${formatSignedMoney(e.amount, e.currency)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            `;
        } else if (reconciliationState.subTab === 'income') {
            tableHtml = `
              <table class="table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>类别</th>
                    <th>说明</th>
                    <th class="text-right">金额</th>
                  </tr>
                </thead>
                <tbody>
                  ${acc.incomeExpenseEntries.map(e => `
                    <tr>
                      <td class="font-mono text-sm">${e.date}</td>
                      <td><span class="badge badge-primary">${catLabelMap[e.category] || escapeHtml(e.category)}</span></td>
                      <td class="text-sm">${escapeHtml(e.description || '-')}</td>
                      <td class="text-right font-mono ${pctColorClass(e.amount)}">${formatSignedMoney(e.amount, e.currency)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            `;
        } else {
            tableHtml = `
              <table class="table">
                <thead>
                  <tr>
                    <th>成交时间</th>
                    <th>代码 / 类别</th>
                    <th class="text-right">数量</th>
                    <th class="text-right">成交价</th>
                    <th class="text-right">佣金/税</th>
                    <th class="text-right">已实现盈亏</th>
                  </tr>
                </thead>
                <tbody>
                  ${acc.tradeEntries.map(e => {
                      const hasName = e.name && e.name !== e.symbol;
                      return `
                    <tr>
                      <td class="font-mono text-xs">${escapeHtml(e.dateTime || e.date)}</td>
                      <td>
                        <span class="font-medium font-mono">${hasName ? `${escapeHtml(e.name)} (${escapeHtml(e.symbol)})` : escapeHtml(e.symbol || '-')}</span>
                        <span class="text-xs text-secondary ml-1">${escapeHtml(e.side || e.assetClass || '')}</span>
                      </td>
                      <td class="text-right font-mono">${e.quantity}</td>
                      <td class="text-right font-mono">${formatCurrency(e.tradePrice, e.currency)}</td>
                      <td class="text-right font-mono text-secondary">${formatCurrency(e.commission, e.currency)}</td>
                      <td class="text-right font-mono ${pctColorClass(e.realizedPnl)}">${e.realizedPnl ? formatSignedMoney(e.realizedPnl, e.currency) : '-'}</td>
                    </tr>
                  `;
                  }).join('')}
                </tbody>
              </table>
            `;
        }

        const winCount = (acc.stockPnlRanking || []).filter(s => s.totalPnl > 0).length;
        const lossCount = (acc.stockPnlRanking || []).filter(s => s.totalPnl < 0).length;
        const hasDualAnnual = acc.annualizedTwrPct !== null && acc.xirrPct !== null;

        const netDepositSub = capProfile
            ? `日均占用 ${formatCurrency(capProfile.avgNetCapital, acc.baseCurrency)} · ${acc.externalFlows.length} 笔转账`
            : (acc.baseCurrency === 'CNY' ? `${acc.externalFlows.length} 笔银证转账记录` : `≈ ${toCnyApprox(acc.totalNetDeposits)} · ${acc.externalFlows.length} 笔出入金`);

        const totalProfitSub = acc.simpleReturnPct !== null
            ? `累计投入回报 ${formatSignedPct(acc.simpleReturnPct)} · 现金 ${formatCurrency(acc.endingCash, acc.baseCurrency)}`
            : (acc.baseCurrency === 'CNY' ? `含可用现金 ${formatCurrency(acc.endingCash, acc.baseCurrency)}` : `≈ ${toCnyApprox(acc.totalProfit)} · 现金 ${formatCurrency(acc.endingCash, acc.baseCurrency)}`);

        const twrTileSub = acc.twrSource === 'reconstructed'
            ? `累计 ${formatSignedPct(acc.chainedTwrPct)} · 基金净值法（日线重建）`
            : `${periodTwrHints ? `${periodTwrHints}` : `累计 ${formatSignedPct(acc.chainedTwrPct)}`}`;

        const xirrTileSub = capProfile
            ? `按 ${acc.externalFlows.length} 笔转账精算 · 平均在场 ${capProfile.avgHoldingYears} 年`
            : `按 ${acc.externalFlows.length} 笔出入金精算 · 含择时与离场`;

        let kpiGridHtml = '';
        if (hasDualAnnual) {
            const sixthTileHtml = recSummary
                ? `
                  <div class="metric-tile">
                    <span class="metric-tile-label">历史最大回撤</span>
                    <span class="metric-tile-value text-secondary">${formatSignedPct(recSummary.maxDrawdownPct)}</span>
                    <span class="metric-tile-sub">${recSummary.maxDrawdownPeakDate} → ${recSummary.maxDrawdownTroughDate}</span>
                  </div>
                `
                : `
                  <div class="metric-tile">
                    <span class="metric-tile-label">累计收益率 (TWR)</span>
                    <span class="metric-tile-value ${pctColorClass(acc.chainedTwrPct)}">${formatSignedPct(acc.chainedTwrPct)}</span>
                    <span class="metric-tile-sub">统计 ${acc.spanDays} 天 · 区间总涨幅</span>
                  </div>
                `;

            kpiGridHtml = `
              <div class="audit-kpi-grid audit-kpi-grid-6 mb-4">
                <div class="metric-tile">
                  <span class="metric-tile-label">累计净投入本金 (${acc.baseCurrency})</span>
                  <span class="metric-tile-value">${formatCurrency(acc.totalNetDeposits, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${netDepositSub}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">官方期末净值 (${acc.baseCurrency})</span>
                  <span class="metric-tile-value">${formatCurrency(acc.endingNav, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${acc.baseCurrency === 'CNY' ? `截至 ${acc.latestDate}（静态对账期末）` : `≈ ${toCnyApprox(acc.endingNav)} · 截至 ${acc.latestDate}`}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">累计真实投资收益</span>
                  <span class="metric-tile-value ${pctColorClass(acc.totalProfit)}">${formatSignedMoney(acc.totalProfit, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${totalProfitSub}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">时间加权年化 (TWR · 净值法)</span>
                  <span class="metric-tile-value ${pctColorClass(acc.annualizedTwrPct)}">${formatSignedPct(acc.annualizedTwrPct)}</span>
                  <span class="metric-tile-sub">${twrTileSub}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">资金加权年化 (XIRR · 现金流法)</span>
                  <span class="metric-tile-value ${pctColorClass(acc.xirrPct)}">${formatSignedPct(acc.xirrPct)}</span>
                  <span class="metric-tile-sub">${xirrTileSub}</span>
                </div>
                ${sixthTileHtml}
              </div>
            `;
        } else {
            kpiGridHtml = `
              <div class="audit-kpi-grid mb-4">
                <div class="metric-tile">
                  <span class="metric-tile-label">累计净投入本金 (${acc.baseCurrency})</span>
                  <span class="metric-tile-value">${formatCurrency(acc.totalNetDeposits, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${netDepositSub}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">官方期末净值 (${acc.baseCurrency})</span>
                  <span class="metric-tile-value">${formatCurrency(acc.endingNav, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${acc.baseCurrency === 'CNY' ? `截至 ${acc.latestDate}（静态对账期末）` : `≈ ${toCnyApprox(acc.endingNav)} · 截至 ${acc.latestDate}`}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">累计真实投资收益</span>
                  <span class="metric-tile-value ${pctColorClass(acc.totalProfit)}">${formatSignedMoney(acc.totalProfit, acc.baseCurrency)}</span>
                  <span class="metric-tile-sub">${totalProfitSub}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">${acc.chainedTwrPct !== null ? '累计收益率 (TWR)' : '累计投入回报率'}</span>
                  <span class="metric-tile-value ${pctColorClass(acc.chainedTwrPct !== null ? acc.chainedTwrPct : acc.simpleReturnPct)}">${formatSignedPct(acc.chainedTwrPct !== null ? acc.chainedTwrPct : acc.simpleReturnPct)}</span>
                  <span class="metric-tile-sub">统计 ${acc.spanDays} 天 · ${acc.chainedTwrPct !== null ? '区间总涨幅（非年化）' : '累计收益 / 净投入本金'}</span>
                </div>
                <div class="metric-tile">
                  <span class="metric-tile-label">${acc.annualizedTwrPct !== null ? '折合年化收益率 (TWR)' : '折合年化收益率 (XIRR)'}</span>
                  <span class="metric-tile-value ${pctColorClass(acc.annualizedTwrPct !== null ? acc.annualizedTwrPct : acc.xirrPct)}">${formatSignedPct(acc.annualizedTwrPct !== null ? acc.annualizedTwrPct : acc.xirrPct)}</span>
                  <span class="metric-tile-sub">${acc.annualizedTwrPct !== null
                      ? `${periodTwrHints ? `${periodTwrHints}` : '按365天折算'}${acc.xirrPct !== null ? ` · XIRR ${formatSignedPct(acc.xirrPct)}` : ''}`
                      : `按 ${acc.externalFlows.length} 笔出入金精确年化`}</span>
                </div>
              </div>
            `;
        }

        let navCurvePanelHtml = '';
        if (activeSlice) {
            const excessCsi = roundVal(activeSlice.twrPct - activeSlice.csi300Pct);
            const excessSpx = roundVal(activeSlice.twrPct - activeSlice.spxPct);
            const navDiffNote = recSummary && Number.isFinite(Number(recSummary.navDiff))
                ? ` · 期末对账误差 ${formatSignedMoney(recSummary.navDiff, acc.baseCurrency)}`
                : '';
            const preExitNote = capProfile
                ? `前 6 年峰值净投入 ${formatCurrency(capProfile.preExitPeakNetCapital, acc.baseCurrency)}（${capProfile.preExitPeakDate}），长期空仓 ${capProfile.emptyDays} 天`
                : '';

            navCurvePanelHtml = `
              <div class="nav-benchmark-panel mb-4">
                <div class="nav-benchmark-header">
                  <div>
                    <div class="font-semibold text-sm flex items-center gap-2" style="flex-wrap: wrap;">
                      <span>历史净值曲线与基准对比（TWR 净值法）</span>
                      <span class="badge badge-primary">${activeSlice.startDate} ~ ${activeSlice.endDate}</span>
                    </div>
                    <div class="text-xs text-secondary mt-1">
                      基于全部历史交割单 + 腾讯未复权日收盘价逐日还原${navDiffNote}${preExitNote ? ` · ${preExitNote}` : ''}
                    </div>
                  </div>
                  <div class="nav-benchmark-controls">
                    <div class="segmented-control">
                      <button type="button" class="segmented-btn ${reconciliationState.navRange === 'all' ? 'active' : ''}" data-nav-range="all">全部</button>
                      <button type="button" class="segmented-btn ${reconciliationState.navRange === '3y' ? 'active' : ''}" data-nav-range="3y">近3年</button>
                      <button type="button" class="segmented-btn ${reconciliationState.navRange === '1y' ? 'active' : ''}" data-nav-range="1y">近1年</button>
                      ${hasLongEmptyPeriod ? `<button type="button" class="segmented-btn ${reconciliationState.navRange === 'pre_exit' ? 'active' : ''}" data-nav-range="pre_exit">2019~2025清仓前</button>` : ''}
                    </div>
                    <div class="segmented-control">
                      <button type="button" class="segmented-btn ${reconciliationState.navMode === 'benchmark' ? 'active' : ''}" data-nav-mode="benchmark">收益对比</button>
                      <button type="button" class="segmented-btn ${reconciliationState.navMode === 'drawdown' ? 'active' : ''}" data-nav-mode="drawdown">历史回撤</button>
                      <button type="button" class="segmented-btn ${reconciliationState.navMode === 'scale' ? 'active' : ''}" data-nav-mode="scale">资产规模</button>
                    </div>
                  </div>
                </div>

                <div class="nav-benchmark-strip">
                  <div class="nav-benchmark-pill">
                    <span class="nav-benchmark-pill-label">账户区间 TWR（净值法）</span>
                    <span class="nav-benchmark-pill-val ${pctColorClass(activeSlice.twrPct)}">${formatSignedPct(activeSlice.twrPct)}</span>
                    <span class="nav-benchmark-pill-sub">折合年化 ${formatSignedPct(activeSlice.annualizedTwrPct)} · 跨 ${activeSlice.spanDays} 天</span>
                  </div>
                  <div class="nav-benchmark-pill">
                    <span class="nav-benchmark-pill-label">同期沪深 300</span>
                    <span class="nav-benchmark-pill-val ${pctColorClass(activeSlice.csi300Pct)}">${formatSignedPct(activeSlice.csi300Pct)}</span>
                    <span class="nav-benchmark-pill-sub">年化 ${formatSignedPct(activeSlice.csi300AnnPct)} · 超额 ${formatSignedPct(excessCsi)}</span>
                  </div>
                  <div class="nav-benchmark-pill">
                    <span class="nav-benchmark-pill-label">同期标普 500</span>
                    <span class="nav-benchmark-pill-val ${pctColorClass(activeSlice.spxPct)}">${formatSignedPct(activeSlice.spxPct)}</span>
                    <span class="nav-benchmark-pill-sub">年化 ${formatSignedPct(activeSlice.spxAnnPct)} · 超额 ${formatSignedPct(excessSpx)}</span>
                  </div>
                  <div class="nav-benchmark-pill">
                    <span class="nav-benchmark-pill-label">区间最大回撤</span>
                    <span class="nav-benchmark-pill-val text-secondary">${formatSignedPct(activeSlice.maxDrawdownPct)}</span>
                    <span class="nav-benchmark-pill-sub">${activeSlice.maxDrawdownPeakDate} → ${activeSlice.maxDrawdownTroughDate}</span>
                  </div>
                </div>

                <div class="chart-container-tall">
                  <canvas id="reconcile-nav-chart"></canvas>
                </div>
              </div>
            `;
        }

        return {
            activeSlice,
            html: `
              <div class="alert alert-success mb-4" style="font-size: var(--font-size-xs);">
                <span class="alert-icon">${icons.chart}</span>
                <div>
                  <strong>数据口径：官方活动报表（静态对账数据 · 截至 ${acc.latestDate}）</strong>
                  — 本账户所有盈亏与收益率均依据导出的历史对账单逐笔核对（已通过净值守恒与跨期连续性检查），不随今日盘中未导出的波动变化；追加导入新账单 CSV / XLSX 后自动延伸截至日期。
                </div>
              </div>

              ${!acc.continuityOk ? `
                <div class="alert alert-warning mb-4">
                  <span class="alert-icon">${icons.warning}</span>
                  <div>护栏提示：${acc.continuityIssues.map(escapeHtml).join('；')}</div>
                </div>
              ` : ''}

              ${kpiGridHtml}

              ${navCurvePanelHtml}

              <div class="audit-sub-summary mb-4">
                <span>统计周期：<strong>${acc.startDate} ~ ${acc.latestDate}</strong></span>
                <span>市值变动：<strong>${formatSignedMoney(acc.breakdown.markToMarket, acc.baseCurrency)}</strong></span>
                <span>股息(税后)：<strong>${formatSignedMoney(acc.breakdown.dividends + acc.breakdown.withholdingTax, acc.baseCurrency)}</strong></span>
                <span>净利息：<strong>${formatSignedMoney(acc.breakdown.interest, acc.baseCurrency)}</strong></span>
                <span>佣金与费用：<strong>${formatSignedMoney(acc.breakdown.commissionsAndFees, acc.baseCurrency)}</strong></span>
              </div>

              <div class="flex justify-between items-center mb-3" style="flex-wrap: wrap; gap: 10px;">
                <div class="segmented-control">
                  <button type="button" class="segmented-btn ${reconciliationState.subTab === 'stocks' ? 'active' : ''}" data-audit-tab="stocks">个股盈亏排行 (${(acc.stockPnlRanking || []).length})</button>
                  <button type="button" class="segmented-btn ${reconciliationState.subTab === 'periods' ? 'active' : ''}" data-audit-tab="periods">年度对账 (${(recSummary?.annualReturns?.length || acc.periodRows.length)})</button>
                  <button type="button" class="segmented-btn ${reconciliationState.subTab === 'flows' ? 'active' : ''}" data-audit-tab="flows">外部出入金 (${acc.externalFlows.length})</button>
                  <button type="button" class="segmented-btn ${reconciliationState.subTab === 'income' ? 'active' : ''}" data-audit-tab="income">股息与息费 (${acc.incomeExpenseEntries.length})</button>
                  <button type="button" class="segmented-btn ${reconciliationState.subTab === 'trades' ? 'active' : ''}" data-audit-tab="trades">成交明细 (${acc.tradeEntries.length})</button>
                </div>
                <span class="text-xs text-secondary">盈 ${winCount} 只 / 亏 ${lossCount} 只 · 已核对 ${acc.totalEntryCount} 条流水</span>
              </div>

              <div class="table-container" style="max-height: 460px; overflow-y: auto; border: 1px solid var(--color-border); border-radius: var(--radius-lg);">
                ${tableHtml}
              </div>
            `
        };
    };

    /**
     * @brief 渲染尚未导入对账单的实时持仓参考账户主体
     * @param {Object} holdAcc 持仓参考账户汇总
     * @return {string} HTML 字符串
     */
    const renderHoldingsAccountDetail = (holdAcc) => {
        const hasUnrealized = holdAcc.currentUnrealizedPnlCNY !== null;
        const maxAbsPnl = Math.max(1, ...holdAcc.stockPnlRanking.map(s => Math.abs(Number(s.unrealizedPnl) || 0)));

        const rankingHtml = holdAcc.stockPnlRanking.length === 0
            ? '<div class="p-4 text-center text-secondary">该账户当前仅有现金持仓</div>'
            : `
              <table class="table">
                <thead>
                  <tr>
                    <th style="width: 56px;">排名</th>
                    <th>股票名称 / 代码</th>
                    <th class="text-right">当前持仓</th>
                    <th class="text-right">成本 / 现价</th>
                    <th class="text-right">最新市值 (CNY)</th>
                    <th class="hide-mobile" style="min-width: 140px;">持仓浮盈分布</th>
                    <th class="text-right">当前浮盈亏 (CNY)</th>
                  </tr>
                </thead>
                <tbody>
                  ${holdAcc.stockPnlRanking.map((s, idx) => {
                      const pnlVal = Number(s.unrealizedPnl);
                      const hasPnl = s.unrealizedPnl !== null && Number.isFinite(pnlVal);
                      const barDir = pnlVal >= 0 ? 'up' : 'down';
                      const barWidth = hasPnl ? Math.min(100, (Math.abs(pnlVal) / maxAbsPnl) * 100).toFixed(1) : '0';
                      const displayName = decodeUnicodeEscapes(s.name || s.symbol);
                      return `
                        <tr>
                          <td class="font-mono text-secondary">#${idx + 1}</td>
                          <td>
                            <div class="font-medium">${escapeHtml(displayName)}</div>
                            <div class="text-xs text-secondary font-mono">${escapeHtml(s.symbol)}</div>
                          </td>
                          <td class="text-right font-mono">${s.currentQty}</td>
                          <td class="text-right font-mono text-xs">${s.costPrice ? `${s.costPrice} / ${s.price}` : s.price}</td>
                          <td class="text-right font-mono">${formatCurrency(s.marketValueCNY, 'CNY')}</td>
                          <td class="hide-mobile">
                            ${hasPnl ? `
                              <div class="pnl-rank-bar-track">
                                <div class="pnl-rank-bar-fill ${barDir}" style="width: ${barWidth}%;"></div>
                              </div>
                            ` : '-'}
                          </td>
                          <td class="text-right font-mono font-semibold ${hasPnl ? pctColorClass(pnlVal) : 'text-secondary'}">
                            ${hasPnl ? formatSignedMoney(pnlVal, 'CNY') : '未录成本价'}
                          </td>
                        </tr>
                      `;
                  }).join('')}
                </tbody>
              </table>
            `;

        return `
          <div class="alert alert-warning mb-4" style="font-size: var(--font-size-xs);">
            <span class="alert-icon">${icons.warning}</span>
            <div>
              <strong>数据口径：实时持仓估算（尚未接入历史交割单与资金流水）</strong>
              — 以下数据基于“资产管理”中记录的持仓数量与实时行情，仅反映当前在手股票的浮盈亏，不含历史已清仓盈亏、分红与入金时间轴；在对应券商终端导出交割单/资金流水并导入后，即可升级为精确 TWR / XIRR 对账口径并纳入全组合总年化。
            </div>
          </div>

          <div class="audit-kpi-grid mb-4">
            <div class="metric-tile">
              <span class="metric-tile-label">实时持仓总估值 (CNY)</span>
              <span class="metric-tile-value">${formatCurrency(holdAcc.totalValueCNY, 'CNY')}</span>
              <span class="metric-tile-sub">覆盖 ${holdAcc.assetCount} 项资产（实时行情）</span>
            </div>
            <div class="metric-tile">
              <span class="metric-tile-label">证券市值 (CNY)</span>
              <span class="metric-tile-value">${formatCurrency(holdAcc.stockValueCNY, 'CNY')}</span>
              <span class="metric-tile-sub">可用现金 ${formatCurrency(holdAcc.cashValueCNY, 'CNY')}</span>
            </div>
            <div class="metric-tile">
              <span class="metric-tile-label">当前在手浮盈亏 (CNY)</span>
              <span class="metric-tile-value ${hasUnrealized ? pctColorClass(holdAcc.currentUnrealizedPnlCNY) : 'text-secondary'}">
                ${hasUnrealized ? formatSignedMoney(holdAcc.currentUnrealizedPnlCNY, 'CNY') : '--'}
              </span>
              <span class="metric-tile-sub">仅当前持仓（不含历史清仓/股息）</span>
            </div>
            <div class="metric-tile">
              <span class="metric-tile-label">真实历史收益 (TWR/XIRR)</span>
              <span class="metric-tile-value text-secondary">待导入流水</span>
              <span class="metric-tile-sub">需补充出入金与交割单后核算</span>
            </div>
          </div>

          <div class="table-container" style="max-height: 460px; overflow-y: auto; border: 1px solid var(--color-border); border-radius: var(--radius-lg);">
            ${rankingHtml}
          </div>
        `;
    };

    /**
     * @brief 重绘整页对账内容（汇总卡片 + 独立账户卡片）
     */
    const renderAll = () => {
        const ledgerSummary = summarizeBrokerLedger(latestStatements, latestLedger);
        const verifiedAccounts = ledgerSummary.accounts || [];
        const verifiedNames = verifiedAccounts.map(a => a.account);
        const holdingsAccounts = buildHoldingsAccountAudit(latestAssets, latestRates, verifiedNames);
        const combined = computePortfolioCombinedAudit(verifiedAccounts, holdingsAccounts, latestRates);

        const allTabs = [
            ...verifiedAccounts.map(a => ({ name: a.account, isVerified: true, data: a })),
            ...holdingsAccounts.map(h => ({ name: h.account, isVerified: false, data: h }))
        ];

        if (!reconciliationState.selectedAccount || !allTabs.some(t => t.name === reconciliationState.selectedAccount)) {
            reconciliationState.selectedAccount = allTabs[0]?.name || null;
        }
        const activeTab = allTabs.find(t => t.name === reconciliationState.selectedAccount) || null;

        const accountSwitcherHtml = allTabs.length > 0
            ? `
              <div class="account-selector-grid">
                ${allTabs.map(t => {
                    const isActive = t.name === activeTab?.name;
                    const d = t.data;
                    let badgeHtml = '';
                    let navText = '';
                    let navSub = '';
                    let metricLabel = '';
                    let metricVal = '';
                    let metricSub = '';
                    let metricClass = 'text-secondary';
                    let metaText = '';

                    if (t.isVerified) {
                        badgeHtml = '<span class="badge badge-success">✓ 已核对</span>';
                        navText = formatCurrency(d.endingNav, d.baseCurrency);
                        if (d.baseCurrency && d.baseCurrency !== 'CNY') {
                            const fx = Number(latestRates?.[d.baseCurrency]) || 1;
                            navSub = `≈ ${formatCurrency((Number(d.endingNav) || 0) * fx, 'CNY')}`;
                        } else {
                            navSub = '官方对账总资产';
                        }

                        let metricSub = '';
                        if (d.annualizedTwrPct !== null && d.annualizedTwrPct !== undefined) {
                            metricLabel = '年化 TWR';
                            metricVal = formatSignedPct(d.annualizedTwrPct);
                            metricClass = pctColorClass(d.annualizedTwrPct);
                            if (d.xirrPct !== null && d.xirrPct !== undefined) {
                                metricSub = `XIRR ${formatSignedPct(d.xirrPct)}`;
                            }
                        } else {
                            metricLabel = '年化 XIRR';
                            metricVal = formatSignedPct(d.xirrPct);
                            metricClass = pctColorClass(d.xirrPct);
                        }
                        metaText = `净赚 ${formatSignedMoney(d.totalProfit, d.baseCurrency)} · 截至 ${d.latestDate}`;
                    } else {
                        badgeHtml = '<span class="badge badge-warning">实时估算</span>';
                        navText = formatCurrency(d.totalValueCNY, 'CNY');
                        navSub = `实时持仓 ${d.assetCount} 项`;
                        metricLabel = '持仓浮盈';
                        if (d.currentUnrealizedPnlCNY !== null && d.currentUnrealizedPnlCNY !== undefined) {
                            metricVal = formatSignedMoney(d.currentUnrealizedPnlCNY, 'CNY');
                            metricClass = pctColorClass(d.currentUnrealizedPnlCNY);
                        } else {
                            metricVal = '--';
                        }
                        metaText = '仅当前持仓 · 待导历史流水';
                    }

                    return `
                      <button type="button" class="account-selector-card ${isActive ? 'active' : ''}" data-audit-account="${escapeHtml(t.name)}">
                        <div class="account-card-top">
                          <span class="account-card-name">${escapeHtml(t.name)}</span>
                          ${badgeHtml}
                        </div>
                        <div class="account-card-mid">
                          <div>
                            <div class="account-card-nav">${navText}</div>
                            <div class="account-card-nav-sub">${navSub}</div>
                          </div>
                          <div class="account-card-metric">
                            <span class="account-card-metric-label">${metricLabel}</span>
                            <span class="account-card-metric-val ${metricClass}">${metricVal}</span>
                            ${metricSub ? `<span class="account-card-metric-sub">${metricSub}</span>` : ''}
                          </div>
                        </div>
                        <div class="account-card-meta">
                          <span>${metaText}</span>
                          ${isActive ? '<span class="account-card-active-tag">当前查看</span>' : ''}
                        </div>
                      </button>
                    `;
                }).join('')}
              </div>
            `
            : '';

        const verifiedDetailResult = activeTab?.isVerified
            ? renderVerifiedAccountDetail(activeTab.data)
            : null;

        const detailCardHtml = !activeTab
            ? `
              <div class="card">
                <div class="p-4 text-secondary text-sm text-center">暂无可展示的账户持仓或对账单数据，请先在资产管理中导入持仓或上传券商 CSV。</div>
              </div>
            `
            : `
              <div class="card">
                <div class="card-header">
                  <div>
                    <h3 class="card-title flex items-center gap-2" style="flex-wrap: wrap;">
                      <span>单账户独立统计：${escapeHtml(activeTab.name)}</span>
                      ${activeTab.isVerified
                          ? `<span class="badge badge-success">已核对对账单 · 截至 ${activeTab.data.latestDate}</span>`
                          : '<span class="badge badge-warning">仅实时持仓估值</span>'}
                    </h3>
                    <p class="card-subtitle">独立核算单账户投入本金、收益率、盈亏归因与个股盈亏排行</p>
                  </div>
                </div>
                ${accountSwitcherHtml}
                ${activeTab.isVerified
                    ? verifiedDetailResult.html
                    : renderHoldingsAccountDetail(activeTab.data)}
              </div>
            `;

        contentContainer.innerHTML = `
          ${renderPortfolioSummaryCard(combined)}
          ${detailCardHtml}
        `;

        if (verifiedDetailResult?.activeSlice) {
            const chartCanvas = contentContainer.querySelector('#reconcile-nav-chart');
            if (chartCanvas) {
                const pts = verifiedDetailResult.activeSlice.points;
                if (reconciliationState.navMode === 'drawdown') {
                    createDrawdownChart(chartCanvas, pts);
                } else if (reconciliationState.navMode === 'scale') {
                    createNavScaleChart(chartCanvas, pts);
                } else {
                    createNavBenchmarkChart(chartCanvas, pts);
                }
            }
        }

        contentContainer.querySelectorAll('[data-audit-account]').forEach(btn => {
            btn.addEventListener('click', () => {
                reconciliationState.selectedAccount = btn.dataset.auditAccount;
                renderAll();
            });
        });

        contentContainer.querySelectorAll('[data-audit-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                reconciliationState.subTab = btn.dataset.auditTab || 'stocks';
                renderAll();
            });
        });

        contentContainer.querySelectorAll('[data-nav-range]').forEach(btn => {
            btn.addEventListener('click', () => {
                reconciliationState.navRange = btn.dataset.navRange || 'all';
                renderAll();
            });
        });

        contentContainer.querySelectorAll('[data-nav-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                reconciliationState.navMode = btn.dataset.navMode || 'benchmark';
                renderAll();
            });
        });
    };

    container.querySelector('#reconcile-import-csv-btn')?.addEventListener('click', () => {
        requireUnlock(() => showSmartSyncModal(async () => {
            const [stmts, ledger, assets, navCurves] = await Promise.all([
                ledgerService.getStatements().catch(() => latestStatements),
                ledgerService.getLedger().catch(() => latestLedger),
                assetService.getAll().catch(() => latestAssets),
                ledgerService.getNavCurves().catch(() => latestNavCurves)
            ]);
            latestStatements = stmts;
            latestLedger = ledger;
            latestAssets = assets;
            latestNavCurves = navCurves;
            renderAll();
        }, { initialTab: 'ibkr' }));
    });

    try {
        const [assets, statements, ledger, navCurves, rates] = await Promise.all([
            assetService.getAll().catch(() => []),
            ledgerService.getStatements().catch(() => []),
            ledgerService.getLedger().catch(() => []),
            ledgerService.getNavCurves().catch(() => []),
            getExchangeRates().catch(() => latestRates)
        ]);
        latestAssets = assets;
        latestStatements = statements;
        latestLedger = ledger;
        latestNavCurves = navCurves;
        latestRates = rates || latestRates;
        renderAll();
    } catch (error) {
        console.error('Failed to render reconciliation page:', error);
        contentContainer.innerHTML = `
          <div class="alert alert-danger">
            <span class="alert-icon">${icons.warning}</span>
            <div>加载对账数据失败: ${escapeHtml(error.message)}</div>
          </div>
        `;
    }

    assetService.subscribe((assets) => {
        latestAssets = assets || [];
        if (container.isConnected) {
            renderAll();
        }
    });
}

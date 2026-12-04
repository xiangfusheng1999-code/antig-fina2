/**
 * Dashboard Page - Asset Overview
 */
import { assetService } from '../db/database.js';
import { convertToCNY, formatCurrency, getExchangeRates } from '../services/exchangeRate.js';
import { icons } from '../components/navbar.js';
import { createPieChart, createChartLegend } from '../components/charts.js';

// Risk thresholds
const RISK_THRESHOLDS = {
    singleAsset: 0.30,    // 30% for single asset
    singleMarket: 0.50,   // 50% for single market
    riskAssetRatio: 0.80  // 80% for risk assets (stocks)
};

/**
 * Render dashboard page
 */
export async function renderDashboard(container) {
    container.innerHTML = `
    <div class="page">
      <div class="container">
        <div class="page-header">
          <h1 class="page-title">资产总览</h1>
          <p class="page-subtitle">您的跨市场资产配置一目了然</p>
        </div>
        
        <div id="dashboard-content">
          <div class="flex justify-center items-center" style="height: 300px;">
            <div class="text-secondary">加载中...</div>
          </div>
        </div>
      </div>
    </div>
  `;

    const contentContainer = container.querySelector('#dashboard-content');

    const renderWithAssets = async (assets) => {
        if (!assets || assets.length === 0) {
            contentContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icons.chart}</div>
          <h3 class="empty-state-title">暂无资产数据</h3>
          <p class="empty-state-text">请先在"资产管理"页面添加您的资产信息</p>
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

        // Calculate totals and groupings
        const { totalCNY, byMarket, byAsset, riskMetrics } = await calculateAssetData(assets);

        // Render dashboard
        contentContainer.innerHTML = `
      <!-- Stats Cards -->
      <div class="grid-stats mb-6">
        <div class="card stat-card">
          <span class="stat-label">总资产（人民币）</span>
          <span class="stat-value">${formatCurrencyShort(totalCNY)}</span>
          <span class="text-sm text-secondary">${formatCurrency(totalCNY, 'CNY')}</span>
        </div>
        
        <div class="card stat-card">
          <span class="stat-label">资产数量</span>
          <span class="stat-value">${assets.length}</span>
          <span class="text-sm text-secondary">${Object.keys(byMarket).length} 个市场</span>
        </div>
        
        <div class="card stat-card">
          <span class="stat-label">风险资产占比</span>
          <span class="stat-value ${riskMetrics.riskAssetRatio > RISK_THRESHOLDS.riskAssetRatio ? 'text-warning' : ''}">${(riskMetrics.riskAssetRatio * 100).toFixed(1)}%</span>
          <span class="text-sm text-secondary">股票类资产</span>
        </div>
        
        <div class="card stat-card">
          <span class="stat-label">无风险资产占比</span>
          <span class="stat-value text-success">${(riskMetrics.safeAssetRatio * 100).toFixed(1)}%</span>
          <span class="text-sm text-secondary">现金 + 国债</span>
        </div>
      </div>
      
      <!-- Risk Alerts -->
      <div id="risk-alerts" class="mb-6"></div>
      
      <!-- Charts -->
      <div class="grid-charts">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">市场分布</h3>
          </div>
          <div class="chart-container">
            <canvas id="market-chart"></canvas>
          </div>
          <div class="chart-legend mt-4" id="market-legend"></div>
        </div>
        
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">资产分布 (Top 10)</h3>
          </div>
          <div class="chart-container">
            <canvas id="asset-chart"></canvas>
          </div>
          <div class="chart-legend mt-4" id="asset-legend"></div>
        </div>
      </div>
      
      <!-- Detailed Breakdown -->
      <div class="card mt-6">
        <div class="card-header">
          <h3 class="card-title">持仓明细</h3>
        </div>
        <div class="table-container">
          <table class="table">
            <thead>
              <tr>
                <th>资产名称</th>
                <th>市场</th>
                <th class="text-right">市值 (CNY)</th>
                <th class="text-right">占比</th>
              </tr>
            </thead>
            <tbody>
              ${assets
                .sort((a, b) => b.valueCNY - a.valueCNY)
                .slice(0, 10)
                .map(asset => `
                  <tr>
                    <td class="font-medium">${asset.name}</td>
                    <td><span class="badge badge-${getMarketBadgeColor(asset.market)}">${asset.market}</span></td>
                    <td class="text-right">${formatCurrency(asset.valueCNY, 'CNY')}</td>
                    <td class="text-right">${((asset.valueCNY / totalCNY) * 100).toFixed(1)}%</td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

        // Render risk alerts
        renderRiskAlerts(contentContainer.querySelector('#risk-alerts'), riskMetrics);

        // Render charts
        const marketChart = createPieChart(
            contentContainer.querySelector('#market-chart'),
            byMarket
        );
        contentContainer.querySelector('#market-legend').innerHTML = createChartLegend(byMarket);

        // Get top 10 assets for chart
        const top10Assets = {};
        const sortedAssets = Object.entries(byAsset).sort((a, b) => b[1] - a[1]).slice(0, 10);
        sortedAssets.forEach(([name, value]) => {
            top10Assets[name] = value;
        });

        const assetChart = createPieChart(
            contentContainer.querySelector('#asset-chart'),
            top10Assets
        );
        contentContainer.querySelector('#asset-legend').innerHTML = createChartLegend(top10Assets);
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
        const assets = await assetService.getAll();
        await renderWithAssets(assets);
    } catch (error) {
        renderError(error);
    }

    assetService.subscribe((assets) => {
        renderWithAssets(assets).catch(renderError);
    });
}

/**
 * Calculate asset data for dashboard
 */
async function calculateAssetData(assets) {
    let totalCNY = 0;
    const byMarket = {};
    const byAsset = {};

    // Calculate CNY values for each asset
    for (const asset of assets) {
        const value = asset.quantity * asset.price;
        const valueCNY = await convertToCNY(value, asset.currency);
        asset.valueCNY = valueCNY;

        totalCNY += valueCNY;

        // Group by market
        byMarket[asset.market] = (byMarket[asset.market] || 0) + valueCNY;

        // Group by individual asset
        byAsset[asset.name] = (byAsset[asset.name] || 0) + valueCNY;
    }

    // Calculate risk metrics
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

    // Find concentration risks
    const concentrationRisks = [];

    // Single asset concentration
    for (const [name, value] of Object.entries(byAsset)) {
        const ratio = value / totalCNY;
        if (ratio > RISK_THRESHOLDS.singleAsset) {
            concentrationRisks.push({
                type: 'asset',
                name,
                ratio,
                threshold: RISK_THRESHOLDS.singleAsset
            });
        }
    }

    // Single market concentration
    for (const [market, value] of Object.entries(byMarket)) {
        const ratio = value / totalCNY;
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
 * Render risk alerts
 */
function renderRiskAlerts(container, riskMetrics) {
    const alerts = [];

    // High risk asset ratio alert
    if (riskMetrics.riskAssetRatio > RISK_THRESHOLDS.riskAssetRatio) {
        alerts.push({
            type: 'warning',
            message: `风险资产占比过高 (${(riskMetrics.riskAssetRatio * 100).toFixed(1)}%)，建议适当配置无风险资产`
        });
    }

    // Concentration alerts
    for (const risk of riskMetrics.concentrationRisks) {
        if (risk.type === 'asset') {
            alerts.push({
                type: 'warning',
                message: `"${risk.name}" 占比 ${(risk.ratio * 100).toFixed(1)}%，超过单一资产 ${(risk.threshold * 100)}% 警戒线`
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
        <div>资产配置健康，未发现集中度风险</div>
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
 * Get badge color for market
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
 * Format currency in short form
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

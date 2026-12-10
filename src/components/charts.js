/**
 * @file charts.js
 * @brief 图表组件模块
 * @details 基于 Chart.js 封装饼图、柱状图、总资产走势折线图与收益走势柱状图，支持深浅双主题实时切换
 */
import { Chart, registerables } from 'chart.js';

Chart.register(...registerables);

/** @brief 宝石色调市场语义色板 */
const CHART_COLORS = {
    'A股': '#F43F5E',
    '美股': '#3B82F6',
    '港股': '#F59E0B',
    '现金及等价物': '#10B981',
    '现金': '#10B981',
    '国债': '#10B981',
    'default': '#38BDF8'
};

const CHART_COLORS_ARRAY = [
    '#3B82F6',
    '#10B981',
    '#F59E0B',
    '#A855F7',
    '#F43F5E',
    '#38BDF8',
    '#EC4899',
    '#14B8A6'
];

/**
 * @brief 读取当前界面主题对应的 Chart.js 配色 Token
 * @return {Object} 坐标轴、网格、Tooltip 与边框颜色配置
 */
function getChartThemeTokens() {
    const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
    return isLight
        ? {
            isLight: true,
            tickColor: '#64748B',
            gridColor: 'rgba(15, 23, 42, 0.06)',
            zeroLineColor: 'rgba(15, 23, 42, 0.22)',
            tooltipBg: 'rgba(15, 23, 42, 0.94)',
            tooltipBorder: 'rgba(148, 163, 184, 0.25)',
            surfaceBg: '#FFFFFF',
            lineColor: '#2563EB',
            fillTop: 'rgba(37, 99, 235, 0.22)',
            fillBottom: 'rgba(37, 99, 235, 0.01)'
        }
        : {
            isLight: false,
            tickColor: '#94A3B8',
            gridColor: 'rgba(255, 255, 255, 0.06)',
            zeroLineColor: 'rgba(255, 255, 255, 0.22)',
            tooltipBg: 'rgba(9, 12, 18, 0.94)',
            tooltipBorder: 'rgba(255, 255, 255, 0.14)',
            surfaceBg: '#111622',
            lineColor: '#38BDF8',
            fillTop: 'rgba(56, 189, 248, 0.28)',
            fillBottom: 'rgba(56, 189, 248, 0.01)'
        };
}

/**
 * @brief 生成符合当前主题的基础 Chart.js 配置
 * @param {Object} tokens 主题配色对象
 * @return {Object} 基础配置
 */
function createBaseOptions(tokens) {
    return {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: {
                display: false
            },
            tooltip: {
                backgroundColor: tokens.tooltipBg,
                borderColor: tokens.tooltipBorder,
                borderWidth: 1,
                titleColor: '#F8FAFC',
                bodyColor: '#E2E8F0',
                padding: 12,
                titleFont: {
                    family: "'Plus Jakarta Sans', 'Inter', sans-serif",
                    size: 13,
                    weight: '600'
                },
                bodyFont: {
                    family: "'JetBrains Mono', 'Inter', monospace",
                    size: 12
                },
                cornerRadius: 10,
                displayColors: true,
                boxPadding: 4
            }
        }
    };
}

/**
 * @brief 创建资产配置环形分布图
 * @param {HTMLCanvasElement} canvas 画布元素
 * @param {Object} data 名称到金额映射
 * @return {Chart} Chart.js 实例
 */
export function createPieChart(canvas, data) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = Object.keys(data);
    const values = Object.values(data);
    const colors = labels.map((label, i) => CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length]);

    return new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data: values,
                backgroundColor: colors,
                borderColor: tokens.surfaceBg,
                borderWidth: 3,
                hoverOffset: 8
            }]
        },
        options: {
            ...baseOptions,
            cutout: '70%',
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const total = context.dataset.data.reduce((a, b) => a + b, 0);
                            const percentage = total > 0 ? ((context.raw / total) * 100).toFixed(1) : '0.0';
                            const value = formatCurrencyShort(context.raw);
                            return ` ${context.label}: ${value} (${percentage}%)`;
                        }
                    }
                }
            }
        }
    });
}

/**
 * @brief 创建柱状图
 * @param {HTMLCanvasElement} canvas 画布元素
 * @param {Object} data 名称到数值映射
 * @return {Chart} Chart.js 实例
 */
export function createBarChart(canvas, data) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = Object.keys(data);
    const values = Object.values(data);
    const colors = labels.map((label, i) => CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length]);

    return new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                data: values,
                backgroundColor: colors,
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            ...baseOptions,
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'Inter', sans-serif", size: 12 }
                    }
                },
                y: {
                    grid: { color: tokens.gridColor },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: (value) => formatCurrencyShort(value)
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: (context) => ` ${formatCurrencyShort(context.raw)}`
                    }
                }
            }
        }
    });
}

/**
 * @brief 创建总资产历史走势折线面积图
 * @param {HTMLCanvasElement} canvas 目标画布元素
 * @param {Array<Object>} snapshots 升序快照数组
 * @return {Chart} Chart.js 实例
 */
export function createAssetTrendChart(canvas, snapshots = []) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = snapshots.map(item => item.date);
    const values = snapshots.map(item => Number(item.totalCNY) || 0);

    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height || 300);
    gradient.addColorStop(0, tokens.fillTop);
    gradient.addColorStop(1, tokens.fillBottom);

    return new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: '总资产 (CNY)',
                data: values,
                borderColor: tokens.lineColor,
                backgroundColor: gradient,
                borderWidth: 2.5,
                fill: true,
                tension: 0.32,
                pointRadius: snapshots.length <= 35 ? 3.5 : 0,
                pointHoverRadius: 6,
                pointHitRadius: 14,
                pointBackgroundColor: tokens.lineColor,
                pointBorderColor: tokens.surfaceBg,
                pointBorderWidth: 2
            }]
        },
        options: {
            ...baseOptions,
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        maxTicksLimit: 9,
                        font: { family: "'JetBrains Mono', monospace", size: 11 }
                    }
                },
                y: {
                    grid: { color: tokens.gridColor },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: (value) => formatCurrencyShort(value)
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const value = Number(context.raw) || 0;
                            return ` 总资产: ${formatFullCNY(value)}`;
                        },
                        afterLabel: function (context) {
                            const idx = context.dataIndex;
                            const curr = snapshots[idx];
                            const lines = [];
                            if (idx > 0) {
                                const prev = snapshots[idx - 1];
                                const netFlow = Number(curr?.netFlowCNY) || 0;
                                const diff = (Number(curr?.totalCNY) || 0) - (Number(prev?.totalCNY) || 0) - netFlow;
                                lines.push(` 较上期收益: ${formatSignedFullCNY(diff)}`);
                            }
                            if (curr && Number(curr.netFlowCNY)) {
                                lines.push(` 当日净转入: ${formatSignedFullCNY(Number(curr.netFlowCNY))}`);
                            }
                            return lines;
                        }
                    }
                }
            }
        }
    });
}

/**
 * @brief 创建日/月/年收益走势柱状图（红涨绿跌）
 * @param {HTMLCanvasElement} canvas 目标画布元素
 * @param {Array<Object>} items 收益周期条目数组
 * @param {'amount'|'percent'} [metric='amount'] 展示口径（收益额或收益率）
 * @return {Chart} Chart.js 实例
 */
export function createProfitTrendChart(canvas, items = [], metric = 'amount') {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = items.map(item => item.label);
    const values = items.map(item => metric === 'percent' ? item.returnPct : item.profit);
    const colors = values.map(val => {
        if (val > 0) return 'rgba(244, 63, 94, 0.88)';
        if (val < 0) return 'rgba(16, 185, 129, 0.88)';
        return 'rgba(148, 163, 184, 0.45)';
    });

    return new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: metric === 'percent' ? '收益率 (%)' : '收益额 (CNY)',
                data: values,
                backgroundColor: colors,
                borderRadius: 6,
                borderSkipped: false,
                maxBarThickness: 40
            }]
        },
        options: {
            ...baseOptions,
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        maxTicksLimit: 12,
                        font: { family: "'JetBrains Mono', monospace", size: 11 }
                    }
                },
                y: {
                    grid: {
                        color: (ctxItem) => ctxItem.tick?.value === 0 ? tokens.zeroLineColor : tokens.gridColor
                    },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: function (value) {
                            return metric === 'percent'
                                ? `${Number(value).toFixed(1)}%`
                                : formatSignedCurrencyShort(value, false);
                        }
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const item = items[context.dataIndex];
                            if (!item) return '';
                            const signPct = item.returnPct > 0 ? '+' : '';
                            return ` 收益: ${formatSignedFullCNY(item.profit)} (${signPct}${item.returnPct.toFixed(2)}%)`;
                        },
                        afterLabel: function (context) {
                            const item = items[context.dataIndex];
                            if (!item) return [];
                            const lines = [` 期末资产: ${formatFullCNY(item.endTotal)}`];
                            if (item.netFlowCNY) {
                                lines.push(` 期间净转入: ${formatSignedFullCNY(item.netFlowCNY)}`);
                            }
                            return lines;
                        }
                    }
                }
            }
        }
    });
}

/**
 * @brief 生成图表图例 HTML（展示名称、金额简写与占比）
 * @param {Object} data 名称到金额映射
 * @return {string} 图例 HTML 字符串
 */
export function createChartLegend(data) {
    const labels = Object.keys(data);
    const total = Object.values(data).reduce((a, b) => a + b, 0);

    return labels.map((label, i) => {
        const value = data[label];
        const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : '0.0';
        const color = CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length];

        return `
      <div class="chart-legend-item">
        <div class="chart-legend-meta">
          <span class="chart-legend-color" style="background: ${color}"></span>
          <span title="${label}">${label}</span>
        </div>
        <span class="font-mono text-secondary">${percentage}%</span>
      </div>
    `;
    }).join('');
}

/**
 * @brief 格式化简短人民币金额（支持正负数）
 * @param {number} amount 金额
 * @return {string} 格式化字符串
 */
function formatCurrencyShort(amount) {
    const num = Number(amount) || 0;
    const abs = Math.abs(num);
    const sign = num < 0 ? '-' : '';
    if (abs >= 100000000) {
        return `${sign}¥${(abs / 100000000).toFixed(2)}亿`;
    } else if (abs >= 10000) {
        return `${sign}¥${(abs / 10000).toFixed(2)}万`;
    } else {
        return `${sign}¥${abs.toFixed(2)}`;
    }
}

/**
 * @brief 格式化带符号的简短人民币金额
 * @param {number} amount 金额
 * @param {boolean} [withPlus=true] 正数是否显示加号
 * @return {string} 格式化字符串
 */
function formatSignedCurrencyShort(amount, withPlus = true) {
    const num = Number(amount) || 0;
    const prefix = num > 0 && withPlus ? '+' : '';
    return `${prefix}${formatCurrencyShort(num)}`;
}

/**
 * @brief 格式化完整人民币金额
 * @param {number} amount 金额
 * @return {string} 格式化字符串
 */
function formatFullCNY(amount) {
    const num = Number(amount) || 0;
    const sign = num < 0 ? '-' : '';
    const formatted = new Intl.NumberFormat('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(Math.abs(num));
    return `${sign}¥${formatted}`;
}

/**
 * @brief 格式化带正负号的完整人民币金额
 * @param {number} amount 金额
 * @return {string} 格式化字符串
 */
function formatSignedFullCNY(amount) {
    const num = Number(amount) || 0;
    const prefix = num > 0 ? '+' : '';
    return `${prefix}${formatFullCNY(num)}`;
}

/**
 * @brief 创建账户净值（TWR 基金份额法）与沪深300/标普500累计收益率对比折线图
 * @param {HTMLCanvasElement} canvas 目标画布元素
 * @param {Array<Object>} points sliceNavSeriesForRange 返回的归一化序列
 * @return {Chart} Chart.js 实例
 */
export function createNavBenchmarkChart(canvas, points = []) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = points.map(pt => pt.date);
    const accountSeries = points.map(pt => Number(pt.accountPct) || 0);
    const csiSeries = points.map(pt => Number(pt.csi300Pct) || 0);
    const spxSeries = points.map(pt => Number(pt.spxPct) || 0);

    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height || 300);
    gradient.addColorStop(0, tokens.fillTop);
    gradient.addColorStop(1, tokens.fillBottom);

    return new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [
                {
                    label: '账户净值 (TWR)',
                    data: accountSeries,
                    borderColor: tokens.lineColor,
                    backgroundColor: gradient,
                    borderWidth: 2.5,
                    fill: true,
                    tension: 0.2,
                    pointRadius: points.length <= 40 ? 3 : 0,
                    pointHoverRadius: 5,
                    pointHitRadius: 12
                },
                {
                    label: '沪深300',
                    data: csiSeries,
                    borderColor: '#f59e0b',
                    backgroundColor: 'transparent',
                    borderWidth: 1.8,
                    borderDash: [5, 4],
                    fill: false,
                    tension: 0.2,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    pointHitRadius: 10
                },
                {
                    label: '标普500',
                    data: spxSeries,
                    borderColor: '#10b981',
                    backgroundColor: 'transparent',
                    borderWidth: 1.8,
                    borderDash: [5, 4],
                    fill: false,
                    tension: 0.2,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    pointHitRadius: 10
                }
            ]
        },
        options: {
            ...baseOptions,
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        maxTicksLimit: 9,
                        font: { family: "'JetBrains Mono', monospace", size: 11 }
                    }
                },
                y: {
                    grid: { color: tokens.gridColor },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: value => `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(0)}%`
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                legend: {
                    display: true,
                    position: 'top',
                    labels: {
                        color: tokens.textColor,
                        usePointStyle: true,
                        boxWidth: 10,
                        font: { size: 12 }
                    }
                },
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const val = Number(context.raw) || 0;
                            const sign = val > 0 ? '+' : '';
                            return ` ${context.dataset.label}: ${sign}${val.toFixed(2)}%`;
                        },
                        afterBody: function (items) {
                            const idx = items?.[0]?.dataIndex;
                            const pt = idx !== undefined ? points[idx] : null;
                            if (!pt) return [];
                            const lines = [
                                ` 单位净值: ${Number(pt.unitNav).toFixed(4)}`,
                                ` 账户总资产: ${formatFullCNY(pt.totalNav)}`,
                                ` 当前回撤: ${Number(pt.drawdownPct).toFixed(2)}%`
                            ];
                            if (Number(pt.netFlow)) {
                                lines.push(` 当日银证净转入: ${formatSignedFullCNY(pt.netFlow)}`);
                            }
                            return lines;
                        }
                    }
                }
            }
        }
    });
}

/**
 * @brief 创建历史动态回撤水下曲线图（Drawdown %）
 * @param {HTMLCanvasElement} canvas 目标画布元素
 * @param {Array<Object>} points sliceNavSeriesForRange 返回的序列
 * @return {Chart} Chart.js 实例
 */
export function createDrawdownChart(canvas, points = []) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = points.map(pt => pt.date);
    const ddSeries = points.map(pt => Number(pt.drawdownPct) || 0);

    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height || 300);
    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.04)');
    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.28)');

    return new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: '历史回撤 (%)',
                data: ddSeries,
                borderColor: tokens.lossColor,
                backgroundColor: gradient,
                borderWidth: 2,
                fill: 'origin',
                tension: 0.15,
                pointRadius: 0,
                pointHoverRadius: 5,
                pointHitRadius: 12
            }]
        },
        options: {
            ...baseOptions,
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        maxTicksLimit: 9,
                        font: { family: "'JetBrains Mono', monospace", size: 11 }
                    }
                },
                y: {
                    max: 0,
                    grid: { color: tokens.gridColor },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: value => `${Number(value).toFixed(0)}%`
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const val = Number(context.raw) || 0;
                            return ` 较历史最高回撤: ${val.toFixed(2)}%`;
                        },
                        afterLabel: function (context) {
                            const pt = points[context.dataIndex];
                            if (!pt) return [];
                            return [
                                ` 单位净值: ${Number(pt.unitNav).toFixed(4)}`,
                                ` 账户总资产: ${formatFullCNY(pt.totalNav)}`
                            ];
                        }
                    }
                }
            }
        }
    });
}

/**
 * @brief 创建历史账户总资产规模（CNY）走势图
 * @param {HTMLCanvasElement} canvas 目标画布元素
 * @param {Array<Object>} points sliceNavSeriesForRange 返回的序列
 * @return {Chart} Chart.js 实例
 */
export function createNavScaleChart(canvas, points = []) {
    const ctx = canvas.getContext('2d');
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    const tokens = getChartThemeTokens();
    const baseOptions = createBaseOptions(tokens);
    const labels = points.map(pt => pt.date);
    const scaleSeries = points.map(pt => Number(pt.totalNav) || 0);

    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height || 300);
    gradient.addColorStop(0, tokens.fillTop);
    gradient.addColorStop(1, tokens.fillBottom);

    return new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: '账户总资产 (CNY)',
                data: scaleSeries,
                borderColor: tokens.lineColor,
                backgroundColor: gradient,
                borderWidth: 2.2,
                fill: true,
                tension: 0.15,
                pointRadius: 0,
                pointHoverRadius: 5,
                pointHitRadius: 12
            }]
        },
        options: {
            ...baseOptions,
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: {
                        color: tokens.tickColor,
                        maxTicksLimit: 9,
                        font: { family: "'JetBrains Mono', monospace", size: 11 }
                    }
                },
                y: {
                    grid: { color: tokens.gridColor },
                    ticks: {
                        color: tokens.tickColor,
                        font: { family: "'JetBrains Mono', monospace", size: 11 },
                        callback: value => formatCurrencyShort(value)
                    }
                }
            },
            plugins: {
                ...baseOptions.plugins,
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            return ` 账户总资产: ${formatFullCNY(context.raw)}`;
                        },
                        afterLabel: function (context) {
                            const pt = points[context.dataIndex];
                            if (!pt) return [];
                            const lines = [` 净值法累计收益: ${Number(pt.accountPct) > 0 ? '+' : ''}${Number(pt.accountPct).toFixed(2)}%`];
                            if (Number(pt.netFlow)) {
                                lines.push(` 当日银证净转入: ${formatSignedFullCNY(pt.netFlow)}`);
                            }
                            return lines;
                        }
                    }
                }
            }
        }
    });
}

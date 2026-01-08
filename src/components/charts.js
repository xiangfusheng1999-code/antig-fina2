/**
 * Charts Component
 */
import { Chart, registerables } from 'chart.js';

// Register Chart.js components
Chart.register(...registerables);

// Apple-style chart colors
const CHART_COLORS = {
    'A股': '#FF3B30',
    '美股': '#007AFF',
    '港股': '#FF9500',
    '现金': '#34C759',
    '国债': '#AF52DE',
    'default': '#5AC8FA'
};

const CHART_COLORS_ARRAY = [
    '#007AFF',  // Blue
    '#34C759',  // Green
    '#FF9500',  // Orange
    '#AF52DE',  // Purple
    '#FF2D55',  // Pink
    '#5AC8FA',  // Cyan
    '#FFCC00',  // Yellow
    '#FF3B30'   // Red
];

/**
 * Chart default options with Apple styling
 */
const defaultOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
        legend: {
            display: false
        },
        tooltip: {
            backgroundColor: 'rgba(0, 0, 0, 0.8)',
            padding: 12,
            titleFont: {
                family: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                size: 13,
                weight: '600'
            },
            bodyFont: {
                family: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                size: 12
            },
            cornerRadius: 8,
            displayColors: true,
            boxPadding: 4
        }
    }
};

/**
 * Create pie chart for asset allocation
 */
export function createPieChart(canvas, data, title = '') {
    const ctx = canvas.getContext('2d');

    // Destroy existing chart if any
    const existingChart = Chart.getChart(canvas);
    if (existingChart) {
        existingChart.destroy();
    }

    const labels = Object.keys(data);
    const values = Object.values(data);
    const colors = labels.map((label, i) => CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length]);

    return new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: values,
                backgroundColor: colors,
                borderWidth: 0,
                hoverOffset: 8
            }]
        },
        options: {
            ...defaultOptions,
            cutout: '65%',
            plugins: {
                ...defaultOptions.plugins,
                tooltip: {
                    ...defaultOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            const total = context.dataset.data.reduce((a, b) => a + b, 0);
                            const percentage = ((context.raw / total) * 100).toFixed(1);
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
 * Create bar chart
 */
export function createBarChart(canvas, data, title = '') {
    const ctx = canvas.getContext('2d');

    const existingChart = Chart.getChart(canvas);
    if (existingChart) {
        existingChart.destroy();
    }

    const labels = Object.keys(data);
    const values = Object.values(data);
    const colors = labels.map((label, i) => CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length]);

    return new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                data: values,
                backgroundColor: colors,
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            ...defaultOptions,
            scales: {
                x: {
                    grid: {
                        display: false
                    },
                    ticks: {
                        font: {
                            family: "'Inter', sans-serif",
                            size: 12
                        }
                    }
                },
                y: {
                    grid: {
                        color: 'rgba(0, 0, 0, 0.06)'
                    },
                    ticks: {
                        font: {
                            family: "'Inter', sans-serif",
                            size: 11
                        },
                        callback: function (value) {
                            return formatCurrencyShort(value);
                        }
                    }
                }
            },
            plugins: {
                ...defaultOptions.plugins,
                tooltip: {
                    ...defaultOptions.plugins.tooltip,
                    callbacks: {
                        label: function (context) {
                            return ` ${formatCurrencyShort(context.raw)}`;
                        }
                    }
                }
            }
        }
    });
}

/**
 * Create chart legend
 */
export function createChartLegend(data) {
    const labels = Object.keys(data);
    const total = Object.values(data).reduce((a, b) => a + b, 0);

    return labels.map((label, i) => {
        const value = data[label];
        const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : 0;
        const color = CHART_COLORS[label] || CHART_COLORS_ARRAY[i % CHART_COLORS_ARRAY.length];

        return `
      <div class="chart-legend-item">
        <span class="chart-legend-color" style="background: ${color}"></span>
        <span>${label}</span>
        <span class="text-secondary">${percentage}%</span>
      </div>
    `;
    }).join('');
}

/**
 * Format currency in short form (e.g., 1.2万, 350万)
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

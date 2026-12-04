/**
 * @file priceRefreshService.js
 * @brief 股票报价刷新、启动自动同步与今日快照更新服务
 * @details 统一封装全量行情刷新与启动自检逻辑，供应用入口及资产页复用
 */
import { assetService } from '../db/database.js';
import { getStockQuote, decodeUnicodeEscapes } from './stockApi.js';
import { getExchangeRates, refreshExchangeRates } from './exchangeRate.js';
import { recordTodaySnapshot } from './snapshotService.js';

let hasRunStartupRefresh = false;
let startupPromise = null;

/**
 * @brief 规范化股票代码格式
 * @param {string|null} symbol 原始代码
 * @param {string} market 所属市场
 * @return {string|null} 标准化代码
 */
function normalizeSymbol(symbol, market) {
    if (!symbol) return null;
    const trimmed = symbol.trim().toUpperCase();
    if (market === 'A股') {
        if (/^\d{6}\.(SS|SZ)$/.test(trimmed)) return trimmed;
        if (/^\d{6}\.(SH|SHH)$/.test(trimmed)) return `${trimmed.slice(0, 6)}.SS`;
        if (/^\d{6}\.SHZ$/.test(trimmed)) return `${trimmed.slice(0, 6)}.SZ`;
        if (/^\d{6}$/.test(trimmed)) return trimmed.startsWith('6') ? `${trimmed}.SS` : `${trimmed}.SZ`;
    }
    if (market === '港股') {
        if (/^\d{4,5}\.HK$/.test(trimmed)) return trimmed;
        if (/^\d{4,5}$/.test(trimmed)) return `${trimmed}.HK`;
    }
    return trimmed;
}

/**
 * @brief 尝试从资产名称中提取股票代码（兼容无 symbol 的历史或 CSV 数据）
 * @param {string} name 资产名称
 * @return {string|null} 提取出的代码
 */
function extractSymbolFromName(name) {
    if (!name) return null;
    const match = name.match(/^\s*([A-Za-z0-9.\-]+)\s*[-–—]/);
    if (match && match[1]) return match[1];
    const leadingToken = name.match(/^\s*([A-Za-z0-9.\-]{2,})\s+/);
    if (leadingToken && leadingToken[1]) return leadingToken[1];
    if (/^[A-Za-z0-9.\-]+$/.test(name.trim())) return name.trim();
    if (/^\d{6}/.test(name.trim())) return name.trim().slice(0, 6);
    return null;
}

/**
 * @brief 广播应用级刷新状态事件，供 Dashboard 顶部状态条展示
 * @param {Object} detail 状态载荷（status、message、updatedAt 等）
 */
function emitRefreshStatus(detail) {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('app:refresh-status', { detail }));
    }
}

/**
 * @brief 同步刷新所有持仓的当日资产快照
 * @param {string} [source='asset_change'] 快照来源标记
 * @return {Promise<Object|null>} 记录的快照摘要
 */
export async function syncTodaySnapshot(source = 'asset_change') {
    const [assets, rates] = await Promise.all([
        assetService.getAll(),
        getExchangeRates()
    ]);
    return await recordTodaySnapshot(assets, rates, source);
}

/**
 * @brief 刷新全部股票资产的最新报价，并自动同步今日资产快照
 * @param {Function|null} [onProgress=null] 进度回调 (current, total, name)
 * @param {Object} [options={}] 刷新选项
 * @param {string} [options.source='manual_refresh'] 写入快照的来源标识
 * @return {Promise<{ updated: number, failed: number, unchanged: number, total: number, failedAssets: Array }>} 刷新统计
 */
export async function refreshAllPrices(onProgress = null, options = {}) {
    const { source = 'manual_refresh' } = options;
    const assets = await assetService.getAll();

    for (const asset of assets) {
        let pendingUpdate = null;

        // 自动清洗历史遗留的 \uXXXX 乱码名称
        if (asset.name && /\\+u[0-9a-fA-F]{4}/.test(asset.name)) {
            const cleanName = decodeUnicodeEscapes(asset.name);
            if (cleanName !== asset.name) {
                asset.name = cleanName;
                pendingUpdate = { ...(pendingUpdate || asset), name: cleanName };
            }
        }

        if (!asset.symbol && !['现金', '国债'].includes(asset.market)) {
            const inferred = normalizeSymbol(extractSymbolFromName(asset.name), asset.market);
            if (inferred) {
                asset.symbol = inferred;
                pendingUpdate = { ...(pendingUpdate || asset), symbol: inferred };
            }
        } else if (asset.market === 'A股' && asset.symbol && /\.(SH|SHH|SHZ)$/i.test(asset.symbol)) {
            const upgradedSymbol = normalizeSymbol(asset.symbol, 'A股');
            if (upgradedSymbol && upgradedSymbol !== asset.symbol) {
                asset.symbol = upgradedSymbol;
                pendingUpdate = { ...(pendingUpdate || asset), symbol: upgradedSymbol };
            }
        }

        if (pendingUpdate) {
            await assetService.update(asset.id, pendingUpdate);
        }
    }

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
            // 美股以 IBKR 同步数据为准：已有有效价格时不覆盖
            const isIbkrUsStock = asset.market === '美股'
                && (asset.source === 'ibkr' || asset.account === 'IBKR')
                && (Number(asset.price) || 0) > 0;
            if (isIbkrUsStock) {
                unchanged++;
                continue;
            }

            const quote = await getStockQuote(asset.symbol);

            if (quote && quote.price) {
                const oldPrice = Number(asset.price) || 0;
                const newPrice = Number(quote.price);
                const priceChanged = Math.abs(newPrice - oldPrice) > 0.001;

                // A股/港股若仍是英文旧名或带旧 .SHH/.SHZ 前缀，自动清洗为“标准代码 - 中文名”
                let nextName = asset.name;
                const isCnOrHk = asset.market === 'A股' || asset.market === '港股';
                const quoteHasChinese = quote.name && /[\u4e00-\u9fff]/.test(quote.name);
                const needsChineseFix = !/[\u4e00-\u9fff]/.test(asset.name || '') || /\.(SHH|SHZ)\b/i.test(asset.name || '');
                if (isCnOrHk && quoteHasChinese && needsChineseFix) {
                    nextName = `${asset.symbol} - ${quote.name}`;
                }
                const nameChanged = nextName !== asset.name;

                if (priceChanged || nameChanged) {
                    await assetService.update(asset.id, {
                        ...asset,
                        name: nextName,
                        price: newPrice
                    });
                    asset.name = nextName;
                    asset.price = newPrice;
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

        // 控制请求间隔，兼顾刷新速度与避免上游频控
        if (i < stockAssets.length - 1) {
            await new Promise(resolve => setTimeout(resolve, 350));
        }
    }

    // 刷新完成后同步最新汇率与今日快照
    try {
        const [latestAssets, rates] = await Promise.all([
            assetService.getAll(),
            getExchangeRates()
        ]);
        await recordTodaySnapshot(latestAssets, rates, source);
    } catch (snapError) {
        console.error('[Refresh] Record snapshot failed:', snapError);
    }

    return { updated, failed, unchanged, total: stockAssets.length, failedAssets };
}

/**
 * @brief 每次打开应用自动执行一次：刷新汇率、刷新全部股票报价并更新今日快照
 * @details 内置模块级防重入锁，同一会话内切换页面不会重复触发
 * @return {Promise<Object|null>} 刷新结果摘要
 */
export function runStartupAutoRefresh() {
    if (hasRunStartupRefresh && startupPromise) {
        return startupPromise;
    }

    hasRunStartupRefresh = true;
    emitRefreshStatus({ status: 'running', message: '正在自动同步最新行情与汇率...' });

    startupPromise = (async () => {
        try {
            await refreshExchangeRates().catch(() => getExchangeRates());
            const result = await refreshAllPrices((current, total, name) => {
                emitRefreshStatus({
                    status: 'running',
                    message: `正在同步行情 (${current}/${total}): ${name}`
                });
            }, { source: 'auto_open' });

            const nowText = new Date().toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit'
            });
            emitRefreshStatus({
                status: 'done',
                updatedAt: nowText,
                result,
                message: result.total > 0
                    ? `已自动更新 (${nowText}) · 变动 ${result.updated} 项`
                    : `已同步快照 (${nowText})`
            });
            return result;
        } catch (error) {
            console.error('[StartupRefresh] Failed:', error);
            emitRefreshStatus({
                status: 'error',
                message: '自动行情同步失败，已展示最新缓存数据'
            });
            return null;
        }
    })();

    return startupPromise;
}

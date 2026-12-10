/**
 * @file assetGrouping.js
 * @brief 资产按市场/按证券账户分组及现金分合展示纯函数模块
 * @details 统一封装“按证券账户分类时各账户现金分开展示、按市场等其他模式时现金合并展示”的业务规则
 */
import {
    CASH_EQUIVALENT_MARKET,
    isCashEquivalentMarket,
    isBondCashEtfSymbol,
    normalizeAccountName
} from './accountSyncService.js';
import { decodeUnicodeEscapes } from './stockApi.js';

const MARKET_ORDER = ['A股', '美股', '港股', CASH_EQUIVALENT_MARKET];

/**
 * @brief 读取资产条目的折算人民币市值
 * @param {Object} asset 资产对象
 * @return {number} 人民币市值
 */
function getAssetValueCNY(asset) {
    const val = asset?.valueCNY ?? asset?.totalValueCNY;
    if (Number.isFinite(Number(val))) {
        return Number(val);
    }
    return (Number(asset?.quantity) || 0) * (Number(asset?.price) || 0);
}

/**
 * @brief 判断资产是否属于现金或现金等价物类别
 * @param {Object} asset 资产对象
 * @return {boolean} 是否为现金或现金等价物资产
 */
export function isCashAsset(asset) {
    return isCashEquivalentMarket(asset?.market)
        || asset?.type === '现金'
        || asset?.type === '现金等价物'
        || asset?.type === '短债ETF'
        || isBondCashEtfSymbol(asset?.symbol);
}

/**
 * @brief 归一化分组用的市场大类（将历史现金/国债/短债统一归入“现金及等价物”）
 * @param {Object} asset 资产对象
 * @return {string} 市场大类名称
 */
function normalizeGroupMarket(asset) {
    return isCashAsset(asset) ? CASH_EQUIVALENT_MARKET : (asset?.market || '其他');
}

/**
 * @brief 生成带所属账户标识的现金/等价物展示名称
 * @param {Object} asset 现金或等价物资产对象
 * @return {string} 规范展示名称（带代码标的保留代码前缀，纯现金附带账户归属）
 */
export function formatAccountCashName(asset) {
    const rawName = decodeUnicodeEscapes(asset?.name || '现金').trim() || '现金';
    if (asset?.symbol) {
        return rawName;
    }
    const accountName = normalizeAccountName(asset?.account);
    if (rawName.includes(accountName)) {
        return rawName;
    }
    return `${accountName} · ${rawName}`;
}

/**
 * @brief 将多条现金资产合并为单条汇总现金对象（保留子明细供展开）
 * @param {Array<Object>} cashAssets 现金资产列表（需已含 valueCNY 或 totalValueCNY）
 * @return {Object|null} 合并后的现金摘要对象；为空时返回 null
 */
export function mergeCashAssets(cashAssets = []) {
    if (!Array.isArray(cashAssets) || cashAssets.length === 0) {
        return null;
    }

    const sortedChildren = [...cashAssets].sort((a, b) => getAssetValueCNY(b) - getAssetValueCNY(a));
    const totalCNY = sortedChildren.reduce((sum, item) => sum + getAssetValueCNY(item), 0);
    const roundedTotalCNY = Math.round(totalCNY * 100) / 100;

    const accountTotals = new Map();
    for (const item of sortedChildren) {
        const acc = normalizeAccountName(item.account);
        accountTotals.set(acc, (accountTotals.get(acc) || 0) + getAssetValueCNY(item));
    }
    const uniqueAccounts = Array.from(accountTotals.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([acc]) => acc);

    return {
        id: '__merged_cash__',
        isMergedCash: true,
        name: '现金及等价物（合并）',
        symbol: null,
        market: CASH_EQUIVALENT_MARKET,
        currency: 'CNY',
        type: '现金及等价物',
        quantity: roundedTotalCNY,
        price: 1,
        totalValue: roundedTotalCNY,
        totalValueCNY: roundedTotalCNY,
        valueCNY: roundedTotalCNY,
        account: uniqueAccounts.join(' / '),
        accounts: uniqueAccounts,
        children: sortedChildren
    };
}

/**
 * @brief 构建资产总览页所需的分布数据与持仓明细行
 * @param {Array<Object>} assetsWithValueCNY 已计算人民币市值的资产列表
 * @param {'market'|'account'} [mode='market'] 分类视角：按市场（合并现金）或按证券账户（现金分开）
 * @return {{ primaryDistribution: Object, holdingDistribution: Object, detailRows: Array<Object> }} 视图聚合数据
 */
export function buildDashboardViewData(assetsWithValueCNY = [], mode = 'market') {
    const isAccountMode = mode === 'account';
    const primaryDistribution = {};

    for (const asset of assetsWithValueCNY) {
        const valCNY = getAssetValueCNY(asset);
        const key = isAccountMode
            ? normalizeAccountName(asset.account)
            : normalizeGroupMarket(asset);
        primaryDistribution[key] = (primaryDistribution[key] || 0) + valCNY;
    }

    const sortedPrimary = Object.fromEntries(
        Object.entries(primaryDistribution)
            .filter(([, val]) => val > 0)
            .sort((a, b) => b[1] - a[1])
    );

    if (isAccountMode) {
        // 按证券账户模式：不同账户的现金分开展示
        const nameCount = new Map();
        for (const asset of assetsWithValueCNY) {
            if (!isCashAsset(asset)) {
                const base = decodeUnicodeEscapes(asset.name || '未命名资产');
                nameCount.set(base, (nameCount.get(base) || 0) + 1);
            }
        }

        const rows = assetsWithValueCNY.map(asset => {
            const valCNY = getAssetValueCNY(asset);
            const accountName = normalizeAccountName(asset.account);
            const cash = isCashAsset(asset);
            const baseName = cash
                ? formatAccountCashName(asset)
                : decodeUnicodeEscapes(asset.name || '未命名资产');
            const chartLabel = !cash && (nameCount.get(baseName) || 0) > 1
                ? `${baseName} (${accountName})`
                : baseName;

            return {
                ...asset,
                displayName: baseName,
                chartLabel,
                accountName,
                accounts: [accountName],
                valueCNY: valCNY,
                isCash: cash
            };
        }).sort((a, b) => b.valueCNY - a.valueCNY);

        const holdingDistribution = {};
        for (const row of rows.slice(0, 10)) {
            if (row.valueCNY > 0) {
                holdingDistribution[row.chartLabel] = (holdingDistribution[row.chartLabel] || 0) + row.valueCNY;
            }
        }

        return {
            primaryDistribution: sortedPrimary,
            holdingDistribution,
            detailRows: rows.slice(0, 10)
        };
    }

    // 按市场 / 其他模式：所有账户的现金合并展示
    const cashAssets = [];
    const nonCashMap = new Map();

    for (const asset of assetsWithValueCNY) {
        const valCNY = getAssetValueCNY(asset);
        const accountName = normalizeAccountName(asset.account);

        if (isCashAsset(asset)) {
            cashAssets.push({ ...asset, valueCNY: valCNY });
            continue;
        }

        const baseName = decodeUnicodeEscapes(asset.name || '未命名资产');
        if (!nonCashMap.has(baseName)) {
            nonCashMap.set(baseName, {
                ...asset,
                displayName: baseName,
                chartLabel: baseName,
                accountName,
                accounts: [accountName],
                valueCNY: valCNY,
                isCash: false
            });
        } else {
            const existing = nonCashMap.get(baseName);
            existing.valueCNY += valCNY;
            if (!existing.accounts.includes(accountName)) {
                existing.accounts.push(accountName);
                existing.accountName = existing.accounts.join(' / ');
            }
        }
    }

    const rows = Array.from(nonCashMap.values());
    const mergedCash = mergeCashAssets(cashAssets);
    if (mergedCash) {
        rows.push({
            ...mergedCash,
            displayName: mergedCash.name,
            chartLabel: mergedCash.name,
            accountName: mergedCash.account,
            isCash: true
        });
    }

    rows.sort((a, b) => b.valueCNY - a.valueCNY);

    const holdingDistribution = {};
    for (const row of rows.slice(0, 10)) {
        if (row.valueCNY > 0) {
            holdingDistribution[row.chartLabel] = row.valueCNY;
        }
    }

    return {
        primaryDistribution: sortedPrimary,
        holdingDistribution,
        detailRows: rows.slice(0, 10)
    };
}

/**
 * @brief 构建资产管理页的分组列表数据结构
 * @param {Array<Object>} assetsWithValueCNY 已计算 totalValueCNY 的资产列表
 * @param {'market'|'account'} [groupBy='market'] 分组维度
 * @return {Array<{ key: string, groupBy: string, totalCNY: number, rawCount: number, items: Array<Object> }>} 排序后的分组数组
 */
export function buildAssetListGroups(assetsWithValueCNY = [], groupBy = 'market') {
    const isAccountMode = groupBy === 'account';
    const grouped = new Map();

    for (const asset of assetsWithValueCNY) {
        const key = isAccountMode
            ? normalizeAccountName(asset.account)
            : normalizeGroupMarket(asset);
        if (!grouped.has(key)) {
            grouped.set(key, []);
        }
        grouped.get(key).push(asset);
    }

    const keys = Array.from(grouped.keys()).sort((a, b) => {
        if (isAccountMode) {
            const sumA = grouped.get(a).reduce((s, item) => s + getAssetValueCNY(item), 0);
            const sumB = grouped.get(b).reduce((s, item) => s + getAssetValueCNY(item), 0);
            return sumB - sumA;
        }
        const idxA = MARKET_ORDER.indexOf(a);
        const idxB = MARKET_ORDER.indexOf(b);
        return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
    });

    return keys.map(key => {
        const rawItems = [...grouped.get(key)].sort((a, b) => getAssetValueCNY(b) - getAssetValueCNY(a));
        const totalCNY = rawItems.reduce((sum, item) => sum + getAssetValueCNY(item), 0);

        let items = rawItems;
        if (!isAccountMode && key === CASH_EQUIVALENT_MARKET && rawItems.length >= 2) {
            const merged = mergeCashAssets(rawItems);
            items = merged ? [merged] : rawItems;
        }

        return {
            key,
            groupBy: isAccountMode ? 'account' : 'market',
            totalCNY,
            rawCount: rawItems.length,
            items
        };
    });
}

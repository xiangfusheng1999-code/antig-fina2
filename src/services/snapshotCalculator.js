/**
 * @file snapshotCalculator.js
 * @brief 资产快照计算与日/月/年/年化收益聚合纯函数模块
 * @details 不依赖浏览器或 Firebase 运行环境，用于客户端统计与离线单元测试
 */

/**
 * @brief 获取指定日期的本地日历键（YYYY-MM-DD）
 * @details 使用本地年月日拼接，避免 UTC 时差导致跨日偏差
 * @param {Date} [date=new Date()] 目标日期对象
 * @return {string} 形如 YYYY-MM-DD 的日期字符串
 */
export function getLocalDateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * @brief 计算两个日期字符串（YYYY-MM-DD）之间的自然日天数差
 * @param {string} startDateStr 起始日期
 * @param {string} endDateStr 结束日期
 * @return {number} 自然日天数差（非负整数）
 */
export function daysBetweenDates(startDateStr, endDateStr) {
    if (!startDateStr || !endDateStr) return 0;
    const [sy, sm, sd] = startDateStr.split('-').map(Number);
    const [ey, em, ed] = endDateStr.split('-').map(Number);
    const startUtc = Date.UTC(sy, sm - 1, sd);
    const endUtc = Date.UTC(ey, em - 1, ed);
    return Math.max(0, Math.round((endUtc - startUtc) / 86400000));
}

/**
 * @brief 根据持仓列表与汇率计算总资产及各市场分布
 * @param {Array<Object>} assets 资产列表
 * @param {Object} rates 汇率映射对象（如 { USD: 7.25, HKD: 0.93, CNY: 1.0 }）
 * @return {{ totalCNY: number, byMarket: Object, assetCount: number }} 汇总结果
 */
export function calculateAssetsTotals(assets = [], rates = {}) {
    const normalizedRates = {
        CNY: 1.0,
        USD: Number(rates.USD) || 7.25,
        HKD: Number(rates.HKD) || 0.93,
        ...rates
    };

    let totalCNY = 0;
    const byMarket = {};

    for (const asset of assets) {
        const quantity = Number(asset.quantity) || 0;
        const price = Number(asset.price) || 0;
        const currency = asset.currency || 'CNY';
        const rate = currency === 'CNY' ? 1 : (Number(normalizedRates[currency]) || 1);
        const valueCNY = quantity * price * rate;

        totalCNY += valueCNY;
        const rawMarket = asset.market || '其他';
        const market = ['现金', '国债', '现金等价物', '现金及等价物'].includes(rawMarket) ? '现金及等价物' : rawMarket;
        byMarket[market] = (byMarket[market] || 0) + valueCNY;
    }

    return {
        totalCNY: Math.round(totalCNY * 100) / 100,
        byMarket,
        assetCount: assets.length
    };
}

/**
 * @brief 规范化并按日期升序排列快照列表（同日去重取后者）
 * @param {Array<Object>} snapshots 原始快照列表
 * @return {Array<Object>} 升序去重后的快照数组
 */
export function normalizeSnapshots(snapshots = []) {
    const map = new Map();
    for (const snap of snapshots) {
        if (!snap || typeof snap.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) {
            continue;
        }
        const totalCNY = Number(snap.totalCNY);
        if (!Number.isFinite(totalCNY)) {
            continue;
        }
        map.set(snap.date, {
            ...snap,
            date: snap.date,
            totalCNY,
            netFlowCNY: Number(snap.netFlowCNY) || 0
        });
    }

    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * @brief 按时间范围筛选快照序列
 * @param {Array<Object>} snapshots 快照数组
 * @param {'30d'|'90d'|'1y'|'all'} [range='30d'] 时间范围标识
 * @return {Array<Object>} 筛选后的升序快照数组
 */
export function filterSnapshotsByRange(snapshots = [], range = '30d') {
    const sorted = normalizeSnapshots(snapshots);
    if (sorted.length === 0 || range === 'all') {
        return sorted;
    }

    const daysMap = {
        '30d': 30,
        '90d': 90,
        '1y': 365
    };
    const days = daysMap[range];
    if (!days) {
        return sorted;
    }

    const latestDateStr = sorted[sorted.length - 1].date;
    const [y, m, d] = latestDateStr.split('-').map(Number);
    const cutoff = new Date(y, m - 1, d);
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffKey = getLocalDateKey(cutoff);

    return sorted.filter(item => item.date >= cutoffKey);
}

/**
 * @brief 计算指定快照片段的时间加权收益率（TWR）与年化收益率
 * @details 逐段剔除净转入本金，跨度不足 7 天时标记 isShortSpan 且不返回年化百分比以避免极端放大失真
 * @param {Array<Object>} snapshotsSubset 升序规范化后的快照片段
 * @return {{ spanDays: number, twrReturnPct: number, annualizedReturnPct: number|null, isShortSpan: boolean, totalProfit: number }} TWR 与年化统计
 */
function computeTwrAndAnnualized(snapshotsSubset = []) {
    if (snapshotsSubset.length < 2) {
        return {
            spanDays: 0,
            twrReturnPct: 0,
            annualizedReturnPct: null,
            isShortSpan: false,
            totalProfit: 0
        };
    }

    let growth = 1;
    let totalProfit = 0;

    for (let i = 1; i < snapshotsSubset.length; i++) {
        const prev = snapshotsSubset[i - 1];
        const curr = snapshotsSubset[i];
        const netFlow = Number(curr.netFlowCNY) || 0;
        const profit = curr.totalCNY - prev.totalCNY - netFlow;
        const base = prev.totalCNY + Math.max(0, netFlow);
        const subReturn = base > 0 ? profit / base : 0;

        growth *= (1 + subReturn);
        totalProfit += profit;
    }

    const spanDays = daysBetweenDates(
        snapshotsSubset[0].date,
        snapshotsSubset[snapshotsSubset.length - 1].date
    );
    const twrReturnPct = (growth - 1) * 100;
    const isShortSpan = spanDays < 7;

    let annualizedReturnPct = null;
    if (!isShortSpan) {
        if (growth > 0) {
            annualizedReturnPct = (Math.pow(growth, 365 / spanDays) - 1) * 100;
        } else {
            annualizedReturnPct = -100;
        }
    }

    return {
        spanDays,
        twrReturnPct: Math.round(twrReturnPct * 100) / 100,
        annualizedReturnPct: annualizedReturnPct !== null ? Math.round(annualizedReturnPct * 100) / 100 : null,
        isShortSpan,
        totalProfit: Math.round(totalProfit * 100) / 100
    };
}

/**
 * @brief 计算全部历史快照的总体年化收益统计
 * @param {Array<Object>} snapshots 资产快照数组
 * @return {{ startDate: string|null, endDate: string|null, spanDays: number, totalProfit: number, annualizedProfit: number|null, twrReturnPct: number, annualizedReturnPct: number|null, isShortSpan: boolean, snapshotCount: number }} 年化统计结果
 */
export function calculateAnnualizedStats(snapshots = []) {
    const sorted = normalizeSnapshots(snapshots);
    if (sorted.length < 2) {
        return {
            startDate: sorted[0]?.date || null,
            endDate: sorted[0]?.date || null,
            spanDays: 0,
            totalProfit: 0,
            annualizedProfit: null,
            twrReturnPct: 0,
            annualizedReturnPct: null,
            isShortSpan: false,
            snapshotCount: sorted.length
        };
    }

    const twr = computeTwrAndAnnualized(sorted);
    const annualizedProfit = !twr.isShortSpan && twr.spanDays > 0
        ? Math.round((twr.totalProfit * (365 / twr.spanDays)) * 100) / 100
        : null;

    return {
        startDate: sorted[0].date,
        endDate: sorted[sorted.length - 1].date,
        spanDays: twr.spanDays,
        totalProfit: twr.totalProfit,
        annualizedProfit,
        twrReturnPct: twr.twrReturnPct,
        annualizedReturnPct: twr.annualizedReturnPct,
        isShortSpan: twr.isShortSpan,
        snapshotCount: sorted.length
    };
}

/**
 * @brief 构建周期收益条目与汇总统计（含时间加权年化收益率）
 * @param {Array<Object>} rawItems 周期收益原始条目
 * @param {number|null} maxItems 最大保留条数（null 表示全部保留）
 * @param {Array<Object>} sortedSnapshots 升序去重后的全量快照
 * @return {{ items: Array<Object>, summary: Object }} 带累计收益与汇总指标的结果
 */
function buildProfitResult(rawItems, maxItems, sortedSnapshots = []) {
    const items = maxItems ? rawItems.slice(-maxItems) : rawItems.slice();
    let cumulative = 0;

    const enrichedItems = items.map(item => {
        cumulative += item.profit;
        return {
            ...item,
            cumulativeProfit: Math.round(cumulative * 100) / 100
        };
    });

    const totalProfit = enrichedItems.reduce((sum, item) => sum + item.profit, 0);
    const positiveFlows = enrichedItems.reduce((sum, item) => sum + Math.max(0, item.netFlowCNY), 0);
    const firstStart = enrichedItems.length > 0 ? enrichedItems[0].startTotal : 0;
    const totalBase = firstStart + positiveFlows;
    const totalReturnPct = totalBase > 0 ? (totalProfit / totalBase) * 100 : 0;

    const winCount = enrichedItems.filter(item => item.profit > 0).length;
    const totalCount = enrichedItems.length;
    const winRate = totalCount > 0 ? (winCount / totalCount) * 100 : 0;
    const maxProfit = totalCount > 0 ? Math.max(...enrichedItems.map(item => item.profit)) : 0;
    const maxLoss = totalCount > 0 ? Math.min(...enrichedItems.map(item => item.profit)) : 0;

    let twrInfo = { spanDays: 0, twrReturnPct: 0, annualizedReturnPct: null, isShortSpan: false };
    if (enrichedItems.length > 0) {
        const windowStart = enrichedItems[0].startDate;
        const windowEnd = enrichedItems[enrichedItems.length - 1].endDate;
        const windowSnaps = sortedSnapshots.filter(s => s.date >= windowStart && s.date <= windowEnd);
        if (windowSnaps.length >= 2) {
            twrInfo = computeTwrAndAnnualized(windowSnaps);
        }
    }

    const suspectDates = enrichedItems
        .filter(item => item.isSuspectJump)
        .map(item => item.endDate || item.label);

    return {
        items: enrichedItems,
        summary: {
            totalProfit: Math.round(totalProfit * 100) / 100,
            totalReturnPct: Math.round(totalReturnPct * 100) / 100,
            winCount,
            totalCount,
            winRate: Math.round(winRate * 10) / 10,
            maxProfit: Math.round(maxProfit * 100) / 100,
            maxLoss: Math.round(maxLoss * 100) / 100,
            spanDays: twrInfo.spanDays,
            twrReturnPct: twrInfo.twrReturnPct,
            annualizedReturnPct: twrInfo.annualizedReturnPct,
            isShortSpan: twrInfo.isShortSpan,
            suspectDates
        }
    };
}

/**
 * @brief 按周期键聚合收益（用于月度与年度）
 * @param {Array<Object>} sorted 升序去重后的快照序列
 * @param {Function} keyFn 日期到周期键的映射函数
 * @param {number|null} maxItems 最大保留周期数
 * @return {{ items: Array<Object>, summary: Object }} 周期收益序列与汇总
 */
function aggregatePeriodProfit(sorted, keyFn, maxItems) {
    const buckets = [];
    const bucketMap = new Map();

    for (const snap of sorted) {
        const key = keyFn(snap.date);
        if (!bucketMap.has(key)) {
            const group = { key, list: [] };
            bucketMap.set(key, group);
            buckets.push(group);
        }
        bucketMap.get(key).list.push(snap);
    }

    const rawItems = [];
    let prevEndTotal = null;
    let prevEndDate = null;

    for (const { key, list } of buckets) {
        if (prevEndTotal === null) {
            if (list.length >= 2) {
                const startTotal = list[0].totalCNY;
                const endTotal = list[list.length - 1].totalCNY;
                const netFlowCNY = list.slice(1).reduce((sum, s) => sum + (Number(s.netFlowCNY) || 0), 0);
                const profit = endTotal - startTotal - netFlowCNY;
                const base = startTotal + Math.max(0, netFlowCNY);
                const returnPct = base > 0 ? (profit / base) * 100 : 0;

                rawItems.push({
                    label: key,
                    startDate: list[0].date,
                    endDate: list[list.length - 1].date,
                    profit: Math.round(profit * 100) / 100,
                    returnPct: Math.round(returnPct * 100) / 100,
                    netFlowCNY: Math.round(netFlowCNY * 100) / 100,
                    startTotal,
                    endTotal
                });
            }
            prevEndTotal = list[list.length - 1].totalCNY;
            prevEndDate = list[list.length - 1].date;
            continue;
        }

        const startTotal = prevEndTotal;
        const endTotal = list[list.length - 1].totalCNY;
        const netFlowCNY = list.reduce((sum, s) => sum + (Number(s.netFlowCNY) || 0), 0);
        const profit = endTotal - startTotal - netFlowCNY;
        const base = startTotal + Math.max(0, netFlowCNY);
        const returnPct = base > 0 ? (profit / base) * 100 : 0;

        rawItems.push({
            label: key,
            startDate: prevEndDate,
            endDate: list[list.length - 1].date,
            profit: Math.round(profit * 100) / 100,
            returnPct: Math.round(returnPct * 100) / 100,
            netFlowCNY: Math.round(netFlowCNY * 100) / 100,
            startTotal,
            endTotal
        });
        prevEndTotal = endTotal;
        prevEndDate = list[list.length - 1].date;
    }

    return buildProfitResult(rawItems, maxItems, sorted);
}

/**
 * @brief 计算日、月、年收益走势序列
 * @param {Array<Object>} snapshots 资产快照列表
 * @param {'day'|'month'|'year'} [period='day'] 聚合周期
 * @return {{ items: Array<Object>, summary: Object }} 收益走势序列及统计摘要
 */
export function calculateProfitSeries(snapshots = [], period = 'day') {
    const sorted = normalizeSnapshots(snapshots);

    if (sorted.length < 2) {
        return buildProfitResult([], null, sorted);
    }

    if (period === 'month') {
        return aggregatePeriodProfit(sorted, date => date.slice(0, 7), 12);
    }

    if (period === 'year') {
        return aggregatePeriodProfit(sorted, date => date.slice(0, 4), null);
    }

    // 默认按日计算收益走势（最近 30 条）
    const rawItems = [];
    for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        const netFlowCNY = Number(curr.netFlowCNY) || 0;
        const profit = curr.totalCNY - prev.totalCNY - netFlowCNY;
        const base = prev.totalCNY + Math.max(0, netFlowCNY);
        const returnPct = base > 0 ? (profit / base) * 100 : 0;

        const roundedProfit = Math.round(profit * 100) / 100;
        const roundedPct = Math.round(returnPct * 100) / 100;
        const isSuspectJump = Math.abs(netFlowCNY) < 1 && (Math.abs(roundedPct) > 8 || Math.abs(roundedProfit) > 50000);

        rawItems.push({
            label: curr.date,
            startDate: prev.date,
            endDate: curr.date,
            profit: roundedProfit,
            returnPct: roundedPct,
            netFlowCNY: Math.round(netFlowCNY * 100) / 100,
            startTotal: prev.totalCNY,
            endTotal: curr.totalCNY,
            isSuspectJump
        });
    }

    return buildProfitResult(rawItems, 30, sorted);
}

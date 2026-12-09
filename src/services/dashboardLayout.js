/**
 * @file dashboardLayout.js
 * @brief 资产总览页板块自定义排列顺序纯函数模块
 * @details 提供板块顺序规范化、上下移动及拖拽重排逻辑，供客户端持久化与单元测试复用
 */

/** @brief 资产总览页板块默认排列顺序 */
export const DEFAULT_DASHBOARD_SECTION_ORDER = [
    'assetTrend',
    'profitTrend',
    'distribution',
    'topHoldings'
];

/** @brief 各板块展示元信息 */
export const DASHBOARD_SECTION_META = {
    assetTrend: { id: 'assetTrend', title: '总资产走势' },
    profitTrend: { id: 'profitTrend', title: '收益走势' },
    distribution: { id: 'distribution', title: '配置分布（饼图）' },
    topHoldings: { id: 'topHoldings', title: '重点持仓明细' }
};

/**
 * @brief 规范化板块排列顺序（过滤无效项/重复项并补齐缺失板块）
 * @param {Array<string>|null|undefined} order 原始顺序数组
 * @return {Array<string>} 完整的有效板块 ID 数组
 */
export function normalizeSectionOrder(order) {
    const validSet = new Set(DEFAULT_DASHBOARD_SECTION_ORDER);
    const seen = new Set();
    const result = [];

    if (Array.isArray(order)) {
        for (const id of order) {
            if (typeof id === 'string' && validSet.has(id) && !seen.has(id)) {
                seen.add(id);
                result.push(id);
            }
        }
    }

    for (const defaultId of DEFAULT_DASHBOARD_SECTION_ORDER) {
        if (!seen.has(defaultId)) {
            seen.add(defaultId);
            result.push(defaultId);
        }
    }

    return result;
}

/**
 * @brief 将指定板块上移或下移一位
 * @param {Array<string>} order 当前板块顺序
 * @param {string} sectionId 目标板块 ID
 * @param {'up'|'down'} direction 移动方向
 * @return {Array<string>} 调整后的新顺序数组
 */
export function moveSection(order, sectionId, direction) {
    const current = normalizeSectionOrder(order);
    const index = current.indexOf(sectionId);
    if (index === -1) return current;

    const targetIndex = direction === 'up' ? index - 1 : (direction === 'down' ? index + 1 : index);
    if (targetIndex < 0 || targetIndex >= current.length || targetIndex === index) {
        return current;
    }

    const next = [...current];
    const [moved] = next.splice(index, 1);
    next.splice(targetIndex, 0, moved);
    return next;
}

/**
 * @brief 拖拽重排：将源板块移动至目标板块所在位置
 * @param {Array<string>} order 当前板块顺序
 * @param {string} sourceId 被拖拽的板块 ID
 * @param {string} targetId 放置目标板块 ID
 * @return {Array<string>} 调整后的新顺序数组
 */
export function reorderSection(order, sourceId, targetId) {
    const current = normalizeSectionOrder(order);
    if (!sourceId || !targetId || sourceId === targetId) {
        return current;
    }

    const fromIdx = current.indexOf(sourceId);
    const toIdx = current.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) {
        return current;
    }

    const next = [...current];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    return next;
}

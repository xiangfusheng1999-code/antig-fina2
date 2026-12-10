/**
 * @file dongwuNavReconstructor.js
 * @brief 东吴证券历史每日净值（NAV）、基金份额法 TWR 与基准对照重建纯函数模块
 * @details 基于东吴「单户对账单.xlsx」逐笔资金流水（含每日结余、银证转账）与证券交割明细
 *          （含正/逆回购本金、送股除权、新股/可转债中签代码映射），结合未复权历史日收盘价，
 *          在全量账期内逐日还原账户总资产、份额法净值（TWR）、最大回撤、资金在场画像与
 *          沪深300 / 标普500 同期基准曲线。
 */
import { daysBetweenDates } from './snapshotCalculator.js';

const REPO_FACE_VALUE = 100;
const DUST_NAV_THRESHOLD = 50;
const LONG_EMPTY_GAP_DAYS = 90;

/**
 * @brief 将数值四舍五入至指定小数位
 * @param {number|string} value 原始数值
 * @param {number} [decimals=2] 保留小数位数
 * @return {number} 舍入后的数值
 */
function roundTo(value, decimals = 2) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const factor = 10 ** decimals;
    return Math.round(num * factor) / factor;
}

/**
 * @brief 将单元格数值文本解析为浮点数（兼容千分位与空值）
 * @param {string|number|null|undefined} raw 原始单元格值
 * @return {number} 解析后的数值
 */
function parseNum(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    const text = String(raw ?? '').replace(/,/g, '').trim();
    if (!text || text === '--') return 0;
    const num = parseFloat(text);
    return Number.isFinite(num) ? num : 0;
}

/**
 * @brief 将东吴对账单日期字段（含科学计数法如 2.019053E7）标准化为 YYYY-MM-DD
 * @param {string|number} raw 原始日期值
 * @return {string|null} 标准日期字符串，无法识别时返回 null
 */
function normalizeDateStr(raw) {
    const str = String(raw ?? '').trim();
    if (!str) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    const cnMatch = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(str);
    if (cnMatch) {
        return `${cnMatch[1]}-${String(cnMatch[2]).padStart(2, '0')}-${String(cnMatch[3]).padStart(2, '0')}`;
    }
    const num = Number(str);
    if (Number.isFinite(num) && num >= 19900101 && num <= 20991231) {
        const digits = String(Math.round(num));
        if (digits.length === 8) {
            return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
        }
    }
    return null;
}

/**
 * @brief 根据表头行构建「去空格中文字段名 -> 列字母」映射
 * @param {Object<string, string>} headerCols 表头单元格映射
 * @return {Object<string, string>} 列映射对象
 */
function buildColMap(headerCols = {}) {
    const map = {};
    for (const [col, label] of Object.entries(headerCols)) {
        const clean = String(label || '').replace(/\s+/g, '').trim();
        if (clean && !(clean in map)) {
            map[clean] = col;
        }
    }
    return map;
}

/**
 * @brief 按候选列名从数据行读取文本值
 * @param {Object<string, string>} rowCols 数据行映射
 * @param {Object<string, string>} colMap 列名映射
 * @param {Array<string>} names 候选列名列表
 * @return {string} 字段文本值
 */
function pickCol(rowCols, colMap, names) {
    for (const name of names) {
        const clean = name.replace(/\s+/g, '').trim();
        const col = colMap[clean];
        if (col && rowCols[col] !== undefined) {
            return String(rowCols[col]).trim();
        }
    }
    return '';
}

/**
 * @brief 按别名表解析证券代码（兼容新债申购码与上市交易码切换）
 * @param {Map<string, string>} aliasMap 申购码到上市码的映射表
 * @param {string} rawCode 原始证券代码
 * @return {string} 解析后的标准证券代码
 */
function resolveAliasCode(aliasMap, rawCode) {
    let cur = String(rawCode || '').trim();
    for (let hop = 0; hop < 5; hop++) {
        const next = aliasMap.get(cur);
        if (!next || next === cur) break;
        cur = next;
    }
    return cur;
}

/**
 * @brief 将证券代码与交易所映射为腾讯日线行情接口标准代码
 * @param {string} symbol 6位证券代码
 * @param {string} [exchange=''] 交易所名称（如 沪A / 深A）
 * @return {string} 腾讯行情代码（如 sh600660 / sz002415）
 */
export function toTencentQuoteSymbol(symbol, exchange = '') {
    const sym = String(symbol || '').trim();
    const ex = String(exchange || '').trim();
    if (ex.includes('沪') || /^[56]/.test(sym) || /^11/.test(sym)) {
        return `sh${sym}`;
    }
    return `sz${sym}`;
}

/**
 * @brief 从东吴 XLSX 原始行提取逐日现金结余、银证出入金、股份增减与逆回购本金事件
 * @details 通过官方「股份余额」列严格校验送股生效时点，避免送股前一日预登记行重复计股；
 *          对国债逆回购按面值 100 元精确还原未到期本金，避免购回金额含息导致账面偏差。
 * @param {Array<{rowNum: number, cols: Object<string, string>}>} rows XLSX 首表非空行集合
 * @param {Object<string, string>} [ipoAliasMap={}] 申购码至上市代码映射字典
 * @return {Object} 包含逐日现金、出入金、持股事件、逆回购本金与元数据的对象
 */
export function extractDongwuDailyLedger(rows = [], ipoAliasMap = {}) {
    let cashHeaderIdx = -1;
    let deliveryHeaderIdx = -1;

    for (let i = 0; i < rows.length; i++) {
        const firstCell = rows[i]?.cols?.A || '';
        if (firstCell === '资金明细' && i + 1 < rows.length) {
            cashHeaderIdx = i + 1;
        } else if (firstCell === '证券交割明细' && i + 1 < rows.length) {
            deliveryHeaderIdx = i + 1;
        }
    }

    if (cashHeaderIdx < 0 || deliveryHeaderIdx < 0) {
        throw new Error('东吴对账单缺少资金明细或证券交割明细区段，无法重建历史净值');
    }

    const aliasMap = new Map(Object.entries(ipoAliasMap || {}));
    const cashColMap = buildColMap(rows[cashHeaderIdx].cols);
    const cashEndByDate = new Map();
    const inflowByDate = new Map();
    const outflowByDate = new Map();

    for (let i = cashHeaderIdx + 1; i < rows.length; i++) {
        const cols = rows[i].cols;
        const rawDate = pickCol(cols, cashColMap, ['发生日期']);
        if (rawDate === '合计') break;
        if (cols.A === '证券交割汇总' || cols.A === '证券交割明细') break;

        const date = normalizeDateStr(rawDate);
        if (!date) continue;

        const biz = pickCol(cols, cashColMap, ['业务名称']);
        const amount = roundTo(parseNum(pickCol(cols, cashColMap, ['发生金额'])), 2);
        const balance = roundTo(parseNum(pickCol(cols, cashColMap, ['资金余额'])), 2);

        cashEndByDate.set(date, balance);
        if (biz === '银行转证券') {
            inflowByDate.set(date, roundTo((inflowByDate.get(date) || 0) + amount, 2));
        } else if (biz === '证券转银行') {
            outflowByDate.set(date, roundTo((outflowByDate.get(date) || 0) + amount, 2));
        }
    }

    const delivColMap = buildColMap(rows[deliveryHeaderIdx].cols);
    const qtyTracker = new Map();
    const eventsByDate = new Map();
    const repoDeltaByDate = new Map();
    const symbolMeta = new Map();

    for (let i = deliveryHeaderIdx + 1; i < rows.length; i++) {
        const cols = rows[i].cols;
        const rawDate = pickCol(cols, delivColMap, ['成交日期']);
        if (rawDate === '合计') break;
        const date = normalizeDateStr(rawDate);
        if (!date) continue;

        const exchange = pickCol(cols, delivColMap, ['交易所']);
        const cat = pickCol(cols, delivColMap, ['交易类别']);
        const rawSym = pickCol(cols, delivColMap, ['证券代码']);
        const name = pickCol(cols, delivColMap, ['证券名称']);
        const qty = Math.abs(parseNum(pickCol(cols, delivColMap, ['成交数量'])));
        const price = parseNum(pickCol(cols, delivColMap, ['成交价格']));
        const grossAmt = Math.abs(parseNum(pickCol(cols, delivColMap, ['成交金额'])));
        const recv = parseNum(pickCol(cols, delivColMap, ['应收金额']));
        const balanceShares = parseNum(pickCol(cols, delivColMap, ['股份余额']));

        if (cat === '回购融券') {
            const principal = qty > 0
                ? Math.round(qty * REPO_FACE_VALUE)
                : Math.round(grossAmt / 1000) * 1000;
            repoDeltaByDate.set(date, roundTo((repoDeltaByDate.get(date) || 0) + principal, 2));
            continue;
        }
        if (cat === '逆回购购回') {
            const principal = qty > 0
                ? Math.round(qty * REPO_FACE_VALUE)
                : Math.round(grossAmt / 1000) * 1000;
            repoDeltaByDate.set(date, roundTo((repoDeltaByDate.get(date) || 0) - principal, 2));
            continue;
        }

        if (['配号', '指定', '红利', '股息税', '中签通知', '托管转入', '托管转出', '调帐转出'].includes(cat)) {
            continue;
        }

        const sym = resolveAliasCode(aliasMap, rawSym);
        if (!sym) continue;

        const prevQty = qtyTracker.get(sym) || 0;
        let delta = 0;
        if (cat === '买入') {
            delta = qty;
        } else if (cat === '卖出') {
            delta = -qty;
        } else if (cat === '缴中签款' && recv < 0) {
            delta = qty;
        } else if (cat === '送股' && Math.abs((prevQty + qty) - balanceShares) < 0.01) {
            delta = qty;
        }

        if (Math.abs(delta) > 1e-6) {
            const nextQty = roundTo(prevQty + delta, 4);
            qtyTracker.set(sym, nextQty);
            if (!eventsByDate.has(date)) eventsByDate.set(date, []);
            eventsByDate.get(date).push({ sym, delta, price });

            if (!symbolMeta.has(sym)) {
                symbolMeta.set(sym, {
                    sym,
                    ex: exchange,
                    quoteSym: toTencentQuoteSymbol(sym, exchange),
                    name: name || sym,
                    firstDate: date,
                    lastDate: date
                });
            }
            const meta = symbolMeta.get(sym);
            if (date < meta.firstDate) meta.firstDate = date;
            if (date > meta.lastDate) meta.lastDate = date;
            if (name && !/^\d+$/.test(name) && !name.startsWith('DR') && !name.startsWith('XR')) {
                meta.name = name;
            }
        }
    }

    const finalReconstructedQty = new Map();
    for (const [sym, q] of qtyTracker.entries()) {
        if (Math.abs(q) > 1e-4) {
            finalReconstructedQty.set(sym, roundTo(q, 4));
        }
    }

    return {
        cashEndByDate,
        inflowByDate,
        outflowByDate,
        eventsByDate,
        repoDeltaByDate,
        symbolMeta,
        finalReconstructedQty
    };
}

/**
 * @brief 计算净值序列的最大回撤幅度及对应峰谷日期
 * @param {Array<{date: string, unitNav: number}>} points 含日期与单位净值的升序序列
 * @return {{ maxDrawdownPct: number, peakDate: string, troughDate: string }} 最大回撤统计
 */
function computeMaxDrawdownStats(points = []) {
    if (!Array.isArray(points) || points.length === 0) {
        return { maxDrawdownPct: 0, peakDate: '', troughDate: '' };
    }
    let peak = Number(points[0].unitNav) || 1;
    let curPeakDate = points[0].date;
    let maxDd = 0;
    let peakDate = points[0].date;
    let troughDate = points[0].date;

    for (const pt of points) {
        const val = Number(pt.unitNav) || 0;
        if (val > peak) {
            peak = val;
            curPeakDate = pt.date;
        }
        if (peak > 0) {
            const dd = ((val / peak) - 1) * 100;
            if (dd < maxDd) {
                maxDd = dd;
                peakDate = curPeakDate;
                troughDate = pt.date;
            }
        }
    }

    return {
        maxDrawdownPct: roundTo(maxDd, 2),
        peakDate,
        troughDate
    };
}

/**
 * @brief 计算跨日序列在给定起止净值下的年化收益率（按 365 天复利折算）
 * @param {number} ratio 期末净值 / 期初净值
 * @param {number} spanDays 统计自然日跨度（含首尾）
 * @return {number|null} 年化收益率百分比
 */
function annualizeRatio(ratio, spanDays) {
    if (!Number.isFinite(ratio) || ratio <= 0 || !Number.isFinite(spanDays) || spanDays < 7) {
        return null;
    }
    return roundTo((Math.pow(ratio, 365 / spanDays) - 1) * 100, 2);
}

/**
 * @brief 在给定日期下从价格映射查找当日或最近前值收盘价
 * @param {Map<string, number>} priceMap 日期到收盘价映射
 * @param {string} targetDate 目标日期 YYYY-MM-DD
 * @return {number|null} 收盘价，缺失时返回 null
 */
function findClosestPriceOnOrBefore(priceMap, targetDate) {
    if (!priceMap || priceMap.size === 0) return null;
    if (priceMap.has(targetDate)) return priceMap.get(targetDate);
    let bestDate = '';
    let bestPrice = null;
    for (const [d, p] of priceMap.entries()) {
        if (d <= targetDate && d > bestDate && p > 0) {
            bestDate = d;
            bestPrice = p;
        }
    }
    return bestPrice;
}

/**
 * @brief 计算资金时间占用画像（日均本金、峰值净投入、平均在场年限、在场/空仓天数）
 * @param {Map<string, number>} inflowByDate 每日入金映射
 * @param {Map<string, number>} outflowByDate 每日出金映射
 * @param {Array<{d: string, n: number}>} series 每日净值序列
 * @param {string} endDate 统计截止日
 * @return {Object} 资金画像对象
 */
function buildCapitalProfile(inflowByDate, outflowByDate, series, endDate) {
    const flowDates = Array.from(new Set([
        ...inflowByDate.keys(),
        ...outflowByDate.keys()
    ])).sort();

    if (flowDates.length === 0) {
        return {
            dollarYears: 0,
            avgNetCapital: 0,
            peakNetCapital: 0,
            peakNetCapitalDate: '',
            preExitPeakNetCapital: 0,
            preExitPeakDate: '',
            avgHoldingYears: 0,
            activeDays: 0,
            emptyDays: 0
        };
    }

    let running = 0;
    let peakNetCapital = -Infinity;
    let peakNetCapitalDate = flowDates[0];
    let preExitPeakNetCapital = -Infinity;
    let preExitPeakDate = flowDates[0];
    let dollarDays = 0;
    let prevDate = flowDates[0];

    for (const d of flowDates) {
        const dt = daysBetweenDates(prevDate, d);
        dollarDays += Math.max(0, running) * dt;
        const delta = (inflowByDate.get(d) || 0) + (outflowByDate.get(d) || 0);
        running = roundTo(running + delta, 2);
        if (running > peakNetCapital) {
            peakNetCapital = running;
            peakNetCapitalDate = d;
        }
        if (d < '2026-01-01' && running > preExitPeakNetCapital) {
            preExitPeakNetCapital = running;
            preExitPeakDate = d;
        }
        prevDate = d;
    }

    dollarDays += Math.max(0, running) * daysBetweenDates(prevDate, endDate);
    const totalDays = Math.max(1, daysBetweenDates(flowDates[0], endDate));
    const dollarYears = dollarDays / 365;

    let activeDays = 0;
    let emptyDays = 0;
    for (let i = 1; i < series.length; i++) {
        const dt = Math.max(1, daysBetweenDates(series[i - 1].d, series[i].d));
        if (series[i].n > DUST_NAV_THRESHOLD) {
            activeDays += dt;
        } else {
            emptyDays += dt;
        }
    }

    return {
        dollarYears: roundTo(dollarYears, 2),
        avgNetCapital: roundTo(dollarDays / totalDays, 2),
        peakNetCapital: roundTo(peakNetCapital, 2),
        peakNetCapitalDate,
        preExitPeakNetCapital: roundTo(preExitPeakNetCapital > -Infinity ? preExitPeakNetCapital : peakNetCapital, 2),
        preExitPeakDate: preExitPeakNetCapital > -Infinity ? preExitPeakDate : peakNetCapitalDate,
        avgHoldingYears: Math.abs(running) > 1 ? roundTo(dollarYears / running, 2) : 0,
        activeDays,
        emptyDays
    };
}

/**
 * @brief 逐日重建东吴证券历史总净值、基金份额法 TWR 与基准对照序列
 * @param {Object} params 重建参数对象
 * @param {Object} params.dailyLedger extractDongwuDailyLedger 的输出
 * @param {Map<string, Map<string, number>>} params.priceMaps 各标的代码到未复权日收盘价映射
 * @param {{ csi300: Map<string, number>, spx: Map<string, number> }} params.benchmarkMaps 沪深300与标普500日线映射
 * @param {Array<{symbol: string, quantity: number}>} [params.officialOpenPositions=[]] 官方期末持仓列表
 * @param {number} [params.officialEndingNav=0] 官方期末总净值
 * @param {string} [params.startDate=''] 账期起始日
 * @param {string} [params.endDate=''] 账期截至日
 * @return {Object} 含四道护栏结果、summary 摘要与紧凑日线序列 series 的完整重建结果
 */
export function reconstructDongwuNavSeries({
    dailyLedger,
    priceMaps = new Map(),
    benchmarkMaps = { csi300: new Map(), spx: new Map() },
    officialOpenPositions = [],
    officialEndingNav = 0,
    startDate = '',
    endDate = ''
}) {
    const {
        cashEndByDate,
        inflowByDate,
        outflowByDate,
        eventsByDate,
        repoDeltaByDate,
        finalReconstructedQty
    } = dailyLedger;

    // 护栏 1：逐日股份累加是否与官方期末持仓完全一致
    const officialPosMap = new Map(
        (officialOpenPositions || []).map(p => [String(p.symbol || '').trim(), roundTo(p.quantity, 4)])
    );
    const allSyms = new Set([...finalReconstructedQty.keys(), ...officialPosMap.keys()]);
    const shareMismatches = [];
    for (const sym of allSyms) {
        const recQty = finalReconstructedQty.get(sym) || 0;
        const offQty = officialPosMap.get(sym) || 0;
        if (Math.abs(recQty - offQty) > 1e-3) {
            shareMismatches.push({ symbol: sym, reconstructed: recQty, official: offQty });
        }
    }

    // 确定有效起始日（首笔银证入金/交易日）与交易日历
    const flowDates = Array.from(new Set([...inflowByDate.keys(), ...outflowByDate.keys()])).sort();
    const firstActiveStart = flowDates[0] || startDate;
    const effectiveEnd = endDate || Array.from(cashEndByDate.keys()).sort().pop();

    const dateSet = new Set();
    if (benchmarkMaps?.csi300) {
        for (const d of benchmarkMaps.csi300.keys()) dateSet.add(d);
    }
    for (const d of cashEndByDate.keys()) dateSet.add(d);
    for (const d of eventsByDate.keys()) dateSet.add(d);
    for (const d of repoDeltaByDate.keys()) dateSet.add(d);

    const allDates = Array.from(dateSet)
        .filter(d => (!firstActiveStart || d >= firstActiveStart) && (!effectiveEnd || d <= effectiveEnd))
        .sort();

    if (allDates.length === 0) {
        throw new Error('有效交易日历为空，无法重建净值序列');
    }

    const holdings = new Map();
    const lastKnownPx = new Map();
    let cash = 0;
    let repoOut = 0;
    let unitNav = 1.0;
    let shares = 0;
    let peakUnitNav = 1.0;

    const csiStartBase = findClosestPriceOnOrBefore(benchmarkMaps?.csi300, allDates[0]) || 1;
    const spxStartBase = findClosestPriceOnOrBefore(benchmarkMaps?.spx, allDates[0]) || 1;
    let lastCsi = csiStartBase;
    let lastSpx = spxStartBase;

    const rawPoints = [];
    const series = [];

    for (const d of allDates) {
        if (cashEndByDate.has(d)) {
            cash = cashEndByDate.get(d);
        }
        if (repoDeltaByDate.has(d)) {
            repoOut = roundTo(repoOut + repoDeltaByDate.get(d), 2);
            if (Math.abs(repoOut) < 0.01) repoOut = 0;
        }
        if (eventsByDate.has(d)) {
            for (const ev of eventsByDate.get(d)) {
                const nextQty = roundTo((holdings.get(ev.sym) || 0) + ev.delta, 4);
                if (Math.abs(nextQty) < 1e-4) {
                    holdings.delete(ev.sym);
                } else {
                    holdings.set(ev.sym, nextQty);
                }
                if (ev.price > 0) {
                    lastKnownPx.set(ev.sym, ev.price);
                }
            }
        }

        let stockMv = 0;
        for (const [sym, q] of holdings.entries()) {
            const pm = priceMaps.get(sym);
            let px = pm?.get(d);
            if (px && px > 0) {
                lastKnownPx.set(sym, px);
            } else {
                px = lastKnownPx.get(sym) || 0;
            }
            stockMv += q * px;
        }

        const totalNav = roundTo(cash + repoOut + stockMv, 2);
        const inflow = inflowByDate.get(d) || 0;
        const outflow = outflowByDate.get(d) || 0;
        const netFlow = roundTo(inflow + outflow, 2);
        const prevUnitNav = unitNav;

        // 基金份额法：盘前申购按前一日净值折算份额
        if (inflow > 0) {
            shares += inflow / prevUnitNav;
        }

        // 收盘按赎回前总净值更新当日单位净值
        const navBeforeOutflow = totalNav - outflow;
        if (shares > 1e-6 && navBeforeOutflow > DUST_NAV_THRESHOLD) {
            unitNav = navBeforeOutflow / shares;
        } else if (shares > 1e-6 && totalNav <= DUST_NAV_THRESHOLD && outflow < 0 && navBeforeOutflow > 0) {
            unitNav = navBeforeOutflow / shares;
        }

        // 盘后赎回按当日净值扣减份额
        if (outflow < 0 && unitNav > 0) {
            shares += outflow / unitNav;
        }

        // 极低余额空仓护栏：无持仓且净值 <= 50 元时冻结单位净值，避免季度结息产生虚假超高收益率
        if (holdings.size === 0 && totalNav <= DUST_NAV_THRESHOLD) {
            shares = totalNav > 0 && unitNav > 0 ? totalNav / unitNav : 0;
        }

        if (unitNav > peakUnitNav) {
            peakUnitNav = unitNav;
        }
        const drawdownPct = peakUnitNav > 0 ? roundTo(((unitNav / peakUnitNav) - 1) * 100, 2) : 0;

        const csiClose = benchmarkMaps?.csi300?.get(d);
        if (csiClose && csiClose > 0) lastCsi = csiClose;
        const spxClose = benchmarkMaps?.spx?.get(d);
        if (spxClose && spxClose > 0) lastSpx = spxClose;

        const csiNav = roundTo(lastCsi / csiStartBase, 4);
        const spxNav = roundTo(lastSpx / spxStartBase, 4);

        rawPoints.push({ date: d, unitNav, totalNav, csiNav, spxNav, drawdownPct, netFlow });
        series.push({
            d,
            u: roundTo(unitNav, 4),
            n: totalNav,
            c: csiNav,
            s: spxNav,
            dd: drawdownPct,
            f: netFlow
        });
    }

    const firstPt = rawPoints[0];
    const lastPt = rawPoints[rawPoints.length - 1];
    const spanDays = Math.max(1, daysBetweenDates(firstPt.date, lastPt.date) + 1);
    const navDiff = roundTo(lastPt.totalNav - Number(officialEndingNav || 0), 2);
    const ddStats = computeMaxDrawdownStats(rawPoints);

    const cumulativeTwrPct = roundTo((lastPt.unitNav - 1) * 100, 2);
    const annualizedTwrPct = annualizeRatio(lastPt.unitNav, spanDays);
    const csi300CumulativePct = roundTo((lastPt.csiNav - 1) * 100, 2);
    const csi300AnnualizedPct = annualizeRatio(lastPt.csiNav, spanDays);
    const spxCumulativePct = roundTo((lastPt.spxNav - 1) * 100, 2);
    const spxAnnualizedPct = annualizeRatio(lastPt.spxNav, spanDays);

    // 按自然年拆分收益与基准对照
    const years = Array.from(new Set(rawPoints.map(p => p.date.slice(0, 4)))).sort();
    const annualReturns = [];
    let prevEndUnit = 1.0;
    let prevEndCsi = 1.0;
    let prevEndSpx = 1.0;
    let prevEndTotalNav = 0;

    for (const year of years) {
        const yrPts = rawPoints.filter(p => p.date.startsWith(year));
        const yrFirst = yrPts[0];
        const yrLast = yrPts[yrPts.length - 1];
        const netDeposits = roundTo(yrPts.reduce((sum, p) => sum + p.netFlow, 0), 2);
        const yrProfit = roundTo(yrLast.totalNav - prevEndTotalNav - netDeposits, 2);
        const twrPct = roundTo(((yrLast.unitNav / prevEndUnit) - 1) * 100, 2);
        const csi300Pct = roundTo(((yrLast.csiNav / prevEndCsi) - 1) * 100, 2);
        const spxPct = roundTo(((yrLast.spxNav / prevEndSpx) - 1) * 100, 2);
        const yrDd = computeMaxDrawdownStats(yrPts);

        annualReturns.push({
            year,
            startDate: yrFirst.date,
            endDate: yrLast.date,
            beginningNav: roundTo(prevEndTotalNav, 2),
            netDeposits,
            endingNav: roundTo(yrLast.totalNav, 2),
            profit: yrProfit,
            twrPct,
            csi300Pct,
            spxPct,
            maxDrawdownPct: yrDd.maxDrawdownPct,
            endUnitNav: roundTo(yrLast.unitNav, 4)
        });

        prevEndUnit = yrLast.unitNav;
        prevEndCsi = yrLast.csiNav;
        prevEndSpx = yrLast.spxNav;
        prevEndTotalNav = yrLast.totalNav;
    }

    const capitalProfile = buildCapitalProfile(inflowByDate, outflowByDate, series, lastPt.date);
    const hasLongEmptyPeriod = detectLongEmptyExit(series) !== null;

    return {
        guardrails: {
            shareMismatches,
            finalRepoOut: repoOut,
            reconstructedEndingNav: lastPt.totalNav,
            officialEndingNav: roundTo(officialEndingNav, 2),
            navDiff,
            passed: shareMismatches.length === 0 && Math.abs(repoOut) <= 0.05 && Math.abs(navDiff) <= 0.10
        },
        summary: {
            method: 'tencent_unadjusted_daily_twr',
            startDate: firstPt.date,
            endDate: lastPt.date,
            spanDays,
            pointCount: series.length,
            finalUnitNav: roundTo(lastPt.unitNav, 4),
            cumulativeTwrPct,
            annualizedTwrPct,
            maxDrawdownPct: ddStats.maxDrawdownPct,
            maxDrawdownPeakDate: ddStats.peakDate,
            maxDrawdownTroughDate: ddStats.troughDate,
            csi300CumulativePct,
            csi300AnnualizedPct,
            spxCumulativePct,
            spxAnnualizedPct,
            navDiff,
            hasLongEmptyPeriod,
            capitalProfile,
            annualReturns
        },
        series
    };
}

/**
 * @brief 检测序列中是否存在 >= 90 天的长期空仓区间，返回空仓前最后一个有效持仓/资金日
 * @param {Array<{d: string, n: number}>} series 紧凑净值序列
 * @return {string|null} 长期空仓前最后一个有资产日期，不存在返回 null
 */
export function detectLongEmptyExit(series = []) {
    if (!Array.isArray(series) || series.length < 2) return null;
    let emptyStartIdx = -1;
    let bestExitDate = null;
    let bestGapDays = 0;

    for (let i = 0; i < series.length; i++) {
        const isEmpty = Number(series[i].n) <= DUST_NAV_THRESHOLD;
        if (isEmpty && emptyStartIdx < 0) {
            emptyStartIdx = i;
        } else if (!isEmpty && emptyStartIdx >= 0) {
            const gapDays = daysBetweenDates(series[emptyStartIdx].d, series[i].d);
            if (gapDays >= LONG_EMPTY_GAP_DAYS && gapDays > bestGapDays && emptyStartIdx > 0) {
                bestGapDays = gapDays;
                bestExitDate = series[emptyStartIdx - 1].d;
            }
            emptyStartIdx = -1;
        }
    }

    return bestExitDate;
}

/**
 * @brief 将 YYYY-MM-DD 日期字符串向前回退指定年数
 * @param {string} dateStr 基准日期 YYYY-MM-DD
 * @param {number} years 回退年数
 * @return {string} 回退后的日期字符串
 */
function subtractYears(dateStr, years) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return `${String(y - years).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * @brief 按时间窗口切片净值序列，并将切片起点的账户净值与两大基准统一归一化为 1.0000（0%）
 * @param {Array<{d: string, u: number, n: number, c: number, s: number, dd: number, f: number}>} series 全量紧凑序列
 * @param {'all'|'3y'|'1y'|'pre_exit'} [rangeKey='all'] 区间标识
 * @return {Object|null} 切片后的归一化点集与统计指标，数据不足返回 null
 */
export function sliceNavSeriesForRange(series = [], rangeKey = 'all') {
    if (!Array.isArray(series) || series.length === 0) return null;
    const latestDate = series[series.length - 1].d;

    let filtered = series;
    if (rangeKey === '3y') {
        const cutoff = subtractYears(latestDate, 3);
        filtered = series.filter(pt => pt.d >= cutoff);
    } else if (rangeKey === '1y') {
        const cutoff = subtractYears(latestDate, 1);
        filtered = series.filter(pt => pt.d >= cutoff);
    } else if (rangeKey === 'pre_exit') {
        const exitDate = detectLongEmptyExit(series);
        if (exitDate) {
            filtered = series.filter(pt => pt.d <= exitDate);
        }
    }

    if (filtered.length < 2) {
        filtered = series;
    }

    const baseU = rangeKey === 'all' ? 1 : (Number(filtered[0].u) || 1);
    const baseC = rangeKey === 'all' ? 1 : (Number(filtered[0].c) || 1);
    const baseS = rangeKey === 'all' ? 1 : (Number(filtered[0].s) || 1);

    let peakU = 1.0;
    const points = filtered.map(pt => {
        const relU = (Number(pt.u) || baseU) / baseU;
        const relC = (Number(pt.c) || baseC) / baseC;
        const relS = (Number(pt.s) || baseS) / baseS;
        if (relU > peakU) peakU = relU;
        const relDd = peakU > 0 ? roundTo(((relU / peakU) - 1) * 100, 2) : 0;
        return {
            date: pt.d,
            unitNav: roundTo(relU, 4),
            accountPct: roundTo((relU - 1) * 100, 2),
            csi300Pct: roundTo((relC - 1) * 100, 2),
            spxPct: roundTo((relS - 1) * 100, 2),
            csi300Nav: roundTo(relC, 4),
            spxNav: roundTo(relS, 4),
            totalNav: roundTo(pt.n, 2),
            drawdownPct: relDd,
            netFlow: roundTo(pt.f || 0, 2)
        };
    });

    const first = points[0];
    const last = points[points.length - 1];
    const spanDays = Math.max(1, daysBetweenDates(first.date, last.date) + 1);
    const ddStats = computeMaxDrawdownStats(points);

    return {
        rangeKey,
        points,
        startDate: first.date,
        endDate: last.date,
        spanDays,
        twrPct: last.accountPct,
        annualizedTwrPct: annualizeRatio(last.unitNav, spanDays),
        csi300Pct: last.csi300Pct,
        csi300AnnPct: annualizeRatio(last.csi300Nav, spanDays),
        spxPct: last.spxPct,
        spxAnnPct: annualizeRatio(last.spxNav, spanDays),
        maxDrawdownPct: ddStats.maxDrawdownPct,
        maxDrawdownPeakDate: ddStats.peakDate,
        maxDrawdownTroughDate: ddStats.troughDate
    };
}

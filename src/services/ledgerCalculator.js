/**
 * @file ledgerCalculator.js
 * @brief 券商官方账本汇总与连续性核对纯函数模块
 * @details 支持对 Firestore broker_statements/broker_ledger 或解析后的报表对象执行净投入、真实收益、连乘 TWR 与明细分类汇总
 */
import { daysBetweenDates } from './snapshotCalculator.js';
import {
    formatAccountName,
    extractAccountSuffix,
    parseAccountLabel,
    normalizeAccountName,
    normalizeMarketCategory,
    isCashEquivalentMarket,
    isBondCashEtfSymbol
} from './accountSyncService.js';

const CONTINUITY_TOLERANCE = 0.05;

/**
 * @brief 结合对账单账户名与券商账户 ID（如 U17193883、029000688771）生成统一带尾号标准账户名
 * @param {string|null|undefined} account 原始账户名称或券商代码
 * @param {string|null|undefined} accountId 券商内部账户 ID / 客户号
 * @return {string} 标准化后的账户名称（如 IBKR(3883)、东吴证券(8771)）
 */
function resolveCanonicalLedgerAccount(account, accountId) {
    let baseName = String(account || '').trim();
    if (baseName.toUpperCase() === 'DONGWU') {
        baseName = '东吴证券';
    }
    const parsed = parseAccountLabel(baseName || 'IBKR');
    if (parsed.suffix) {
        return formatAccountName(parsed.broker, parsed.suffix);
    }
    const cleanId = String(accountId || '').trim();
    const idSuffix = cleanId && cleanId.toUpperCase() !== 'UNKNOWN'
        ? extractAccountSuffix(cleanId)
        : '';
    return formatAccountName(parsed.broker, idSuffix);
}

/**
 * @brief 将数值四舍五入至指定小数位
 * @param {number} val 原始数值
 * @param {number} [decimals=2] 小数位数
 * @return {number} 舍入后的数值
 */
function roundTo(val, decimals = 2) {
    const factor = 10 ** decimals;
    return Math.round((Number(val) || 0) * factor) / factor;
}

/**
 * @brief 统一规范化单份报表记录（兼容 Firestore 存储格式与解析器原始输出）
 * @param {Object} raw 原始报表对象
 * @return {Object|null} 标准化报表对象
 */
function normalizeStatementRecord(raw) {
    if (!raw) return null;
    const startDate = raw.startDate || raw.period?.startDate || null;
    const endDate = raw.endDate || raw.period?.endDate || null;
    if (!startDate || !endDate) return null;

    const summary = raw.summary || raw;
    const navChange = summary.navChange || {};
    const accountId = raw.accountId || 'UNKNOWN';
    const canonicalAccount = resolveCanonicalLedgerAccount(raw.account || raw.broker, accountId);

    return {
        id: raw.id || `${accountId || 'IBKR'}_${startDate}_${endDate}`,
        broker: raw.broker || 'IBKR',
        account: canonicalAccount,
        accountId,
        baseCurrency: raw.baseCurrency || 'USD',
        startDate,
        endDate,
        beginningNav: Number(summary.beginningNav) || 0,
        endingNav: Number(summary.endingNav) || 0,
        twrPct: summary.twrPct !== null && summary.twrPct !== undefined ? Number(summary.twrPct) : null,
        beginningCash: Number(summary.beginningCash) || 0,
        endingCash: Number(summary.endingCash) || 0,
        endingCashByCurrency: summary.endingCashByCurrency || {},
        stockPerformance: Array.isArray(summary.stockPerformance) ? summary.stockPerformance : [],
        tradeRecords: Array.isArray(raw.tradeRecords)
            ? raw.tradeRecords
            : (Array.isArray(summary.tradeRecords) ? summary.tradeRecords : []),
        fxMtmTotal: Number(summary.fxMtmTotal) || 0,
        reconstructedTwr: raw.reconstructedTwr || summary.reconstructedTwr || null,
        navChange: {
            markToMarket: Number(navChange.markToMarket) || 0,
            depositsWithdrawals: Number(navChange.depositsWithdrawals) || 0,
            dividends: Number(navChange.dividends) || 0,
            withholdingTax: Number(navChange.withholdingTax) || 0,
            accruedDividendsChange: Number(navChange.accruedDividendsChange) || 0,
            interest: Number(navChange.interest) || 0,
            accruedInterestChange: Number(navChange.accruedInterestChange) || 0,
            otherFees: Number(navChange.otherFees) || 0,
            commissions: Number(navChange.commissions) || 0,
            fxTranslation: Number(navChange.fxTranslation) || 0
        }
    };
}

/**
 * @brief 汇总券商官方对账单与明细流水（生成净投入、真实收益、连乘 TWR 及分项视图）
 * @param {Array<Object>} [statements=[]] broker_statements 报表列表
 * @param {Array<Object>} [entries=[]] broker_ledger 流水列表
 * @return {Object} 按账户归集且含全局摘要的对账数据
 */
export function summarizeBrokerLedger(statements = [], entries = []) {
    const normalizedStatements = statements
        .map(normalizeStatementRecord)
        .filter(Boolean)
        .sort((a, b) => {
            const cmp = a.startDate.localeCompare(b.startDate);
            return cmp !== 0 ? cmp : a.endDate.localeCompare(b.endDate);
        });

    if (normalizedStatements.length === 0) {
        return {
            hasData: false,
            accounts: [],
            primaryAccount: null
        };
    }

    const byAccountMap = new Map();
    for (const stmt of normalizedStatements) {
        const key = stmt.account || 'IBKR';
        if (!byAccountMap.has(key)) byAccountMap.set(key, []);
        byAccountMap.get(key).push(stmt);
    }

    const accounts = [];

    for (const [account, rawStmts] of byAccountMap.entries()) {
        // 若存在覆盖更广日期的全量导出对账单（如东吴单户对账单），自动剔除被完全包含的旧子区间报表
        const stmts = rawStmts.filter(s =>
            !rawStmts.some(other =>
                other.id !== s.id &&
                other.startDate <= s.startDate &&
                other.endDate >= s.endDate &&
                (other.startDate < s.startDate || other.endDate > s.endDate || other.endDate.localeCompare(s.endDate) === 0)
                && (other.startDate < s.startDate || other.endDate > s.endDate)
            )
        );
        const continuityIssues = [];
        for (let i = 1; i < stmts.length; i++) {
            const prev = stmts[i - 1];
            const curr = stmts[i];
            if (curr.startDate <= prev.endDate) {
                continuityIssues.push(`报表区间存在重叠 (${curr.startDate} ~ ${prev.endDate})`);
            } else {
                const gap = daysBetweenDates(prev.endDate, curr.startDate);
                if (gap !== 1) {
                    continuityIssues.push(`报表存在 ${gap - 1} 天断档 (${prev.endDate} -> ${curr.startDate})`);
                } else {
                    const navDiff = Math.abs(curr.beginningNav - prev.endingNav);
                    const cashDiff = Math.abs(curr.beginningCash - prev.endingCash);
                    if (navDiff > CONTINUITY_TOLERANCE || cashDiff > CONTINUITY_TOLERANCE) {
                        continuityIssues.push(`跨期金额未衔接 (${prev.endDate} -> ${curr.startDate})`);
                    }
                }
            }
        }

        const first = stmts[0];
        const latest = stmts[stmts.length - 1];

        let totalNetDeposits = 0;
        let markToMarket = 0;
        let dividends = 0;
        let withholdingTax = 0;
        let interest = 0;
        let commissionsAndFees = 0;
        let growth = 1;
        let hasAllTwr = true;

        const periodRows = stmts.map(stmt => {
            const nc = stmt.navChange;
            const netDeposits = nc.depositsWithdrawals;
            const profit = stmt.endingNav - stmt.beginningNav - netDeposits;
            const netDividends = nc.dividends + nc.withholdingTax + nc.accruedDividendsChange;
            const netInterest = nc.interest + nc.accruedInterestChange;
            const netCommFees = nc.commissions + nc.otherFees;

            totalNetDeposits += netDeposits;
            markToMarket += nc.markToMarket;
            dividends += nc.dividends + nc.accruedDividendsChange;
            withholdingTax += nc.withholdingTax;
            interest += netInterest;
            commissionsAndFees += netCommFees;

            if (stmt.twrPct !== null && Number.isFinite(stmt.twrPct)) {
                growth *= (1 + stmt.twrPct / 100);
            } else {
                hasAllTwr = false;
            }

            return {
                id: stmt.id,
                startDate: stmt.startDate,
                endDate: stmt.endDate,
                beginningNav: roundTo(stmt.beginningNav, 2),
                netDeposits: roundTo(netDeposits, 2),
                endingNav: roundTo(stmt.endingNav, 2),
                profit: roundTo(profit, 2),
                twrPct: stmt.twrPct !== null ? roundTo(stmt.twrPct, 2) : null,
                netDividends: roundTo(netDividends, 2),
                netInterest: roundTo(netInterest, 2),
                commissionsAndFees: roundTo(netCommFees, 2)
            };
        });

        const totalProfit = latest.endingNav - first.beginningNav - totalNetDeposits;
        const spanDays = Math.max(1, daysBetweenDates(first.startDate, latest.endDate) + 1);
        let twrSource = null;
        let chainedTwrPct = hasAllTwr ? roundTo((growth - 1) * 100, 2) : null;
        let annualizedTwrPct = hasAllTwr && spanDays >= 7 && growth > 0
            ? roundTo((Math.pow(growth, 365 / spanDays) - 1) * 100, 2)
            : null;
        const reconstructedTwr = latest.reconstructedTwr || null;

        if (hasAllTwr && annualizedTwrPct !== null) {
            twrSource = 'official';
        } else if (reconstructedTwr && Number.isFinite(Number(reconstructedTwr.annualizedTwrPct))) {
            twrSource = 'reconstructed';
            chainedTwrPct = Number.isFinite(Number(reconstructedTwr.cumulativeTwrPct))
                ? roundTo(reconstructedTwr.cumulativeTwrPct, 2)
                : chainedTwrPct;
            annualizedTwrPct = roundTo(reconstructedTwr.annualizedTwrPct, 2);
        }

        // 跨账期聚合个股盈亏排行（已实现/总盈亏/股息/佣金累加，未实现浮盈仅取最新账期）
        const stockMap = new Map();
        for (const stmt of stmts) {
            for (const sp of stmt.stockPerformance || []) {
                const sym = String(sp.symbol || '').trim().toUpperCase();
                if (!sym) continue;
                if (!stockMap.has(sym)) {
                    stockMap.set(sym, {
                        symbol: sym,
                        name: sp.name || '',
                        currentQty: 0,
                        totalPnl: 0,
                        mtmPosition: 0,
                        mtmTransaction: 0,
                        realizedPnl: 0,
                        unrealizedPnl: 0,
                        commissions: 0,
                        netDividends: 0
                    });
                }
                const accStock = stockMap.get(sym);
                if (sp.name) accStock.name = sp.name;
                accStock.totalPnl += Number(sp.mtmTotal) || 0;
                accStock.mtmPosition += Number(sp.mtmPosition) || 0;
                accStock.mtmTransaction += Number(sp.mtmTransaction) || 0;
                accStock.realizedPnl += Number(sp.realizedPnl) || 0;
                accStock.commissions += Number(sp.commissions) || 0;
                accStock.netDividends += Number(sp.netDividends) || 0;
                accStock.currentQty = Number(sp.currentQty) || 0;
                accStock.unrealizedPnl = Number(sp.unrealizedPnl) || 0;
            }
        }

        const stockPnlRanking = Array.from(stockMap.values())
            .map(item => ({
                symbol: item.symbol,
                name: item.name || item.symbol,
                currentQty: roundTo(item.currentQty, 4),
                totalPnl: roundTo(item.totalPnl, 2),
                mtmPosition: roundTo(item.mtmPosition, 2),
                mtmTransaction: roundTo(item.mtmTransaction, 2),
                realizedPnl: roundTo(item.realizedPnl, 2),
                unrealizedPnl: roundTo(item.unrealizedPnl, 2),
                commissions: roundTo(item.commissions, 2),
                netDividends: roundTo(item.netDividends, 2)
            }))
            .sort((a, b) => b.totalPnl - a.totalPnl);

        const stmtAccountIds = new Set(
            stmts
                .map(s => String(s.accountId || '').trim())
                .filter(id => id && id.toUpperCase() !== 'UNKNOWN')
        );
        const scopedEntries = entries
            .filter(e => {
                const entryAccId = String(e?.accountId || '').trim();
                if (entryAccId && stmtAccountIds.has(entryAccId)) {
                    return true;
                }
                return resolveCanonicalLedgerAccount(e?.account || e?.broker, entryAccId) === account;
            })
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

        const externalFlows = scopedEntries.filter(e => e.category === 'deposit_withdrawal');
        const incomeExpenseEntries = scopedEntries.filter(e =>
            ['dividend', 'withholding_tax', 'interest', 'fee'].includes(e.category)
        );
        const ledgerTradeEntries = scopedEntries.filter(e => e.category === 'trade');
        const tradeMap = new Map();
        for (const t of ledgerTradeEntries) {
            if (t?.id) tradeMap.set(t.id, t);
        }
        for (const stmt of stmts) {
            for (const t of stmt.tradeRecords || []) {
                const key = t.id || `${t.date}|${t.symbol}|${t.quantity}|${t.tradePrice}`;
                if (!tradeMap.has(key)) tradeMap.set(key, t);
            }
        }
        const tradeEntries = Array.from(tradeMap.values())
            .sort((a, b) => String(b.dateTime || b.date || '').localeCompare(String(a.dateTime || a.date || '')));

        const accXirrFlows = [];
        if (first.beginningNav > 0 && first.startDate) {
            accXirrFlows.push({ date: first.startDate, amount: -first.beginningNav });
        }
        for (const flow of externalFlows) {
            const amt = Number(flow.amount);
            if (!Number.isFinite(amt) || amt === 0 || !flow.date) continue;
            accXirrFlows.push({ date: flow.date, amount: -amt });
        }
        if (latest.endingNav > 0 && latest.endDate) {
            accXirrFlows.push({ date: latest.endDate, amount: latest.endingNav });
        }
        const xirrPct = calculateXirr(accXirrFlows);
        const simpleReturnPct = Math.abs(totalNetDeposits) > 1e-6
            ? roundTo((totalProfit / totalNetDeposits) * 100, 2)
            : null;

        accounts.push({
            account,
            isLedgerVerified: true,
            accountId: latest.accountId,
            baseCurrency: latest.baseCurrency,
            startDate: first.startDate,
            latestDate: latest.endDate,
            spanDays,
            beginningNav: roundTo(first.beginningNav, 2),
            endingNav: roundTo(latest.endingNav, 2),
            endingCash: roundTo(latest.endingCash, 2),
            totalNetDeposits: roundTo(totalNetDeposits, 2),
            totalProfit: roundTo(totalProfit, 2),
            chainedTwrPct,
            annualizedTwrPct,
            twrSource,
            reconstructedTwr,
            xirrPct,
            simpleReturnPct,
            continuityOk: continuityIssues.length === 0,
            continuityIssues,
            breakdown: {
                markToMarket: roundTo(markToMarket, 2),
                dividends: roundTo(dividends, 2),
                withholdingTax: roundTo(withholdingTax, 2),
                interest: roundTo(interest, 2),
                commissionsAndFees: roundTo(commissionsAndFees, 2)
            },
            stockPnlRanking,
            periodRows,
            externalFlows,
            incomeExpenseEntries,
            tradeEntries,
            totalEntryCount: scopedEntries.length + tradeEntries.length - ledgerTradeEntries.length
        });
    }

    return {
        hasData: true,
        accounts,
        primaryAccount: accounts[0]
    };
}

/**
 * @brief 为尚未导入历史流水的证券账户构建独立账户统计与当前持仓个股盈亏排行
 * @param {Array<Object>} [assets=[]] 当前云端全部持仓
 * @param {Object} [rates={}] 当前汇率映射
 * @param {Array<string>} [verifiedAccounts=[]] 已导入官方流水的账户名称列表
 * @return {Array<Object>} 未核对账户的独立统计对象数组
 */
export function buildHoldingsAccountAudit(assets = [], rates = {}, verifiedAccounts = []) {
    const normalizedRates = {
        CNY: 1.0,
        USD: Number(rates?.USD) || 7.25,
        HKD: Number(rates?.HKD) || 0.93,
        ...rates
    };
    const verifiedExactSet = new Set(verifiedAccounts.map(a => normalizeAccountName(a)));
    const verifiedBrokerCounts = new Map();
    const verifiedUnsuffixedBrokers = new Set();
    for (const acc of verifiedExactSet) {
        const parsed = parseAccountLabel(acc);
        verifiedBrokerCounts.set(parsed.broker, (verifiedBrokerCounts.get(parsed.broker) || 0) + 1);
        if (!parsed.suffix) {
            verifiedUnsuffixedBrokers.add(parsed.broker);
        }
    }

    const byAccount = new Map();

    for (const asset of assets) {
        const account = normalizeAccountName(asset?.account);
        const parsed = parseAccountLabel(account);
        if (verifiedExactSet.has(account)) continue;
        // 兼容无尾号旧持仓（如“东吴证券”）与唯一对应带尾号对账单（如“东吴证券(8771)”）自动去重
        if (!parsed.suffix && verifiedBrokerCounts.get(parsed.broker) === 1) continue;
        if (parsed.suffix && verifiedUnsuffixedBrokers.has(parsed.broker)) continue;

        if (!byAccount.has(account)) {
            byAccount.set(account, []);
        }
        byAccount.get(account).push(asset);
    }

    const result = [];
    for (const [account, list] of byAccount.entries()) {
        if (account === '默认账户' && list.length <= 1 && list.every(a => isCashEquivalentMarket(a.market))) {
            continue;
        }

        let totalValueCNY = 0;
        let stockValueCNY = 0;
        let cashValueCNY = 0;
        let totalUnrealizedPnlCNY = 0;
        let hasUnrealizedData = false;
        const stockPnlRanking = [];

        for (const asset of list) {
            const qty = Number(asset.quantity) || 0;
            const price = Number(asset.price) || 0;
            const currency = asset.currency || 'CNY';
            const rate = currency === 'CNY' ? 1 : (Number(normalizedRates[currency]) || 1);
            const valCNY = Number.isFinite(Number(asset.valueCNY))
                ? Number(asset.valueCNY)
                : qty * price * rate;

            totalValueCNY += valCNY;
            const isCash = isCashEquivalentMarket(asset.market)
                || asset.type === '现金'
                || asset.type === '现金等价物'
                || asset.type === '短债ETF'
                || isBondCashEtfSymbol(asset.symbol);
            if (isCash) {
                cashValueCNY += valCNY;
                continue;
            }
            stockValueCNY += valCNY;

            // 有成本价与现价时实时按汇率计算人民币浮盈亏，避免沿用静态旧值或外币未折算偏差
            let pnlCNY = null;
            if (Number(asset.costPrice) > 0 && price > 0) {
                pnlCNY = (price - Number(asset.costPrice)) * qty * rate;
            } else if (asset.unrealizedPnl !== undefined && asset.unrealizedPnl !== null && Number.isFinite(Number(asset.unrealizedPnl))) {
                pnlCNY = Number(asset.unrealizedPnl) * rate;
            }

            if (pnlCNY !== null) {
                hasUnrealizedData = true;
                totalUnrealizedPnlCNY += pnlCNY;
            }

            stockPnlRanking.push({
                symbol: asset.symbol || asset.name,
                name: asset.name || asset.symbol,
                market: normalizeMarketCategory(asset.market),
                currency,
                currentQty: roundTo(qty, 4),
                price: roundTo(price, 4),
                costPrice: Number(asset.costPrice) > 0 ? roundTo(Number(asset.costPrice), 4) : null,
                marketValueCNY: roundTo(valCNY, 2),
                unrealizedPnl: pnlCNY !== null ? roundTo(pnlCNY, 2) : null
            });
        }

        stockPnlRanking.sort((a, b) => (Number(b.unrealizedPnl) || -Infinity) - (Number(a.unrealizedPnl) || -Infinity));

        result.push({
            account,
            isLedgerVerified: false,
            baseCurrency: 'CNY',
            totalValueCNY: roundTo(totalValueCNY, 2),
            stockValueCNY: roundTo(stockValueCNY, 2),
            cashValueCNY: roundTo(cashValueCNY, 2),
            currentUnrealizedPnlCNY: hasUnrealizedData ? roundTo(totalUnrealizedPnlCNY, 2) : null,
            stockPnlRanking,
            assetCount: list.length
        });
    }

    return result.sort((a, b) => b.totalValueCNY - a.totalValueCNY);
}

/**
 * @brief 计算不规则现金流的年化内部收益率（XIRR）
 * @details 采用标准 365 天计息周期，先使用多组初值的牛顿迭代法求解 NPV(r)=0，
 *          若未收敛则回退至区间二分法；当现金流不足两笔、缺少正负双向现金流或跨度不足 7 天时返回 null。
 * @param {Array<{date: string, amount: number}>} cashFlows 现金流列表（投入为负、收回/期末净值为正）
 * @return {number|null} 年化收益率百分比（例如 20.5 表示 20.5%），无法求解时返回 null
 */
export function calculateXirr(cashFlows = []) {
    const valid = (Array.isArray(cashFlows) ? cashFlows : [])
        .map(item => ({
            date: String(item?.date || '').trim(),
            amount: Number(item?.amount)
        }))
        .filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isFinite(item.amount) && Math.abs(item.amount) > 1e-8)
        .sort((a, b) => a.date.localeCompare(b.date));

    if (valid.length < 2) return null;

    const hasPositive = valid.some(item => item.amount > 0);
    const hasNegative = valid.some(item => item.amount < 0);
    if (!hasPositive || !hasNegative) return null;

    const baseDate = valid[0].date;
    const lastDate = valid[valid.length - 1].date;
    const spanDays = daysBetweenDates(baseDate, lastDate);
    if (!Number.isFinite(spanDays) || spanDays < 7) return null;

    const points = valid.map(item => ({
        years: daysBetweenDates(baseDate, item.date) / 365,
        amount: item.amount
    }));

    const evalNpv = rate => {
        const factor = 1 + rate;
        if (!(factor > 1e-8)) return NaN;
        let npv = 0;
        let deriv = 0;
        for (const p of points) {
            const disc = Math.pow(factor, -p.years);
            npv += p.amount * disc;
            if (p.years !== 0) {
                deriv += -p.amount * p.years * Math.pow(factor, -p.years - 1);
            }
        }
        return { npv, deriv };
    };

    const initialGuesses = [0.15, 0.0, 0.35, -0.2, 0.8];
    for (const guess of initialGuesses) {
        let rate = guess;
        for (let iter = 0; iter < 80; iter++) {
            const res = evalNpv(rate);
            if (!Number.isFinite(res.npv)) break;
            if (Math.abs(res.npv) < 1e-6) {
                return roundTo(rate * 100, 2);
            }
            if (!Number.isFinite(res.deriv) || Math.abs(res.deriv) < 1e-12) break;
            const next = rate - res.npv / res.deriv;
            if (!Number.isFinite(next) || next <= -0.9999 || next > 200) break;
            if (Math.abs(next - rate) < 1e-9 && Math.abs(res.npv) < 1e-3) {
                return roundTo(next * 100, 2);
            }
            rate = next;
        }
    }

    let low = -0.99;
    let high = 50;
    let fLow = evalNpv(low).npv;
    let fHigh = evalNpv(high).npv;
    if (!Number.isFinite(fLow) || !Number.isFinite(fHigh) || fLow * fHigh > 0) {
        return null;
    }

    for (let iter = 0; iter < 120; iter++) {
        const mid = (low + high) / 2;
        const fMid = evalNpv(mid).npv;
        if (!Number.isFinite(fMid)) return null;
        if (Math.abs(fMid) < 1e-6 || (high - low) < 1e-8) {
            return roundTo(mid * 100, 2);
        }
        if (fLow * fMid <= 0) {
            high = mid;
            fHigh = fMid;
        } else {
            low = mid;
            fLow = fMid;
        }
    }

    return roundTo(((low + high) / 2) * 100, 2);
}

/**
 * @brief 汇总全部已核对券商账户的组合级统计与总年化收益
 * @details 将已核对券商账户的净投入、期末净值与收益按实时汇率折算为 CNY，
 *          分别计算全组合资金加权内部收益率（XIRR）与按资金规模加权的年化 TWR；
 *          同时保留尚未导入对账单的持仓券商列表用于透明度展示。
 * @param {Array<Object>} verifiedAccounts 已核对的券商对账汇总列表（来自 summarizeBrokerLedger）
 * @param {Array<Object>} holdingsAccounts 尚未核对的纯持仓账户列表（来自 buildHoldingsAccountAudit）
 * @param {Object} rates 汇率映射表（如 { USD: 7.25, HKD: 0.93, CNY: 1 }）
 * @return {Object} 组合级统计对象（包含 combinedXirrPct、weightedAnnualizedTwrPct 等）
 */
export function computePortfolioCombinedAudit(verifiedAccounts = [], holdingsAccounts = [], rates = {}) {
    const normalizedRates = {
        CNY: 1,
        CNH: 1,
        USD: Number(rates?.USD) || 7.25,
        HKD: Number(rates?.HKD) || 0.93,
        ...rates
    };
    const resolveRate = currency => {
        const code = String(currency || 'CNY').trim().toUpperCase();
        if (code === 'CNY' || code === 'CNH') return Number(normalizedRates[code]) || 1;
        return Number(normalizedRates[code]) || 1;
    };

    const verified = Array.isArray(verifiedAccounts) ? verifiedAccounts : [];
    const pending = Array.isArray(holdingsAccounts) ? holdingsAccounts : [];

    let totalNetDepositsCNY = 0;
    let totalEndingNavCNY = 0;
    let totalProfitCNY = 0;
    let earliestDate = '';
    let latestDate = '';
    let weightedTwrNum = 0;
    let weightedTwrDen = 0;
    const xirrFlows = [];
    const includedAccounts = [];

    for (const acc of verified) {
        const baseRate = resolveRate(acc.baseCurrency || 'USD');
        const netDepositsCNY = (Number(acc.totalNetDeposits) || 0) * baseRate;
        const endingNavCNY = (Number(acc.endingNav) || 0) * baseRate;
        const profitCNY = (Number(acc.totalProfit) || 0) * baseRate;

        totalNetDepositsCNY += netDepositsCNY;
        totalEndingNavCNY += endingNavCNY;
        totalProfitCNY += profitCNY;

        if (acc.startDate && (!earliestDate || acc.startDate < earliestDate)) {
            earliestDate = acc.startDate;
        }
        if (acc.latestDate && (!latestDate || acc.latestDate > latestDate)) {
            latestDate = acc.latestDate;
        }

        const capitalWeight = netDepositsCNY > 0 ? netDepositsCNY : endingNavCNY;
        const effectiveAnn = acc.annualizedTwrPct !== null && acc.annualizedTwrPct !== undefined
            ? Number(acc.annualizedTwrPct)
            : (acc.xirrPct !== null && acc.xirrPct !== undefined ? Number(acc.xirrPct) : null);
        if (effectiveAnn !== null && Number.isFinite(effectiveAnn) && capitalWeight > 0) {
            weightedTwrNum += effectiveAnn * capitalWeight;
            weightedTwrDen += capitalWeight;
        }

        if (Number(acc.beginningNav) > 0 && acc.startDate) {
            xirrFlows.push({
                date: acc.startDate,
                amount: -Number(acc.beginningNav) * baseRate
            });
        }
        for (const flow of acc.externalFlows || []) {
            const amt = Number(flow.amount);
            if (!Number.isFinite(amt) || amt === 0 || !flow.date) continue;
            const flowRate = resolveRate(flow.currency || acc.baseCurrency || 'USD');
            // 券商流水中入金为正、出金为负；XIRR 中投资者出资为负、收回为正
            xirrFlows.push({
                date: flow.date,
                amount: -amt * flowRate
            });
        }
        if (Number(acc.endingNav) > 0 && acc.latestDate) {
            xirrFlows.push({
                date: acc.latestDate,
                amount: Number(acc.endingNav) * baseRate
            });
        }

        includedAccounts.push({
            account: acc.account,
            baseCurrency: acc.baseCurrency || 'USD',
            startDate: acc.startDate || '',
            latestDate: acc.latestDate || '',
            netDepositsCNY: roundTo(netDepositsCNY, 2),
            endingNavCNY: roundTo(endingNavCNY, 2),
            profitCNY: roundTo(profitCNY, 2),
            annualizedTwrPct: acc.annualizedTwrPct ?? null,
            twrSource: acc.twrSource ?? null,
            xirrPct: acc.xirrPct ?? null
        });
    }

    const spanDays = earliestDate && latestDate
        ? Math.max(1, daysBetweenDates(earliestDate, latestDate) + 1)
        : 0;
    const combinedXirrPct = calculateXirr(xirrFlows);
    const weightedAnnualizedTwrPct = weightedTwrDen > 0
        ? roundTo(weightedTwrNum / weightedTwrDen, 2)
        : null;

    return {
        hasVerifiedAccounts: verified.length > 0,
        verifiedCount: verified.length,
        pendingCount: pending.length,
        earliestDate,
        latestDate,
        spanDays,
        totalNetDepositsCNY: roundTo(totalNetDepositsCNY, 2),
        totalEndingNavCNY: roundTo(totalEndingNavCNY, 2),
        totalProfitCNY: roundTo(totalProfitCNY, 2),
        combinedXirrPct,
        weightedAnnualizedTwrPct,
        includedAccounts,
        pendingAccounts: pending.map(p => ({
            account: p.account,
            totalValueCNY: roundTo(p.totalValueCNY, 2),
            currentUnrealizedPnlCNY: p.currentUnrealizedPnlCNY ?? null
        }))
    };
}

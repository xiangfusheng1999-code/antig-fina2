/**
 * @file ibkrStatementParser.js
 * @brief IBKR 活动报表（Activity Statement CSV）解析、幂等去重与三道硬护栏对账校验模块
 * @details 兼容中文/英文 IBKR 报表格式，提取净值锚点与全量流水，并执行净值守恒、明细勾稽与跨期连续性检查
 */
import Papa from 'papaparse';
import { daysBetweenDates } from './snapshotCalculator.js';

const RECON_TOLERANCE = 0.05;

const SECTION_ALIASES = {
    'statement': 'statement',
    '账户信息': 'accountInfo',
    'account information': 'accountInfo',
    '净资产值': 'nav',
    'net asset value': 'nav',
    '净资产值变更': 'navChange',
    'change in nav': 'navChange',
    '现金报告': 'cashReport',
    'cash report': 'cashReport',
    '未平仓持仓': 'openPositions',
    'open positions': 'openPositions',
    '交易': 'trades',
    'trades': 'trades',
    '存款和取款': 'depositsWithdrawals',
    'deposits & withdrawals': 'depositsWithdrawals',
    '股息': 'dividends',
    'dividends': 'dividends',
    '代扣税': 'withholdingTax',
    'withholding tax': 'withholdingTax',
    '利息': 'interest',
    'interest': 'interest',
    '费用': 'fees',
    'fees': 'fees',
    '按市值计算的表现总结': 'mtmSummary',
    'mark-to-market performance summary': 'mtmSummary',
    '已实现和未实现的表现总结': 'realizedSummary',
    'realized & unrealized performance summary': 'realizedSummary'
};

const MONTH_MAP = {
    '一月': 1, '二月': 2, '三月': 3, '四月': 4, '五月': 5, '六月': 6,
    '七月': 7, '八月': 8, '九月': 9, '十月': 10, '十一月': 11, '十二月': 12,
    'january': 1, 'february': 2, 'march': 3, 'april': 4, 'may': 5, 'june': 6,
    'july': 7, 'august': 8, 'september': 9, 'october': 10, 'november': 11, 'december': 12,
    'jan': 1, 'feb': 2, 'mar': 3, 'apr': 4, 'jun': 6,
    'jul': 7, 'aug': 8, 'sep': 9, 'sept': 9, 'oct': 10, 'nov': 11, 'dec': 12
};

/**
 * @brief 解析可能带千分位或百分号的数字字符串
 * @param {string|number|null|undefined} value 原始值
 * @return {number} 解析后的数值，无效时返回 0
 */
function parseNumeric(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const cleaned = String(value ?? '').replace(/,/g, '').replace(/%$/, '').trim();
    if (!cleaned || cleaned === '--') return 0;
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? num : 0;
}

/**
 * @brief 将数值四舍五入至指定小数位
 * @param {number} value 原始数值
 * @param {number} [decimals=6] 小数位数
 * @return {number} 舍入后的数值
 */
function roundNumber(value, decimals = 6) {
    const factor = 10 ** decimals;
    return Math.round((Number(value) || 0) * factor) / factor;
}

/**
 * @brief 规范化区段名或字段名（小写去首尾空白）
 * @param {string} raw 原始名称
 * @return {string} 规范化名称
 */
function normalizeKey(raw) {
    return String(raw || '').trim().toLowerCase();
}

/**
 * @brief 判断是否为汇总/合计行
 * @param {string} label 第一列标签
 * @return {boolean} 是否为 Total / 总数 行
 */
function isTotalLabel(label) {
    const text = String(label || '').trim().toLowerCase();
    return text === '总数' || text === 'total' || text.startsWith('总数 ') || text.startsWith('total ');
}

/**
 * @brief 解析中英文单个日期文本（如 "九月 5, 2025" 或 "September 5, 2025" 或 "2025-09-05"）
 * @param {string} raw 原始日期字符串
 * @return {string|null} YYYY-MM-DD 或 null
 */
function parseStatementSingleDate(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

    const match = text.match(/^([A-Za-z\u4e00-\u9fff]+)\s+(\d{1,2}),\s*(\d{4})$/);
    if (!match) return null;

    const month = MONTH_MAP[normalizeKey(match[1])];
    if (!month) return null;

    const day = Number(match[2]);
    const year = Number(match[3]);
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * @brief 解析 IBKR 报表 Period 区间字符串
 * @param {string} rawPeriod Period 原文（如 "九月 5, 2025 - 十二月 31, 2025"）
 * @return {{ raw: string, startDate: string|null, endDate: string|null }} 标准化区间对象
 */
function parseStatementPeriod(rawPeriod) {
    const raw = String(rawPeriod || '').trim();
    const parts = raw.split(/\s+-\s+/);
    if (parts.length !== 2) {
        return { raw, startDate: null, endDate: null };
    }
    return {
        raw,
        startDate: parseStatementSingleDate(parts[0]),
        endDate: parseStatementSingleDate(parts[1])
    };
}

/**
 * @brief 计算字符串的确定性 128-bit 十六进制指纹（Browser/Node 无依赖一致）
 * @param {string} input 待哈希规范字符串
 * @return {string} 32 位十六进制摘要
 */
function computeDeterministicHash128(input) {
    const text = String(input || '');
    let h1 = 0xcbf29ce484222325n;
    let h2 = 0x9e3779b97f4a7c15n;
    const mask64 = 0xffffffffffffffffn;
    const prime1 = 0x100000001b3n;
    const prime2 = 0xbf58476d1ce4e5b9n;

    for (let i = 0; i < text.length; i++) {
        const code = BigInt(text.charCodeAt(i));
        h1 = ((h1 ^ code) * prime1) & mask64;
        h2 = ((h2 ^ (code + BigInt(i + 1))) * prime2) & mask64;
    }

    return h1.toString(16).padStart(16, '0') + h2.toString(16).padStart(16, '0');
}

/**
 * @brief 构建带有同日同键出现序号的确定性流水文档 ID
 * @param {string} accountId IBKR 账户号
 * @param {string} category 流水类别
 * @param {string} date 发生日期 YYYY-MM-DD
 * @param {string} canonicalBody 业务规范字段串
 * @param {Map<string, number>} occurrenceMap 出现次数计数器
 * @return {{ id: string, fingerprint: string, occurrenceIndex: number }} 唯一键信息
 */
function createLedgerId(accountId, category, date, canonicalBody, occurrenceMap) {
    const baseKey = `${accountId}|${category}|${date}|${canonicalBody}`;
    const occurrenceIndex = occurrenceMap.get(baseKey) || 0;
    occurrenceMap.set(baseKey, occurrenceIndex + 1);

    const fingerprint = computeDeterministicHash128(`${baseKey}|#${occurrenceIndex}`);
    const safeDate = (date || 'unknown').replace(/[^0-9-]/g, '') || 'unknown';
    return {
        id: `ibkr_${accountId}_${category}_${safeDate}_${fingerprint.slice(0, 16)}`,
        fingerprint,
        occurrenceIndex
    };
}

/**
 * @brief 将单行数组按 Header 列名映射为键值对象
 * @param {Array<string>} headers 列名数组
 * @param {Array<string>} values 数据值数组
 * @return {Object<string, string>} 键值字典
 */
function mapRowByHeaders(headers = [], values = []) {
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
        const key = String(headers[i] || '').trim();
        if (key && !(key in obj)) {
            obj[key] = values[i] ?? '';
        }
    }
    return obj;
}

/**
 * @brief 从行对象中按多个中英文候选字段名提取第一个存在的值
 * @param {Object} obj 行对象
 * @param {Array<string>} keys 候选字段名
 * @return {string} 字段值
 */
function pickField(obj, keys) {
    for (const key of keys) {
        if (key in obj && obj[key] !== undefined && obj[key] !== '') {
            return String(obj[key]).trim();
        }
    }
    return '';
}

/**
 * @brief 解析单个 IBKR 活动报表 CSV 文本为净值摘要与标准流水条目
 * @param {string} csvText IBKR Activity Statement CSV 原文
 * @param {Object} [options={}] 解析选项
 * @param {string} [options.fileName=''] 来源文件名（用于元数据记录）
 * @return {{ accountId: string, account: string, baseCurrency: string, period: Object, generatedAt: string, summary: Object, openPositions: Array<Object>, entries: Array<Object> }} 解析结果
 */
export function parseIbkrActivityCsv(csvText, options = {}) {
    const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
    const parsed = Papa.parse(cleanText, { skipEmptyLines: true });
    const rows = parsed.data || [];

    const headerMap = new Map();
    const rawSections = new Map();

    for (const row of rows) {
        if (!Array.isArray(row) || row.length < 2) continue;
        const secKey = SECTION_ALIASES[normalizeKey(row[0])];
        if (!secKey) continue;

        const rowKind = String(row[1] || '').trim();
        const payload = row.slice(2);

        if (rowKind === 'Header') {
            headerMap.set(secKey, payload);
        } else if (rowKind === 'Data' || rowKind === 'SubTotal' || rowKind === 'Total') {
            if (!rawSections.has(secKey)) rawSections.set(secKey, []);
            rawSections.get(secKey).push({
                kind: rowKind,
                payload,
                headers: headerMap.get(secKey) || []
            });
        }
    }

    // 1. Statement & 账户信息
    let period = { raw: '', startDate: null, endDate: null };
    let generatedAt = '';
    for (const { payload } of rawSections.get('statement') || []) {
        const k = normalizeKey(payload[0]);
        if (k === 'period') period = parseStatementPeriod(payload[1]);
        else if (k === 'whengenerated') generatedAt = String(payload[1] || '').trim();
    }

    let accountId = '';
    let baseCurrency = 'USD';
    for (const { payload } of rawSections.get('accountInfo') || []) {
        const k = normalizeKey(payload[0]);
        if (k === '账户' || k === 'account') accountId = String(payload[1] || '').trim();
        else if (k === '基础货币' || k === 'base currency') baseCurrency = String(payload[1] || '').trim().toUpperCase() || 'USD';
    }
    accountId = accountId || 'UNKNOWN';

    // 2. 净资产值 (NAV) & TWR
    let beginningNav = 0;
    let endingNav = 0;
    let twrPct = null;
    for (const { payload } of rawSections.get('nav') || []) {
        const first = String(payload[0] || '').trim();
        if (/^-?\d+(\.\d+)?%$/.test(first)) {
            twrPct = parseNumeric(first);
            continue;
        }
        const label = normalizeKey(first);
        if (label === '总数' || label === 'total') {
            beginningNav = parseNumeric(payload[1]);
            endingNav = parseNumeric(payload[4]);
        }
    }

    // 3. 净资产值变更 (Change in NAV)
    const navChange = {
        startingValue: 0,
        markToMarket: 0,
        depositsWithdrawals: 0,
        dividends: 0,
        withholdingTax: 0,
        accruedDividendsChange: 0,
        interest: 0,
        accruedInterestChange: 0,
        otherFees: 0,
        commissions: 0,
        fxTranslation: 0,
        endingValue: 0
    };
    const navChangeMap = {
        '开始价值': 'startingValue',
        'starting value': 'startingValue',
        '按市值计价': 'markToMarket',
        'mark-to-market': 'markToMarket',
        '存款和取款': 'depositsWithdrawals',
        'deposits & withdrawals': 'depositsWithdrawals',
        '股息': 'dividends',
        'dividends': 'dividends',
        '代扣税款': 'withholdingTax',
        'withholding tax': 'withholdingTax',
        '应计股息的变化': 'accruedDividendsChange',
        'change in dividend accruals': 'accruedDividendsChange',
        '利息': 'interest',
        'interest': 'interest',
        '应计利息变更': 'accruedInterestChange',
        'change in interest accruals': 'accruedInterestChange',
        '其它费用': 'otherFees',
        'other fees': 'otherFees',
        '佣金': 'commissions',
        'commissions': 'commissions',
        '其它外汇换算': 'fxTranslation',
        'other fx translations': 'fxTranslation',
        '结束价值': 'endingValue',
        'ending value': 'endingValue'
    };
    for (const { payload } of rawSections.get('navChange') || []) {
        const field = navChangeMap[normalizeKey(payload[0])];
        if (field) {
            navChange[field] = parseNumeric(payload[1]);
        }
    }

    // 4. 现金报告 (基础货币总结)
    let beginningCash = 0;
    let endingCash = 0;
    const endingCashByCurrency = {};
    for (const { payload } of rawSections.get('cashReport') || []) {
        const rowLabel = normalizeKey(payload[0]);
        const currLabel = String(payload[1] || '').trim();
        const currLower = normalizeKey(currLabel);
        const totalVal = parseNumeric(payload[2]);

        const isBaseSummary = currLower === '基础货币总结' || currLower === 'base currency summary';
        if (isBaseSummary) {
            if (rowLabel === '期初现金' || rowLabel === 'starting cash') beginningCash = totalVal;
            else if (rowLabel === '期末现金' || rowLabel === 'ending cash') endingCash = totalVal;
        } else if (/^[A-Z]{3}$/.test(currLabel)) {
            if (rowLabel === '期末现金' || rowLabel === 'ending cash') {
                endingCashByCurrency[currLabel] = totalVal;
            }
        }
    }

    // 5. 未平仓持仓
    const openPositions = [];
    for (const { payload, headers } of rawSections.get('openPositions') || []) {
        const rowObj = mapRowByHeaders(headers, payload);
        const disc = pickField(rowObj, ['DataDiscriminator']);
        if (disc !== 'Summary') continue;

        openPositions.push({
            assetClass: pickField(rowObj, ['资产分类', 'Asset Category']),
            currency: pickField(rowObj, ['货币', 'Currency']) || baseCurrency,
            symbol: pickField(rowObj, ['代码', 'Symbol']),
            quantity: parseNumeric(pickField(rowObj, ['数量', 'Quantity'])),
            costPrice: parseNumeric(pickField(rowObj, ['成本价格', 'Cost Price'])),
            costBasis: parseNumeric(pickField(rowObj, ['成本基础', 'Cost Basis'])),
            closePrice: parseNumeric(pickField(rowObj, ['收盘价格', 'Close Price'])),
            marketValue: parseNumeric(pickField(rowObj, ['价值', 'Value'])),
            unrealizedPnl: parseNumeric(pickField(rowObj, ['未实现的损益', 'Unrealized P/L']))
        });
    }

    // 5.5 解析个股表现总结（按市值计盈亏 + 已实现/未实现损益）
    const stockPerfMap = new Map();
    let fxMtmTotal = 0;

    for (const { payload, headers } of rawSections.get('mtmSummary') || []) {
        const rowObj = mapRowByHeaders(headers, payload);
        const assetClass = pickField(rowObj, ['资产分类', 'Asset Category']);
        const firstCol = String(payload[0] || '').trim();
        if (isTotalLabel(firstCol) || firstCol.startsWith('总计') || firstCol.startsWith('Total')) continue;

        const clsLower = normalizeKey(assetClass);
        if (clsLower === '外汇' || clsLower === 'forex') {
            fxMtmTotal += parseNumeric(pickField(rowObj, ['按市值计盈亏 总数', 'Mark-to-Market P/L Total', 'Total']));
            continue;
        }
        if (clsLower !== '股票' && clsLower !== 'stocks') continue;

        const symbol = pickField(rowObj, ['代码', 'Symbol']).toUpperCase();
        if (!symbol) continue;

        stockPerfMap.set(symbol, {
            symbol,
            priorQty: parseNumeric(pickField(rowObj, ['先前 数量', 'Prior Quantity'])),
            currentQty: parseNumeric(pickField(rowObj, ['当前 数量', 'Current Quantity'])),
            mtmPosition: roundNumber(parseNumeric(pickField(rowObj, ['按市值计盈亏 持仓', 'Mark-to-Market P/L Position', 'Position'])), 6),
            mtmTransaction: roundNumber(parseNumeric(pickField(rowObj, ['按市值计盈亏 交易', 'Mark-to-Market P/L Transaction', 'Transaction'])), 6),
            commissions: roundNumber(parseNumeric(pickField(rowObj, ['按市值计盈亏 佣金', 'Mark-to-Market P/L Commissions', 'Commissions'])), 6),
            netDividends: roundNumber(parseNumeric(pickField(rowObj, ['按市值计盈亏 其它', 'Mark-to-Market P/L Other', 'Other'])), 6),
            mtmTotal: roundNumber(parseNumeric(pickField(rowObj, ['按市值计盈亏 总数', 'Mark-to-Market P/L Total', 'Total'])), 6),
            realizedPnl: 0,
            unrealizedPnl: 0
        });
    }

    for (const { payload, headers } of rawSections.get('realizedSummary') || []) {
        const rowObj = mapRowByHeaders(headers, payload);
        const assetClass = pickField(rowObj, ['资产分类', 'Asset Category']);
        const firstCol = String(payload[0] || '').trim();
        if (isTotalLabel(firstCol) || firstCol.startsWith('总计') || firstCol.startsWith('Total')) continue;

        const clsLower = normalizeKey(assetClass);
        if (clsLower !== '股票' && clsLower !== 'stocks') continue;

        const symbol = pickField(rowObj, ['代码', 'Symbol']).toUpperCase();
        if (!symbol) continue;

        const realizedPnl = roundNumber(parseNumeric(pickField(rowObj, ['已实现的 总数', 'Realized Total'])), 6);
        const unrealizedPnl = roundNumber(parseNumeric(pickField(rowObj, ['未实现的 总数', 'Unrealized Total'])), 6);
        const existing = stockPerfMap.get(symbol) || {
            symbol,
            priorQty: 0,
            currentQty: 0,
            mtmPosition: 0,
            mtmTransaction: 0,
            commissions: 0,
            netDividends: 0,
            mtmTotal: 0,
            realizedPnl: 0,
            unrealizedPnl: 0
        };
        existing.realizedPnl = realizedPnl;
        existing.unrealizedPnl = unrealizedPnl;
        stockPerfMap.set(symbol, existing);
    }
    const stockPerformance = Array.from(stockPerfMap.values());

    // 6. 解析并生成幂等流水记录
    const entries = [];
    const occurrenceMap = new Map();
    const depositTotalsByCurrency = {};
    let depositsTotalBase = null;
    let interestTotalBase = null;
    const interestCurrencyTotals = [];
    let currentCurrencySub = 0;

    // 6.1 存款和取款
    for (const { payload, headers } of rawSections.get('depositsWithdrawals') || []) {
        const currency = String(payload[0] || '').trim();
        const date = String(payload[1] || '').trim();
        const description = String(payload[2] || '').trim();
        const amount = parseNumeric(payload[3]);

        if (isTotalLabel(currency)) {
            const upper = currency.toUpperCase();
            if (upper === `总数 ${baseCurrency}` || upper === `TOTAL ${baseCurrency}`) {
                depositTotalsByCurrency[baseCurrency] = amount;
            } else if (upper.includes(baseCurrency) && (upper.includes('存款') || upper.includes('DEPOSIT'))) {
                depositsTotalBase = amount;
            }
            continue;
        }

        const canonical = `${currency}|${amount}|${description}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'deposit', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'deposit_withdrawal',
            isExternalFlow: true,
            currency: currency.toUpperCase(),
            date,
            description,
            amount,
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
        void headers;
    }

    // 6.2 股息
    for (const { payload } of rawSections.get('dividends') || []) {
        const currency = String(payload[0] || '').trim();
        if (isTotalLabel(currency)) continue;
        const date = String(payload[1] || '').trim();
        const description = String(payload[2] || '').trim();
        const amount = parseNumeric(payload[3]);
        const symbolMatch = description.match(/^([A-Za-z0-9.\-]+)\(/);

        const canonical = `${currency}|${amount}|${description}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'dividend', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'dividend',
            isExternalFlow: false,
            currency: currency.toUpperCase(),
            date,
            symbol: symbolMatch ? symbolMatch[1].toUpperCase() : null,
            description,
            amount,
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
    }

    // 6.3 代扣税
    for (const { payload } of rawSections.get('withholdingTax') || []) {
        const currency = String(payload[0] || '').trim();
        if (isTotalLabel(currency)) continue;
        const date = String(payload[1] || '').trim();
        const description = String(payload[2] || '').trim();
        const amount = parseNumeric(payload[3]);
        const symbolMatch = description.match(/^([A-Za-z0-9.\-]+)\(/);

        const canonical = `${currency}|${amount}|${description}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'tax', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'withholding_tax',
            isExternalFlow: false,
            currency: currency.toUpperCase(),
            date,
            symbol: symbolMatch ? symbolMatch[1].toUpperCase() : null,
            description,
            amount,
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
    }

    // 6.4 利息（支持多币种分组小计与基础货币折算总额）
    let lastInterestCurrency = '';
    for (const { payload } of rawSections.get('interest') || []) {
        const currency = String(payload[0] || '').trim();
        const date = String(payload[1] || '').trim();
        const description = String(payload[2] || '').trim();
        const amount = parseNumeric(payload[3]);

        if (isTotalLabel(currency)) {
            const upper = currency.toUpperCase();
            if (upper === '总数' || upper === 'TOTAL') {
                if (lastInterestCurrency) {
                    interestCurrencyTotals.push({ currency: lastInterestCurrency, amount });
                }
            } else if (upper.includes(baseCurrency) && (upper.includes('利息') || upper.includes('INTEREST'))) {
                interestTotalBase = amount;
            }
            continue;
        }
        lastInterestCurrency = currency.toUpperCase();
        currentCurrencySub += amount;

        const canonical = `${currency}|${amount}|${description}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'interest', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'interest',
            isExternalFlow: false,
            currency: currency.toUpperCase(),
            date,
            description,
            amount,
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
    }
    void currentCurrencySub;

    // 6.5 费用
    for (const { payload } of rawSections.get('fees') || []) {
        const subtitle = String(payload[0] || '').trim();
        if (isTotalLabel(subtitle)) continue;
        const currency = String(payload[1] || '').trim();
        const date = String(payload[2] || '').trim();
        const description = String(payload[3] || '').trim();
        const amount = parseNumeric(payload[4]);

        const canonical = `${subtitle}|${currency}|${amount}|${description}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'fee', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'fee',
            isExternalFlow: false,
            currency: currency.toUpperCase(),
            date,
            description: subtitle ? `${subtitle}: ${description}` : description,
            amount,
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
    }

    // 6.6 交易明细（仅保留 Order 逐笔成交，兼容股票“佣金/税”与外汇“佣金 USD”）
    for (const { payload, headers } of rawSections.get('trades') || []) {
        const rowObj = mapRowByHeaders(headers, payload);
        const disc = pickField(rowObj, ['DataDiscriminator']);
        if (disc !== 'Order') continue;

        const assetClass = pickField(rowObj, ['资产分类', 'Asset Category']);
        const currency = (pickField(rowObj, ['货币', 'Currency']) || baseCurrency).toUpperCase();
        const symbol = pickField(rowObj, ['代码', 'Symbol']);
        const dateTime = pickField(rowObj, ['日期/时间', 'Date/Time']);
        const date = dateTime.slice(0, 10);
        const quantity = parseNumeric(pickField(rowObj, ['数量', 'Quantity']));
        const tradePrice = parseNumeric(pickField(rowObj, ['交易价格', 'T. Price']));
        const proceeds = parseNumeric(pickField(rowObj, ['收益', 'Proceeds']));
        const commission = parseNumeric(pickField(rowObj, ['佣金/税', '佣金 USD', `佣金 ${baseCurrency}`, 'Comm/Fee', 'Comm in USD', `Comm in ${baseCurrency}`]));
        const basis = parseNumeric(pickField(rowObj, ['基础', 'Basis']));
        const realizedPnl = parseNumeric(pickField(rowObj, ['已实现的损益', 'Realized P/L']));

        const canonical = `${assetClass}|${currency}|${symbol}|${dateTime}|${quantity}|${tradePrice}|${proceeds}|${commission}`;
        const { id, fingerprint, occurrenceIndex } = createLedgerId(accountId, 'trade', date, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'IBKR',
            account: 'IBKR',
            accountId,
            category: 'trade',
            isExternalFlow: false,
            assetClass,
            currency,
            symbol,
            date,
            dateTime,
            quantity,
            tradePrice,
            proceeds,
            commission,
            basis,
            realizedPnl,
            amount: roundNumber(proceeds + commission, 6),
            source: 'ibkr_activity_csv',
            sourceFile: options.fileName || ''
        });
    }

    return {
        accountId,
        account: 'IBKR',
        baseCurrency,
        period,
        generatedAt,
        summary: {
            beginningNav: roundNumber(beginningNav, 6),
            endingNav: roundNumber(endingNav, 6),
            twrPct,
            beginningCash: roundNumber(beginningCash, 6),
            endingCash: roundNumber(endingCash, 6),
            endingCashByCurrency,
            navChange,
            depositTotalsByCurrency,
            depositsTotalBase,
            interestTotalBase,
            interestCurrencyTotals,
            stockPerformance,
            fxMtmTotal: roundNumber(fxMtmTotal, 6)
        },
        openPositions,
        entries
    };
}

/**
 * @brief 按唯一流水 ID 对多份报表合并后的流水执行幂等去重
 * @param {Array<Object>} entriesList 待合并流水数组
 * @return {{ entries: Array<Object>, duplicateCount: number, totalInput: number }} 去重结果及统计
 */
export function deduplicateLedgerEntries(entriesList = []) {
    const map = new Map();
    let duplicateCount = 0;

    for (const entry of entriesList) {
        if (!entry || !entry.id) continue;
        if (map.has(entry.id)) {
            duplicateCount += 1;
            continue;
        }
        map.set(entry.id, entry);
    }

    const entries = Array.from(map.values()).sort((a, b) => {
        const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (dateCmp !== 0) return dateCmp;
        return String(a.id).localeCompare(String(b.id));
    });

    return {
        entries,
        duplicateCount,
        totalInput: entriesList.length
    };
}

/**
 * @brief 执行三道硬护栏校验：内部净值守恒、明细求和勾稽、跨期连续性检查
 * @param {Array<Object>} statements 解析后的 IBKR 报表对象数组
 * @return {{ passed: boolean, checks: Array<Object>, warnings: Array<string>, errors: Array<string> }} 完整护栏报告
 */
export function validateIbkrStatements(statements = []) {
    const checks = [];
    const warnings = [];
    const errors = [];

    if (!Array.isArray(statements) || statements.length === 0) {
        errors.push('未提供任何可校验的 IBKR 报表');
        return { passed: false, checks, warnings, errors };
    }

    const sorted = [...statements].sort((a, b) =>
        String(a.period?.startDate || '').localeCompare(String(b.period?.startDate || ''))
    );

    const recordCheck = (name, expected, actual, ok, detail = '') => {
        const diff = roundNumber(actual - expected, 6);
        checks.push({ name, expected: roundNumber(expected, 4), actual: roundNumber(actual, 4), diff, ok, detail });
        if (!ok) {
            errors.push(`${name} 校验失败：期望 ${roundNumber(expected, 4)}，实际 ${roundNumber(actual, 4)}（差额 ${diff}）${detail ? ` · ${detail}` : ''}`);
        }
    };

    for (const stmt of sorted) {
        const label = `${stmt.accountId} (${stmt.period.startDate || '?'} ~ ${stmt.period.endDate || '?'})`;
        const nc = stmt.summary.navChange;

        // 护栏 1：净资产值守恒 beginningNav + sum(navChange) == endingNav
        const changeSum = nc.markToMarket
            + nc.depositsWithdrawals
            + nc.dividends
            + nc.withholdingTax
            + nc.accruedDividendsChange
            + nc.interest
            + nc.accruedInterestChange
            + nc.otherFees
            + nc.commissions
            + nc.fxTranslation;
        const reconstructedEndingNav = stmt.summary.beginningNav + changeSum;
        recordCheck(
            `[${label}] 净值守恒`,
            stmt.summary.endingNav,
            reconstructedEndingNav,
            Math.abs(reconstructedEndingNav - stmt.summary.endingNav) <= RECON_TOLERANCE
        );

        // 护栏 2：明细求和与官方净资产值变更逐项勾稽
        const sumCategory = (cat) => stmt.entries
            .filter(e => e.category === cat)
            .reduce((s, e) => s + (Number(e.amount) || 0), 0);

        const divSum = sumCategory('dividend');
        recordCheck(`[${label}] 股息明细勾稽`, nc.dividends, divSum, Math.abs(divSum - nc.dividends) <= RECON_TOLERANCE);

        const taxSum = sumCategory('withholding_tax');
        recordCheck(`[${label}] 代扣税明细勾稽`, nc.withholdingTax, taxSum, Math.abs(taxSum - nc.withholdingTax) <= RECON_TOLERANCE);

        const interestEntries = stmt.entries.filter(e => e.category === 'interest');
        const interestCurrencies = [...new Set(interestEntries.map(e => e.currency))];
        const baseCurr = stmt.baseCurrency || 'USD';

        if (interestCurrencies.length > 1 && stmt.summary.interestTotalBase !== null) {
            recordCheck(
                `[${label}] 多币种利息折算勾稽`,
                nc.interest,
                stmt.summary.interestTotalBase,
                Math.abs(stmt.summary.interestTotalBase - nc.interest) <= RECON_TOLERANCE
            );
            for (const item of stmt.summary.interestCurrencyTotals || []) {
                const currSum = interestEntries
                    .filter(e => e.currency === item.currency)
                    .reduce((s, e) => s + (Number(e.amount) || 0), 0);
                recordCheck(
                    `[${label}] 利息明细勾稽 (${item.currency})`,
                    item.amount,
                    currSum,
                    Math.abs(currSum - item.amount) <= RECON_TOLERANCE
                );
            }
        } else {
            const intSum = sumCategory('interest');
            recordCheck(`[${label}] 利息明细勾稽`, nc.interest, intSum, Math.abs(intSum - nc.interest) <= RECON_TOLERANCE);
        }

        const feeSum = sumCategory('fee');
        recordCheck(`[${label}] 费用明细勾稽`, nc.otherFees, feeSum, Math.abs(feeSum - nc.otherFees) <= RECON_TOLERANCE);

        const commSum = stmt.entries
            .filter(e => e.category === 'trade')
            .reduce((s, e) => s + (Number(e.commission) || 0), 0);
        recordCheck(`[${label}] 交易佣金勾稽`, nc.commissions, commSum, Math.abs(commSum - nc.commissions) <= RECON_TOLERANCE);

        // 出入金按币种与基础货币折算校验
        const depositEntries = stmt.entries.filter(e => e.category === 'deposit_withdrawal');
        const depositCurrencies = [...new Set(depositEntries.map(e => e.currency))];

        if (stmt.summary.depositsTotalBase !== null) {
            recordCheck(
                `[${label}] 多币种出入金折算勾稽`,
                nc.depositsWithdrawals,
                stmt.summary.depositsTotalBase,
                Math.abs(stmt.summary.depositsTotalBase - nc.depositsWithdrawals) <= RECON_TOLERANCE
            );
        } else if (depositCurrencies.length <= 1 && (depositCurrencies.length === 0 || depositCurrencies[0] === baseCurr)) {
            const depSum = depositEntries.reduce((s, e) => s + (Number(e.amount) || 0), 0);
            recordCheck(
                `[${label}] 出入金明细勾稽`,
                nc.depositsWithdrawals,
                depSum,
                Math.abs(depSum - nc.depositsWithdrawals) <= RECON_TOLERANCE
            );
        }

        // 护栏 4：个股盈亏归因总额与账期总变动守恒校验
        if (Array.isArray(stmt.summary.stockPerformance) && stmt.summary.stockPerformance.length > 0) {
            const stockMtmSum = stmt.summary.stockPerformance.reduce((s, item) => s + (Number(item.mtmTotal) || 0), 0);
            const actualAttribution = stockMtmSum + (Number(stmt.summary.fxMtmTotal) || 0);
            const expectedAttribution = nc.markToMarket + nc.commissions + nc.dividends + nc.withholdingTax;
            recordCheck(
                `[${label}] 个股盈亏归因守恒`,
                expectedAttribution,
                actualAttribution,
                Math.abs(actualAttribution - expectedAttribution) <= 0.10
            );
        }
    }

    // 护栏 3：跨期连续性与期末/期初锚点比对
    for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        const prevEnd = prev.period?.endDate;
        const currStart = curr.period?.startDate;
        if (!prevEnd || !currStart) {
            warnings.push(`存在无法解析起止日期的报表，已跳过跨期连续性校验`);
            continue;
        }

        if (currStart > prevEnd) {
            const gapDays = daysBetweenDates(prevEnd, currStart);
            if (gapDays === 1) {
                recordCheck(
                    `[跨期衔接 ${prevEnd} -> ${currStart}] 净值衔接`,
                    prev.summary.endingNav,
                    curr.summary.beginningNav,
                    Math.abs(curr.summary.beginningNav - prev.summary.endingNav) <= RECON_TOLERANCE
                );
                recordCheck(
                    `[跨期衔接 ${prevEnd} -> ${currStart}] 现金衔接`,
                    prev.summary.endingCash,
                    curr.summary.beginningCash,
                    Math.abs(curr.summary.beginningCash - prev.summary.endingCash) <= RECON_TOLERANCE
                );
            } else {
                errors.push(`跨期日期断档：上一份结束于 ${prevEnd}，下一份开始于 ${currStart}，中间缺失 ${gapDays - 1} 天`);
            }
        } else {
            warnings.push(`检测到日期重叠区间（${currStart} ~ ${prevEnd}），入库将自动按唯一指纹去重`);
        }
    }

    return {
        passed: errors.length === 0,
        checks,
        warnings,
        errors
    };
}

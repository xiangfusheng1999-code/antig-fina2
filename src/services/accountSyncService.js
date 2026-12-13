/**
 * @file accountSyncService.js
 * @brief 按账户局部覆盖同步、AI 截图识别、文本快录及 IBKR Flex XML 解析服务
 * @details 支持将多平台持仓按所属账户（account）进行 Diff 对比与增量同步，避免跨账户误覆盖
 */
import { searchStocks } from './stockApi.js';

/** @brief 默认账户名称 */
export const DEFAULT_ACCOUNT = '默认账户';

/** @brief 统一后的现金及等价物大类名称 */
export const CASH_EQUIVALENT_MARKET = '现金及等价物';

/**
 * @brief 判断给定市场名称是否属于现金及现金等价物大类（兼容历史“现金”与“国债”）
 * @param {string|null|undefined} market 市场名称
 * @return {boolean} 是否归属现金及等价物大类
 */
export function isCashEquivalentMarket(market) {
    return ['现金', '国债', '现金等价物', CASH_EQUIVALENT_MARKET].includes(String(market || '').trim());
}

/**
 * @brief 将市场名称归一化（所有现金/国债/短债归口为“现金及等价物”）
 * @param {string|null|undefined} market 原始市场名称
 * @return {string} 归一化后的市场名称
 */
export function normalizeMarketCategory(market) {
    const trimmed = String(market || '').trim();
    if (!trimmed) return '美股';
    return isCashEquivalentMarket(trimmed) ? CASH_EQUIVALENT_MARKET : trimmed;
}

/** @brief 短债/货币市场类 ETF 白名单（自动归类为现金及等价物并保持实时行情刷新） */
export const BOND_CASH_ETF_SYMBOLS = new Set([
    'SGOV',
    'BIL',
    'SHV',
    'USFR',
    'TFLO',
    'CLIP',
    'BOXX',
    'VBIL',
    'GBIL',
    'VGSH',
    '511880.SS',
    '511990.SS',
    '511010.SS',
    '511260.SS'
]);

/** @brief 现金等价物 ETF 白名单向后兼容别名 */
export const CASH_EQUIVALENT_SYMBOLS = BOND_CASH_ETF_SYMBOLS;

/**
 * @brief 判断证券代码是否属于短债或货币市场 ETF 白名单
 * @param {string|null} symbol 证券代码
 * @return {boolean} 是否命中短债/货基 ETF 白名单
 */
export function isBondCashEtfSymbol(symbol) {
    if (!symbol) return false;
    const normalized = normalizeSymbolKey(symbol);
    return Boolean(normalized && BOND_CASH_ETF_SYMBOLS.has(normalized));
}

/**
 * @brief 判断证券代码是否属于现金等价物 ETF（向后兼容别名）
 * @param {string|null} symbol 证券代码
 * @return {boolean} 是否命中短债/货基 ETF 白名单
 */
export function isCashEquivalentSymbol(symbol) {
    return isBondCashEtfSymbol(symbol);
}

/** @brief 常用券商与理财平台预设列表 */
export const PRESET_ACCOUNTS = [
    'IBKR',
    '东吴证券',
    '平安证券',
    '同花顺',
    '富途',
    '长桥',
    '东方财富',
    '支付宝',
    '招商银行',
    '微信理财通',
    '默认账户'
];

/**
 * @brief 从账号/客户号字符串中提取脱敏尾号（最多取后 4 位字母或数字）
 * @param {string|number|null|undefined} rawId 原始账号、客户号或脱敏字符串（如 U17193883、88****1234）
 * @return {string} 提取出的大写尾号，无效时返回空字符串
 */
export function extractAccountSuffix(rawId) {
    const cleaned = String(rawId || '')
        .trim()
        .replace(/[\s*\-_.()（）]/g, '')
        .replace(/[^A-Za-z0-9]/g, '');
    if (!cleaned) return '';
    return (cleaned.length > 4 ? cleaned.slice(-4) : cleaned).toUpperCase();
}

/**
 * @brief 将包含券商与尾号的账户标签拆解为 { broker, suffix } 结构
 * @details 兼容 “东吴证券(1234)”、“东吴证券（1234）”、“东吴证券 1234”、“东吴证券-1234”、“平安证券尾号5678” 等格式
 * @param {string|null|undefined} account 账户标签文本
 * @return {{ broker: string, suffix: string }} 解析后的券商名称与尾号
 */
export function parseAccountLabel(account) {
    const raw = String(account || '').trim();
    if (!raw || raw === DEFAULT_ACCOUNT) {
        return { broker: DEFAULT_ACCOUNT, suffix: '' };
    }

    const parenMatch = raw.match(/^(.+?)[(（]\s*(?:尾号[:：]?\s*)?([A-Za-z0-9*\-]{1,12})\s*[)）]$/);
    if (parenMatch) {
        const broker = parenMatch[1].trim() || DEFAULT_ACCOUNT;
        const suffix = extractAccountSuffix(parenMatch[2]);
        return { broker, suffix: broker === DEFAULT_ACCOUNT ? '' : suffix };
    }

    const tailWordMatch = raw.match(/^(.+?)\s*尾号[:：]?\s*([A-Za-z0-9*\-]{2,12})$/);
    if (tailWordMatch) {
        const broker = tailWordMatch[1].trim() || DEFAULT_ACCOUNT;
        const suffix = extractAccountSuffix(tailWordMatch[2]);
        return { broker, suffix: broker === DEFAULT_ACCOUNT ? '' : suffix };
    }

    const sepNumMatch = raw.match(/^(.+?)[\s\-_]+([*A-Za-z]{0,4}\d{3,8})$/);
    if (sepNumMatch) {
        const broker = sepNumMatch[1].trim() || DEFAULT_ACCOUNT;
        const suffix = extractAccountSuffix(sepNumMatch[2]);
        return { broker, suffix: broker === DEFAULT_ACCOUNT ? '' : suffix };
    }

    return { broker: raw, suffix: '' };
}

/**
 * @brief 按统一格式拼接标准账户名称（如 “IBKR(3883)”、“东吴证券(1234)”）
 * @param {string|null|undefined} broker 券商或平台名称（允许自带尾号）
 * @param {string|null|undefined} [suffix=''] 客户号/账号尾号（传入时优先生效）
 * @return {string} 标准化后的账户名称
 */
export function formatAccountName(broker, suffix = '') {
    const parsed = parseAccountLabel(broker);
    const cleanBroker = parsed.broker;
    if (!cleanBroker || cleanBroker === DEFAULT_ACCOUNT) {
        return DEFAULT_ACCOUNT;
    }
    const cleanSuffix = extractAccountSuffix(suffix) || parsed.suffix;
    return cleanSuffix ? `${cleanBroker}(${cleanSuffix})` : cleanBroker;
}

/**
 * @brief 规范化所属账户名称（自动标准化尾号格式为 “券商名(尾号)”）
 * @param {string} account 原始账户名称
 * @param {string} [suffix=''] 可选账号尾号
 * @return {string} 标准化后的账户名，空值回退为“默认账户”
 */
export function normalizeAccountName(account, suffix = '') {
    return formatAccountName(account, suffix);
}

/**
 * @brief 判断账户是否属于 IBKR 盈透证券账户（兼容 “IBKR” 与 “IBKR(3883)”）
 * @param {string|null|undefined} account 账户名称
 * @return {boolean} 是否为 IBKR 账户
 */
export function isIbkrAccount(account) {
    return parseAccountLabel(account).broker.toUpperCase() === 'IBKR';
}

/**
 * @brief 结合云端现有持仓自动解析无尾号账户（当同券商有且仅有唯一带尾号子账户时自动归并）
 * @param {string|null|undefined} account 原始或无尾号账户名称
 * @param {Array<Object>} [existingAssets=[]] 当前云端全部持仓
 * @return {string} 解析后的标准账户名称
 */
export function resolveTargetAccountAgainstExisting(account, existingAssets = []) {
    const normalized = normalizeAccountName(account);
    const { broker, suffix } = parseAccountLabel(normalized);
    if (suffix || !broker || broker === DEFAULT_ACCOUNT || !Array.isArray(existingAssets)) {
        return normalized;
    }

    const brokerSuffixes = new Set();
    for (const asset of existingAssets) {
        const parsed = parseAccountLabel(asset?.account);
        if (parsed.broker === broker && parsed.suffix) {
            brokerSuffixes.add(parsed.suffix);
        }
    }

    if (brokerSuffixes.size === 1) {
        const [onlySuffix] = brokerSuffixes;
        return formatAccountName(broker, onlySuffix);
    }
    return normalized;
}

/**
 * @brief 规范化用于匹配 Diff 的证券代码
 * @param {string|null} symbol 原始股票代码
 * @param {string} market 所属市场
 * @return {string|null} 统一格式的匹配代码
 */
export function normalizeSymbolKey(symbol, market = '') {
    if (!symbol) return null;
    const raw = String(symbol).trim().toUpperCase();
    if (!raw) return null;

    if (market === '港股' || /^\d{1,5}\.HK$/.test(raw)) {
        const digits = raw.replace(/\.HK$/i, '').replace(/\D/g, '');
        return digits ? `${digits.padStart(5, '0')}.HK` : raw;
    }

    if (market === 'A股' || /^\d{6}(\.(SS|SZ|SH|SHH|SHZ))?$/.test(raw)) {
        const digits = raw.slice(0, 6);
        if (/^\d{6}$/.test(digits)) {
            if (raw.endsWith('.SZ') || raw.endsWith('.SHZ')) return `${digits}.SZ`;
            if (raw.endsWith('.SS') || raw.endsWith('.SH') || raw.endsWith('.SHH')) return `${digits}.SS`;
            return (digits.startsWith('5') || digits.startsWith('6')) ? `${digits}.SS` : `${digits}.SZ`;
        }
    }

    return raw.replace(/\.(US|OQ|N)$/i, '');
}

/**
 * @brief 生成同一账户内资产的唯一匹配键
 * @details 对无代码现金资产剥离前导券商前缀，使无尾号旧现金升级带尾号时可原地匹配
 * @param {Object} item 资产对象
 * @return {string} 唯一匹配键
 */
export function buildAssetMatchKey(item) {
    const market = normalizeMarketCategory(item.market || '美股');
    const symKey = normalizeSymbolKey(item.symbol, market);
    if (symKey) {
        return `SYM:${symKey}`;
    }

    let nameKey = String(item.name || '').trim().toLowerCase();
    if (market === CASH_EQUIVALENT_MARKET) {
        const accRaw = String(item.account || '').trim();
        const accBroker = parseAccountLabel(accRaw).broker;
        const prefixes = [accRaw, accBroker]
            .filter(p => p && p !== DEFAULT_ACCOUNT)
            .sort((a, b) => b.length - a.length);
        for (const prefix of prefixes) {
            const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const stripped = nameKey.replace(
                new RegExp(`^${escaped}(?:\\s*[(（][^()（）]*[)）])?[\\s·:：\\-]*`, 'i'),
                ''
            ).trim();
            if (stripped && stripped !== nameKey && /(现金|cash)$/i.test(stripped)) {
                nameKey = stripped;
                break;
            }
        }
    }

    return `NAME:${market}::${nameKey}`;
}

/**
 * @brief 解码常见 XML 实体字符
 * @param {string} text XML 文本
 * @return {string} 解码后的文本
 */
function decodeXmlEntities(text) {
    return String(text || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

/**
 * @brief 解析 XML 标签属性字典
 * @param {string} attrString 标签属性片段
 * @return {Object<string, string>} 属性键值对象
 */
function parseXmlAttributes(attrString) {
    const attrs = {};
    const regex = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let match;
    while ((match = regex.exec(attrString)) !== null) {
        attrs[match[1]] = decodeXmlEntities(match[2]);
    }
    return attrs;
}

/**
 * @brief 解析 IBKR Flex Query 返回的 XML 报表为标准资产列表
 * @details 自动提取 FlexStatement accountId 后 4 位拼装为 IBKR(尾号)，并合并 OpenPosition 与 CashReportCurrency
 * @param {string} xmlText IBKR Flex XML 原文
 * @param {string} [account='IBKR'] 目标所属账户
 * @return {Array<Object>} 标准化待同步资产列表
 */
export function parseIbkrFlexXml(xmlText, account = 'IBKR') {
    const items = [];
    const text = String(xmlText || '');

    const stmtAttrMatch = text.match(/<FlexStatement\b([^>]*)>/i);
    const stmtAttrs = stmtAttrMatch ? parseXmlAttributes(stmtAttrMatch[1]) : {};
    const fallbackAcctMatch = text.match(/\baccountId\s*=\s*"([^"]+)"/i);
    const xmlAccountId = stmtAttrs.accountId || fallbackAcctMatch?.[1] || '';
    const parsedInputAcc = parseAccountLabel(account);
    const resolvedBroker = parsedInputAcc.broker === DEFAULT_ACCOUNT ? 'IBKR' : parsedInputAcc.broker;
    const targetAccount = parsedInputAcc.suffix
        ? normalizeAccountName(account)
        : formatAccountName(resolvedBroker, extractAccountSuffix(xmlAccountId));

    // 1. 解析持仓明细 <OpenPosition ... />
    const posRegex = /<OpenPosition\b([^>]*?)\/?>/gi;
    let posMatch;
    while ((posMatch = posRegex.exec(text)) !== null) {
        const attrs = parseXmlAttributes(posMatch[1]);
        const quantity = parseFloat(attrs.position);
        if (!Number.isFinite(quantity) || Math.abs(quantity) < 1e-8) {
            continue;
        }

        const assetCategory = (attrs.assetCategory || '').toUpperCase();
        if (assetCategory === 'CASH') {
            continue;
        }

        const rawCurrency = (attrs.currency || 'USD').toUpperCase();
        const exchange = (attrs.listingExchange || '').toUpperCase();
        const rawSymbol = String(attrs.symbol || '').trim();
        const description = String(attrs.description || rawSymbol).trim();
        const markPrice = parseFloat(attrs.markPrice) || parseFloat(attrs.closePrice) || 0;

        let market = '美股';
        let currency = 'USD';
        let symbol = rawSymbol.replace(/\s+/g, '.').toUpperCase();

        if (rawCurrency === 'HKD' || exchange === 'SEHK') {
            market = '港股';
            currency = 'HKD';
            const digits = rawSymbol.replace(/\.HK$/i, '').replace(/\D/g, '');
            symbol = digits ? `${digits.padStart(5, '0')}.HK` : symbol;
        } else if (rawCurrency === 'CNH' || rawCurrency === 'CNY' || exchange === 'SEHKNTL' || exchange === 'SEHKSZSE') {
            market = 'A股';
            currency = 'CNY';
            const digits = rawSymbol.replace(/\D/g, '');
            if (digits.length === 6) {
                symbol = digits.startsWith('6') ? `${digits}.SS` : `${digits}.SZ`;
            }
        } else {
            market = '美股';
            currency = rawCurrency === 'HKD' || rawCurrency === 'CNY' ? rawCurrency : 'USD';
            symbol = symbol.replace(/\.US$/i, '');
        }

        let type = '股票';
        if (assetCategory === 'OPT') type = '期权';
        else if (assetCategory === 'FUND' || assetCategory === 'ETF') type = '基金';
        else if (assetCategory === 'BOND') {
            market = CASH_EQUIVALENT_MARKET;
            type = '债券';
        }

        if (isBondCashEtfSymbol(symbol)) {
            market = CASH_EQUIVALENT_MARKET;
            type = '现金等价物';
        }

        const rawCostPrice = parseFloat(attrs.costBasisPrice);
        const rawUnrealizedPnl = parseFloat(attrs.fifoPnlUnrealized);

        items.push({
            name: symbol && description !== symbol ? `${symbol} - ${description}` : (description || symbol),
            symbol: symbol || null,
            market,
            currency,
            quantity: Math.round(quantity * 10000) / 10000,
            price: Math.round(markPrice * 10000) / 10000,
            type,
            account: targetAccount,
            source: 'ibkr',
            ...(Number.isFinite(rawCostPrice) && rawCostPrice > 0
                ? { costPrice: Math.round(rawCostPrice * 10000) / 10000 }
                : {}),
            ...(Number.isFinite(rawUnrealizedPnl)
                ? { unrealizedPnl: Math.round(rawUnrealizedPnl * 100) / 100 }
                : {})
        });
    }

    // 2. 解析多币种现金余额 <CashReportCurrency ... />
    const cashRegex = /<CashReportCurrency\b([^>]*?)\/?>/gi;
    let cashMatch;
    while ((cashMatch = cashRegex.exec(text)) !== null) {
        const attrs = parseXmlAttributes(cashMatch[1]);
        const rawCurr = (attrs.currency || '').toUpperCase();
        if (!rawCurr || rawCurr === 'BASE_SUMMARY') {
            continue;
        }

        const endingCash = parseFloat(attrs.endingCash ?? attrs.endingSettledCash);
        if (!Number.isFinite(endingCash) || Math.abs(endingCash) <= 0.01) {
            continue;
        }

        const currency = rawCurr === 'CNH' ? 'CNY' : (['USD', 'HKD', 'CNY'].includes(rawCurr) ? rawCurr : 'USD');
        items.push({
            name: `${targetAccount} ${rawCurr}现金`,
            symbol: null,
            market: CASH_EQUIVALENT_MARKET,
            currency,
            quantity: Math.round(endingCash * 100) / 100,
            price: 1,
            type: '现金',
            account: targetAccount,
            source: 'ibkr'
        });
    }

    return mergeIncomingItems(items, targetAccount);
}

/**
 * @brief 诊断 IBKR Flex XML 是否缺少必要区段或字段，并返回具体中文修复建议
 * @param {string} xmlText IBKR Flex XML 原文
 * @return {{ openPositionCount: number, cashReportCount: number, missingPositionField: boolean, missingMarkPriceField: boolean, message: string }} 诊断报告
 */
export function diagnoseIbkrFlexXml(xmlText) {
    const text = String(xmlText || '');
    const posMatches = [...text.matchAll(/<OpenPosition\b([^>]*?)\/?>/gi)];
    const cashMatches = [...text.matchAll(/<CashReportCurrency\b([^>]*?)\/?>/gi)];

    let missingPositionField = false;
    let missingMarkPriceField = false;

    if (posMatches.length > 0) {
        const firstAttrs = parseXmlAttributes(posMatches[0][1]);
        missingPositionField = firstAttrs.position === undefined;
        missingMarkPriceField = firstAttrs.markPrice === undefined && firstAttrs.closePrice === undefined;
    }

    const tips = [];
    if (posMatches.length === 0) {
        tips.push('未包含「未平仓仓位 (Open Positions)」区段');
    } else {
        if (missingPositionField) tips.push('「未平仓仓位」缺少数量字段（Position / Quantity）');
        if (missingMarkPriceField) tips.push('「未平仓仓位」缺少盯市价格字段（Mark Price）');
    }
    if (cashMatches.length === 0) {
        tips.push('未包含「现金报告 (Cash Report)」区段');
    }

    const message = posMatches.length > 0
        ? `已拉取 IBKR 报表（识别到 ${posMatches.length} 条持仓标签），但因字段缺失无法导入：${tips.join('；')}。请在 IBKR 查询编辑中补勾对应字段后保存重试。`
        : `已拉取 IBKR 报表，但未检测到持仓或现金数据：${tips.join('；')}。`;

    return {
        openPositionCount: posMatches.length,
        cashReportCount: cashMatches.length,
        missingPositionField,
        missingMarkPriceField,
        message
    };
}

/**
 * @brief 零 Key 快速文本/表格持仓解析器
 * @details 支持逗号、制表符或空格分隔的多行持仓（如“AAPL 100 225.5”、“00700.HK 腾讯控股 500 400”、“招行现金 50000”）
 * @param {string} text 多行持仓文本
 * @param {string} [account='默认账户'] 目标所属账户
 * @return {Array<Object>} 解析后的标准化资产列表
 */
export function parseQuickHoldingsText(text, account = DEFAULT_ACCOUNT) {
    const targetAccount = normalizeAccountName(account);
    const lines = String(text || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const items = [];

    for (const line of lines) {
        if (/^(代码|名称|股票|资产|symbol|name|ticker)/i.test(line)) {
            continue;
        }

        const tokens = /[,\t]/.test(line)
            ? line.split(/[,\t]+/).map(t => t.trim()).filter(Boolean)
            : line.split(/\s+/).filter(Boolean);

        if (tokens.length < 2) continue;

        let symbol = null;
        let market = null;
        let currency = null;
        const nameTokens = [];
        const numericTokens = [];

        for (const token of tokens) {
            if (/%$/.test(token)) continue;
            const cleanedNum = token.replace(/,/g, '');
            if (/^-?\d+(\.\d+)?$/.test(cleanedNum) && !/^\d{6}$/.test(cleanedNum) && !/^\d{5}$/.test(cleanedNum)) {
                numericTokens.push(parseFloat(cleanedNum));
                continue;
            }

            if (!symbol && /^\d{6}(\.(SS|SZ|SH|SHH|SHZ))?$/i.test(token)) {
                const digits = token.slice(0, 6);
                market = 'A股';
                currency = 'CNY';
                symbol = normalizeSymbolKey(token, 'A股');
                if (digits !== token) nameTokens.push(digits);
                continue;
            }

            if (!symbol && /^\d{4,5}\.HK$/i.test(token)) {
                market = '港股';
                currency = 'HKD';
                symbol = normalizeSymbolKey(token, '港股');
                continue;
            }

            if (!symbol && /^[A-Za-z][A-Za-z0-9.\-]{0,6}$/.test(token) && !/^(CNY|USD|HKD|RMB)$/i.test(token)) {
                market = '美股';
                currency = 'USD';
                symbol = normalizeSymbolKey(token, '美股');
                continue;
            }

            if (/^(CNY|RMB|人民币)$/i.test(token)) {
                currency = 'CNY';
                continue;
            }
            if (/^(USD|美元)$/i.test(token)) {
                currency = 'USD';
                continue;
            }
            if (/^(HKD|港币)$/i.test(token)) {
                currency = 'HKD';
                continue;
            }

            // 如果是形如 600519 或 00700 但后面已经有数量，可能是数字型股票代码，否则当作数量
            if (/^\d{5,6}$/.test(cleanedNum) && !symbol && tokens.length >= 3) {
                if (cleanedNum.length === 6) {
                    market = 'A股';
                    currency = 'CNY';
                    symbol = normalizeSymbolKey(cleanedNum, 'A股');
                } else {
                    market = '港股';
                    currency = 'HKD';
                    symbol = `${cleanedNum}.HK`;
                }
                continue;
            }

            if (/^-?\d+(\.\d+)?$/.test(cleanedNum)) {
                numericTokens.push(parseFloat(cleanedNum));
            } else {
                nameTokens.push(token);
            }
        }

        if (numericTokens.length === 0) continue;

        const quantity = numericTokens[0];
        if (!Number.isFinite(quantity) || quantity <= 0) continue;

        const rawName = nameTokens.join(' ').trim();
        const isCash = !symbol && (/现金|活期|余额|存款|cash/i.test(rawName) || numericTokens.length === 1);
        const isBond = !symbol && /国债|债|bond/i.test(rawName);

        const isBondCashEtf = isBondCashEtfSymbol(symbol);
        let type = '股票';
        if (isBondCashEtf) {
            market = CASH_EQUIVALENT_MARKET;
            currency = currency || (/\.(SS|SZ)$/i.test(symbol || '') ? 'CNY' : 'USD');
            type = '现金等价物';
        } else if (isBond) {
            market = CASH_EQUIVALENT_MARKET;
            currency = currency || 'CNY';
            type = '债券';
        } else if (isCash) {
            market = CASH_EQUIVALENT_MARKET;
            currency = currency || 'CNY';
            type = '现金';
        } else {
            market = market || '美股';
            currency = currency || (market === 'A股' ? 'CNY' : (market === '港股' ? 'HKD' : 'USD'));
        }

        const price = numericTokens.length >= 2
            ? numericTokens[1]
            : (!isBondCashEtf && market === CASH_EQUIVALENT_MARKET ? 1 : 0);

        const displayName = rawName
            ? (symbol && !rawName.toUpperCase().includes(symbol) ? `${symbol} - ${rawName}` : rawName)
            : (symbol || `${targetAccount} 资产`);

        items.push({
            name: displayName,
            symbol,
            market,
            currency,
            quantity,
            price: Number.isFinite(price) ? price : 0,
            type,
            account: targetAccount
        });
    }

    return mergeIncomingItems(items, targetAccount);
}

/**
 * @brief 合并同一批待导入列表中相同标的的持仓数量
 * @param {Array<Object>} items 原始待导入条目
 * @param {string} [targetAccount=DEFAULT_ACCOUNT] 目标所属账户（回退账户）
 * @param {boolean} [preserveItemAccount=false] 是否保留条目自带的 account 字段并按账户隔离去重
 * @return {Array<Object>} 合并去重后的标准化条目
 */
export function mergeIncomingItems(items = [], targetAccount = DEFAULT_ACCOUNT, preserveItemAccount = false) {
    const fallbackAccount = normalizeAccountName(targetAccount);
    const mergedMap = new Map();

    for (const raw of items) {
        if (!raw) continue;
        const account = preserveItemAccount
            ? normalizeAccountName(raw.account || fallbackAccount)
            : fallbackAccount;
        const initialMarket = raw.market || '美股';
        const symbol = normalizeSymbolKey(raw.symbol, initialMarket);
        const isBondCashEtf = isBondCashEtfSymbol(symbol);
        const market = isBondCashEtf || isCashEquivalentMarket(initialMarket)
            ? CASH_EQUIVALENT_MARKET
            : initialMarket;
        const defaultCurrency = /\.(SS|SZ)$/i.test(symbol || '') || market === 'A股'
            ? 'CNY'
            : (market === '港股' ? 'HKD' : 'USD');
        const currency = raw.currency || defaultCurrency;
        const quantity = Number(raw.quantity) || 0;
        const price = Number(raw.price) || 0;
        // 无代码现金允许负余额（如 IBKR 融资欠款），非现金或带代码资产要求数量 > 0
        const allowNegativeCash = market === CASH_EQUIVALENT_MARKET && !symbol;
        if (allowNegativeCash ? Math.abs(quantity) <= 0.01 : quantity <= 0) continue;

        const rawCostPrice = Number(raw.costPrice);
        const rawUnrealizedPnl = Number(raw.unrealizedPnl);
        const resolvedType = isBondCashEtf
            ? '现金等价物'
            : (market === CASH_EQUIVALENT_MARKET
                ? (raw.type === '短债ETF' ? '现金等价物' : (raw.type || (initialMarket === '国债' ? '债券' : '现金')))
                : (raw.type || '股票'));

        let resolvedName = String(raw.name || symbol || '未命名资产').trim();
        if (!symbol && market === CASH_EQUIVALENT_MARKET) {
            const { broker: accBroker, suffix: accSuffix } = parseAccountLabel(account);
            if (accSuffix && accBroker !== DEFAULT_ACCOUNT && resolvedName.startsWith(accBroker) && !resolvedName.startsWith(account)) {
                const afterBroker = resolvedName.slice(accBroker.length);
                if (!afterBroker || /^[\s·:：\-]/.test(afterBroker)) {
                    resolvedName = `${account}${afterBroker}`;
                }
            }
        }

        const normalized = {
            name: resolvedName,
            symbol,
            market,
            currency,
            quantity: Math.round(quantity * 10000) / 10000,
            price: Math.round(price * 10000) / 10000,
            type: resolvedType,
            account,
            ...(raw.source ? { source: raw.source } : {}),
            ...(Number.isFinite(rawCostPrice) && rawCostPrice > 0
                ? { costPrice: Math.round(rawCostPrice * 10000) / 10000 }
                : {}),
            ...(Number.isFinite(rawUnrealizedPnl)
                ? { unrealizedPnl: Math.round(rawUnrealizedPnl * 100) / 100 }
                : {})
        };

        const key = `${account}::${buildAssetMatchKey(normalized)}`;
        if (!mergedMap.has(key)) {
            mergedMap.set(key, normalized);
        } else {
            const existing = mergedMap.get(key);
            existing.quantity = Math.round((existing.quantity + normalized.quantity) * 10000) / 10000;
            if (normalized.price > 0) existing.price = normalized.price;
            if (normalized.name.length > existing.name.length) existing.name = normalized.name;
        }
    }

    return Array.from(mergedMap.values());
}

/**
 * @brief 按指定所属账户计算新旧持仓 Diff（严格隔离其余账户）
 * @param {Array<Object>} existingAssets 当前云端全部持仓
 * @param {Array<Object>} incomingItems 新解析出的目标账户持仓
 * @param {string} account 目标所属账户名称
 * @return {{ account: string, added: Array, updated: Array, unchanged: Array, removed: Array }} Diff 对比结果
 */
export function computeAccountDiff(existingAssets = [], incomingItems = [], account = DEFAULT_ACCOUNT) {
    const targetAccount = resolveTargetAccountAgainstExisting(account, existingAssets);
    const { broker: targetBroker, suffix: targetSuffix } = parseAccountLabel(targetAccount);
    const otherSuffixedExists = Boolean(targetSuffix) && existingAssets.some(asset => {
        const parsed = parseAccountLabel(asset.account);
        return parsed.broker === targetBroker && parsed.suffix && parsed.suffix !== targetSuffix;
    });
    // 当目标账户带尾号且云端不存在同券商其他尾号子账户时，平滑原地升级并归并无尾号旧账户记录
    const scopedExisting = existingAssets
        .filter(asset => {
            const norm = normalizeAccountName(asset.account);
            if (norm === targetAccount) return true;
            return Boolean(targetSuffix) && !otherSuffixedExists && norm === targetBroker;
        })
        .sort((a, b) => {
            const aExact = normalizeAccountName(a.account) === targetAccount ? 0 : 1;
            const bExact = normalizeAccountName(b.account) === targetAccount ? 0 : 1;
            return aExact - bExact;
        });
    const mergedIncoming = mergeIncomingItems(incomingItems, targetAccount);

    const existingMap = new Map();
    const duplicateScopedAssets = [];
    for (const asset of scopedExisting) {
        const key = buildAssetMatchKey(asset);
        if (!existingMap.has(key)) {
            existingMap.set(key, asset);
        } else {
            duplicateScopedAssets.push(asset);
        }
    }

    // 当同步任意具名账户时，平滑接管此前录入在“默认账户”中的同代码历史持仓，避免重复
    const defaultAccountBySymMap = new Map();
    if (targetAccount !== DEFAULT_ACCOUNT) {
        for (const asset of existingAssets) {
            if (normalizeAccountName(asset.account) === DEFAULT_ACCOUNT && asset.symbol) {
                const symKey = buildAssetMatchKey(asset);
                if (!defaultAccountBySymMap.has(symKey)) {
                    defaultAccountBySymMap.set(symKey, asset);
                }
            }
        }
    }

    const added = [];
    const updated = [];
    const unchanged = [];
    const matchedKeys = new Set();
    const migratedIds = new Set();
    const incomingKeys = new Set(mergedIncoming.map(buildAssetMatchKey));

    for (const incoming of mergedIncoming) {
        const key = buildAssetMatchKey(incoming);
        let oldAsset = existingMap.get(key);
        let migratedFromDefault = false;

        if (!oldAsset && targetAccount !== DEFAULT_ACCOUNT && incoming.symbol) {
            const defaultCandidate = defaultAccountBySymMap.get(key);
            if (defaultCandidate) {
                oldAsset = defaultCandidate;
                migratedFromDefault = true;
            }
        }

        if (!oldAsset) {
            added.push(incoming);
            continue;
        }

        if (migratedFromDefault) {
            migratedIds.add(oldAsset.id);
        } else {
            matchedKeys.add(key);
        }
        const qtyChanged = Math.abs((Number(oldAsset.quantity) || 0) - incoming.quantity) > 0.0001;
        const priceChanged = incoming.price > 0 && Math.abs((Number(oldAsset.price) || 0) - incoming.price) > 0.001;
        const nameChanged = String(oldAsset.name || '').trim() !== incoming.name;
        const marketChanged = (oldAsset.market || '') !== incoming.market;
        const typeChanged = (oldAsset.type || '') !== incoming.type;
        const accountChanged = normalizeAccountName(oldAsset.account) !== targetAccount;

        const nextPayload = {
            ...incoming,
            price: incoming.price > 0 ? incoming.price : (Number(oldAsset.price) || 0)
        };

        if (migratedFromDefault || accountChanged || qtyChanged || priceChanged || nameChanged || marketChanged || typeChanged) {
            updated.push({ existing: oldAsset, incoming: nextPayload });
        } else {
            unchanged.push({ existing: oldAsset, incoming: nextPayload });
        }
    }

    const duplicateMatched = duplicateScopedAssets.filter(asset => matchedKeys.has(buildAssetMatchKey(asset)));
    const unmatchedScoped = scopedExisting.filter(asset => !matchedKeys.has(buildAssetMatchKey(asset)));
    const removed = Array.from(new Map([...unmatchedScoped, ...duplicateMatched].map(a => [a.id, a])).values());

    // 美股持仓全部以 IBKR 为准：同步 IBKR 时一并清理“默认账户”中已清仓的旧美股记录
    if (isIbkrAccount(targetAccount)) {
        for (const asset of existingAssets) {
            if (
                normalizeAccountName(asset.account) === DEFAULT_ACCOUNT
                && asset.market === '美股'
                && !migratedIds.has(asset.id)
                && !incomingKeys.has(buildAssetMatchKey(asset))
            ) {
                removed.push(asset);
            }
        }
    }

    return {
        account: targetAccount,
        added,
        updated,
        unchanged,
        removed
    };
}

/**
 * @brief 按多账户批量计算 Diff（每个账户互不干扰，避免同批次跨账户重复迁移默认账户记录）
 * @param {Array<Object>} existingAssets 当前云端全部持仓
 * @param {Array<Object>} incomingItems 待同步持仓列表（可混合多个 account）
 * @param {string} [fallbackAccount=DEFAULT_ACCOUNT] 当条目缺少 account 时的回退账户
 * @return {Array<Object>} 按账户拆分后的 Diff 对象数组
 */
export function computeMultiAccountDiffs(existingAssets = [], incomingItems = [], fallbackAccount = DEFAULT_ACCOUNT) {
    const grouped = new Map();
    for (const item of incomingItems) {
        const rawAcc = item?.account || fallbackAccount;
        const acc = resolveTargetAccountAgainstExisting(rawAcc, existingAssets);
        if (!grouped.has(acc)) {
            grouped.set(acc, []);
        }
        grouped.get(acc).push({ ...item, account: acc });
    }

    let workingExisting = [...existingAssets];
    const diffs = [];

    for (const [acc, items] of grouped.entries()) {
        const diff = computeAccountDiff(workingExisting, items, acc);
        diffs.push(diff);

        // 移除本账户已迁移的默认账户资产 ID，防止同批次下一个账户重复匹配
        const migratedIds = new Set(
            diff.updated
                .filter(u => normalizeAccountName(u.existing?.account) === DEFAULT_ACCOUNT)
                .map(u => u.existing.id)
        );
        if (migratedIds.size > 0) {
            workingExisting = workingExisting.filter(a => !migratedIds.has(a.id));
        }
    }

    return diffs;
}

/**
 * @brief 从资产名称中剥离前导代码（如 "600660.SS - 福耀玻璃" -> "福耀玻璃"）
 * @param {string} name 原始资产名称
 * @return {string} 纯净中文/英文名称
 */
function stripSymbolPrefixFromName(name) {
    return String(name || '')
        .replace(/^\s*(?:\d{6}(?:\.(?:SS|SZ|SH|SHH|SHZ))?|\d{4,5}\.HK|[A-Za-z][A-Za-z0-9.\-]{0,8})\s*[-–—]\s*/i, '')
        .trim();
}

/**
 * @brief 判断候选条目是否为标准可匹配正股代码
 * @param {string|null} symbol 代码字符串
 * @param {string} market 所属市场
 * @return {boolean} 是否有效
 */
function isStandardStockSymbol(symbol, market) {
    if (!symbol) return false;
    const raw = String(symbol).trim().toUpperCase();
    if (market === 'A股') return /^\d{6}\.(SS|SZ)$/.test(raw);
    if (market === '港股') return /^\d{5}\.HK$/.test(raw);
    if (market === '美股') return /^[A-Z][A-Z0-9.\-]{0,7}$/.test(raw);
    return false;
}

/**
 * @brief 从搜索候选中挑选最匹配目标持仓的正股标的
 * @param {Array<Object>} candidates 搜索接口返回的候选列表
 * @param {string} cleanName 剥离代码后的股票名称
 * @param {string} preferredMarket 期望市场
 * @return {Object|null} 最佳匹配候选或 null
 */
function pickBestStockCandidate(candidates = [], cleanName = '', preferredMarket = '') {
    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const targetLower = cleanName.trim().toLowerCase();
    const nonWarrant = candidates.filter(c => !/(购|沽|牛|熊|涡轮|权证)/.test(String(c.name || '')));
    const pool = nonWarrant.length > 0 ? nonWarrant : candidates;

    const exactSameMarket = pool.find(
        c => String(c.name || '').trim().toLowerCase() === targetLower && c.market === preferredMarket
    );
    if (exactSameMarket) return exactSameMarket;

    const exactAnyMarket = pool.find(
        c => String(c.name || '').trim().toLowerCase() === targetLower
    );
    if (exactAnyMarket) return exactAnyMarket;

    const sameMarket = pool.find(c => c.market === preferredMarket);
    if (sameMarket) return sameMarket;

    return pool[0];
}

/**
 * @brief 利用行情搜索接口为 AI 识别出的股票补全标准证券代码与市场/币种
 * @param {Array<Object>} items 初步解析出的持仓列表
 * @param {Function} [searchFn=searchStocks] 股票搜索函数（可注入测试替身）
 * @return {Promise<Array<Object>>} 补全代码后的持仓列表
 */
export async function enrichHoldingsWithStockApi(items = [], searchFn = searchStocks) {
    const enriched = [];

    for (const item of items) {
        if (!item || isCashEquivalentMarket(item.market) || item.type === '现金' || item.type === '债券') {
            enriched.push(item);
            continue;
        }

        const cleanName = stripSymbolPrefixFromName(item.name) || String(item.name || '').trim();
        let nextSymbol = normalizeSymbolKey(item.symbol, item.market);
        let nextMarket = item.market;
        let nextCurrency = item.currency;

        if (!isStandardStockSymbol(nextSymbol, nextMarket) && cleanName) {
            try {
                const candidates = await searchFn(cleanName);
                const preferredMarket = nextCurrency === 'HKD' ? '港股' : (nextCurrency === 'USD' ? '美股' : nextMarket);
                const best = pickBestStockCandidate(candidates, cleanName, preferredMarket);
                if (best && best.symbol) {
                    nextMarket = best.market || nextMarket;
                    nextCurrency = best.currency || nextCurrency;
                    nextSymbol = normalizeSymbolKey(best.symbol, nextMarket);
                }
            } catch (err) {
                console.warn(`[StockEnrich] 搜索 ${cleanName} 失败:`, err?.message || err);
            }
        }

        let nextType = item.type;
        if (isBondCashEtfSymbol(nextSymbol)) {
            nextMarket = CASH_EQUIVALENT_MARKET;
            nextType = '现金等价物';
        } else if (isCashEquivalentMarket(nextMarket)) {
            nextMarket = CASH_EQUIVALENT_MARKET;
            nextType = nextType || '现金';
        }

        const displayName = nextSymbol
            ? (cleanName && !cleanName.toUpperCase().includes(nextSymbol) ? `${nextSymbol} - ${cleanName}` : (cleanName || nextSymbol))
            : item.name;

        enriched.push({
            ...item,
            symbol: nextSymbol,
            market: nextMarket,
            currency: nextCurrency,
            type: nextType,
            name: displayName
        });
    }

    return enriched;
}

/**
 * @brief 将上传或粘贴的图片文件压缩为 Base64 JPEG（优先使用 createImageBitmap 自动处理手机 EXIF 方向）
 * @param {File|Blob} file 图片文件对象
 * @return {Promise<{ mimeType: string, data: string }>} Base64 图像载荷
 */
async function compressImageToBase64(file) {
    const maxSide = 1600;
    const renderCanvasToBase64 = (source, rawWidth, rawHeight) => {
        let width = rawWidth;
        let height = rawHeight;
        if (width > maxSide || height > maxSide) {
            const ratio = Math.min(maxSide / width, maxSide / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = dataUrl.split(',')[1] || '';
        if (!base64) {
            throw new Error('图片编码失败，请重试或换一张截图');
        }
        return { mimeType: 'image/jpeg', data: base64 };
    };

    if (typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(file);
            try {
                return renderCanvasToBase64(bitmap, bitmap.width, bitmap.height);
            } finally {
                bitmap.close?.();
            }
        } catch {
            // 部分浏览器对特定格式 createImageBitmap 失败时回退至 Image 加载
        }
    }

    return await new Promise((resolve, reject) => {
        const useObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
        const objectUrl = useObjectUrl ? URL.createObjectURL(file) : null;
        const img = new Image();

        const cleanup = () => {
            if (objectUrl && typeof URL.revokeObjectURL === 'function') {
                URL.revokeObjectURL(objectUrl);
            }
        };

        img.onload = () => {
            try {
                resolve(renderCanvasToBase64(img, img.naturalWidth || img.width, img.naturalHeight || img.height));
            } catch (err) {
                reject(err);
            } finally {
                cleanup();
            }
        };

        img.onerror = () => {
            cleanup();
            reject(new Error('无法解析该图片格式（若为苹果 HEIC 原图，请先截图或转为 JPG 后再上传）'));
        };

        if (objectUrl) {
            img.src = objectUrl;
        } else {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.onload = () => {
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        }
    });
}

/** @brief Gemini 视觉识别优先模型列表（优先使用官方常青别名与现役 3.x Flash 模型，遇 404/503/429 自动降级） */
export const GEMINI_VISION_MODELS = [
    'gemini-3-flash-preview',
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
    'gemini-3.8-flash'
];

/**
 * @brief 从 Gemini generateContent 响应中提取正文文本（自动过滤思维链 thought 分片）
 * @param {Object} result Gemini API 返回的 JSON 响应对象
 * @return {string} 过滤思考过程后的有效正文文本
 */
export function extractGeminiResponseText(result) {
    const parts = result?.candidates?.[0]?.content?.parts || [];
    const textParts = parts
        .filter(p => !p?.thought && typeof p?.text === 'string')
        .map(p => p.text)
        .join('\n')
        .trim();
    if (textParts) {
        return textParts;
    }
    return parts.find(p => typeof p?.text === 'string')?.text || '';
}

/**
 * @brief 当预设模型均返回 404 时，动态查询当前 Key 可用的在线 Flash 模型列表作自愈兜底
 * @param {string} apiKey 用户的 Gemini API Key
 * @param {Array<string>} [excludedModels=[]] 已尝试过的模型名称列表
 * @return {Promise<Array<string>>} 最多 2 个优先可用模型名称
 */
async function discoverAvailableFlashModels(apiKey, excludedModels = []) {
    try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(8000)
            : undefined;
        const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
        const resp = await fetch(listUrl, signal ? { signal } : undefined);
        if (!resp.ok) {
            return [];
        }
        const data = await resp.json();
        const excluded = new Set(excludedModels);
        const candidates = (data.models || [])
            .filter(m => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
            .map(m => String(m?.name || '').replace(/^models\//i, '').trim())
            .filter(name => (
                name
                && !excluded.has(name)
                && /^gemini-.*flash/i.test(name)
                && !/(tts|image|transcribe|computer-use|audio|robotics|omni)/i.test(name)
            ));

        candidates.sort((a, b) => {
            const aLatest = a.endsWith('-latest') ? 1 : 0;
            const bLatest = b.endsWith('-latest') ? 1 : 0;
            if (aLatest !== bLatest) return bLatest - aLatest;
            const aVer = parseFloat((a.match(/gemini-(\d+(?:\.\d+)?)/i) || [])[1] || '0');
            const bVer = parseFloat((b.match(/gemini-(\d+(?:\.\d+)?)/i) || [])[1] || '0');
            return bVer - aVer;
        });

        return candidates.slice(0, 2);
    } catch {
        return [];
    }
}

/**
 * @brief 解析 Gemini 接口 HTTP 错误为友好的中文提示
 * @param {number} status HTTP 状态码
 * @param {string} [errBody=''] 响应文本
 * @param {string} [model=''] 最后一次尝试的模型名称
 * @return {string} 中文错误说明
 */
function formatGeminiHttpError(status, errBody = '', model = '') {
    if (status === 402) {
        return 'Gemini API 预付额度已用尽 (HTTP 402)，请前往 https://ai.studio/projects 检查账单/充值或更换免费层 API Key。';
    }
    if (status === 404) {
        return `Gemini 目标模型当前不可用或已下线 (HTTP 404${model ? `: ${model}` : ''})，已尝试自动切换备用模型但仍失败。`;
    }
    if (status === 429) {
        return 'Gemini API 请求过于频繁触发限流 (HTTP 429)，请稍等几十秒后重试。';
    }
    if (status === 503) {
        return 'Google Gemini 服务当前临时高负载繁忙 (HTTP 503)，请稍等几秒后重试。';
    }
    if (status === 400 || status === 401 || status === 403) {
        return `Gemini API Key 无效或无权访问该模型 (HTTP ${status})，请检查 Key 是否正确。`;
    }
    return `Gemini 识别请求失败 (${status}): ${String(errBody).slice(0, 160)}`;
}

/**
 * @brief 尝试使用单个指定模型调用 Gemini 接口（直连优先，网络受阻时切换同源代理）
 * @param {string} apiKey 用户的 Gemini API Key
 * @param {string} model 模型名称
 * @param {Object} payload 请求体载荷
 * @param {{ canUseProxy: boolean, skipDirect: boolean }} options 通道控制选项
 * @return {Promise<{ ok: boolean, model: string, status: number, data?: Object, errBody?: string, directFailed?: boolean }>} 单次尝试结果
 */
async function attemptSingleGeminiModel(apiKey, model, payload, { canUseProxy, skipDirect }) {
    let directFailed = skipDirect;
    let failure = { ok: false, model, status: 0, errBody: '', directFailed };

    if (!skipDirect) {
        const directEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(25000)
                : undefined;
            const response = await fetch(directEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                ...(signal ? { signal } : {})
            });

            if (response.ok) {
                const data = await response.json();
                return { ok: true, model, status: response.status, data, directFailed: false };
            }

            const errBody = await response.text().catch(() => '');
            return { ok: false, model, status: response.status, errBody, directFailed: false };
        } catch (err) {
            directFailed = true;
            failure = { ok: false, model, status: 0, errBody: err?.message || 'network error', directFailed: true };
        }
    }

    // 直连网络失败或超时（如国内手机未开代理）时，自动切换同源云函数代理
    if (canUseProxy) {
        try {
            const proxySignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(30000)
                : undefined;
            const proxyResp = await fetch('/api/gemini/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ apiKey, model, payload }),
                ...(proxySignal ? { signal: proxySignal } : {})
            });
            if (proxyResp.ok) {
                const data = await proxyResp.json();
                return { ok: true, model, status: proxyResp.status, data, directFailed };
            }
            const errBody = await proxyResp.text().catch(() => '');
            return { ok: false, model, status: proxyResp.status, errBody, directFailed };
        } catch (proxyErr) {
            return { ok: false, model, status: 0, errBody: proxyErr?.message || 'proxy network error', directFailed };
        }
    }

    return failure;
}

/**
 * @brief 调用 Gemini generateContent 接口（按优先级尝试多模型并支持 404 时动态自愈拉取在线模型）
 * @param {string} apiKey 用户的 Gemini API Key
 * @param {Object} payload 请求体载荷
 * @return {Promise<{ ok: boolean, model: string, status: number, data?: Object, errBody?: string }>} 调用结果
 */
async function callGeminiGenerateContent(apiKey, payload) {
    let lastFailure = { ok: false, model: GEMINI_VISION_MODELS[0], status: 0, errBody: '' };
    const canUseProxy = typeof window !== 'undefined' && /^https?:/i.test(window.location?.protocol || '');
    let directNetworkFailed = false;
    const triedModels = [];

    for (const model of GEMINI_VISION_MODELS) {
        triedModels.push(model);
        const attempt = await attemptSingleGeminiModel(apiKey, model, payload, {
            canUseProxy,
            skipDirect: directNetworkFailed && canUseProxy
        });
        if (attempt.directFailed) {
            directNetworkFailed = true;
        }
        if (attempt.ok) {
            return { ok: true, model: attempt.model, status: attempt.status, data: attempt.data };
        }

        lastFailure = { ok: false, model: attempt.model, status: attempt.status, errBody: attempt.errBody };
        if (attempt.status !== 0 && ![404, 503, 429].includes(attempt.status)) {
            return lastFailure;
        }
    }

    // 若静态模型清单全部返回 404（模型迭代下线），自动查询最新在线 Flash 模型并重试
    if (lastFailure.status === 404 && !directNetworkFailed) {
        const dynamicModels = await discoverAvailableFlashModels(apiKey, triedModels);
        for (const model of dynamicModels) {
            const attempt = await attemptSingleGeminiModel(apiKey, model, payload, {
                canUseProxy,
                skipDirect: false
            });
            if (attempt.ok) {
                return { ok: true, model: attempt.model, status: attempt.status, data: attempt.data };
            }
            lastFailure = { ok: false, model: attempt.model, status: attempt.status, errBody: attempt.errBody };
            if (attempt.status !== 0 && ![404, 503, 429].includes(attempt.status)) {
                return lastFailure;
            }
        }
    }

    return lastFailure;
}

/**
 * @brief 测试 Gemini API Key 连通性与额度状态
 * @param {string} geminiApiKey 待检测的 API Key
 * @return {Promise<{ ok: boolean, message: string, status: number, model?: string }>} 连通性检测结果
 */
export async function testGeminiApiKey(geminiApiKey = '') {
    const apiKey = String(geminiApiKey || '').trim();
    if (!apiKey) {
        return { ok: false, status: 0, message: '请先输入 Google AI Studio API Key' };
    }

    const res = await callGeminiGenerateContent(apiKey, {
        contents: [{ parts: [{ text: 'Reply OK' }] }],
        generationConfig: { temperature: 0 }
    });

    if (res.ok) {
        return {
            ok: true,
            status: res.status,
            model: res.model,
            message: `API Key 连接正常，已接通 ${res.model}！`
        };
    }

    return {
        ok: false,
        status: res.status,
        model: res.model,
        message: formatGeminiHttpError(res.status, res.errBody, res.model)
    };
}

/**
 * @brief 调用 Gemini Vision API 从多张持仓截图中智能提取持仓列表（含自动识别账户与补全股票代码）
 * @param {Array<File|Blob>} files 截图文件数组
 * @param {string} [account=DEFAULT_ACCOUNT] 回退目标所属账户
 * @param {string} [geminiApiKey=''] 用户的 Gemini API Key
 * @param {Object} [options={}] 识别选项
 * @param {boolean} [options.autoDetectAccount=true] 是否自动采用截图顶部识别出的券商账户名
 * @param {boolean} [options.enrichSymbols=true] 是否通过行情接口自动补全标准股票代码
 * @return {Promise<Array<Object>>} 识别并标准化后的持仓列表
 */
export async function parseHoldingsFromImages(files = [], account = DEFAULT_ACCOUNT, geminiApiKey = '', options = {}) {
    const { autoDetectAccount = true, enrichSymbols = true } = options;

    if (!files || files.length === 0) {
        throw new Error('请先粘贴或选择至少一张持仓截图');
    }
    const apiKey = String(geminiApiKey || '').trim();
    if (!apiKey) {
        throw new Error('请先填写 Gemini API Key（可在 Google AI Studio 申请并保存到云端）');
    }

    const encodedImages = await Promise.all(Array.from(files).map(compressImageToBase64));

    const prompt = [
        '请识别以下券商或理财软件持仓截图中的所有资产记录（包括股票、ETF/基金、期权、可用现金余额、国债/货基），仅返回一个合法 JSON 数组，不要包含任何解释性文字。',
        '每张截图顶部可能显示不同券商名称（如“东吴证券”“平安证券”“东方财富”“同花顺”“富途”“长桥”“IBKR”“招商银行”等）及客户号/资金账号（常见脱敏形式如 88****1234 或末尾4位数字），请把每条记录所属券商填入 account，并把账号后 4 位填入 accountSuffix。',
        '针对国内同花顺/券商 App 持仓截图，请严格遵守以下提取规则：',
        '1. 「持仓/可用」列上方数字是持仓股数，下方数字是可卖股数：quantity 必须取上方持仓股数。',
        '2. 「成本/现价」列上方数字是成本价（可填 costPrice），下方数字是当前市价：price 必须取下方现价，不要把左侧人民币“市值”当成单价。',
        '3. 名称旁带“沪港”“深港”或现价带“HK$”的港股通标的：market 必须填 "港股"，currency 必须填 "HKD"，price 填港币现价纯数字（去掉 HK$）。',
        '4. 账户顶部的“可用”资金余额（非“总资产”，非“总市值”）：请提取为 1 条现金资产，name 填 "<账户名> CNY现金"（如 "东吴证券 CNY现金"），symbol 填 null，market 填 "现金及等价物"，currency 填 "CNY"，quantity 填可用金额数字，price 填 1，type 填 "现金"。注意“可用”和“可取”是同一笔钱的不同口径，只记录“可用”1 条，严禁重复提取！',
        '每个元素必须包含以下字段：',
        '- account: 识别出的券商/平台名（识别不到填 null）',
        '- accountSuffix: 截图顶部或账户栏显示的客户号/资金账号后 4 位数字（如 88****1234 提取 "1234"，无则填 null）',
        '- name: 资产名称（如“福耀玻璃”、“海康威视”、“古茗”、“东吴证券 CNY现金”）',
        '- symbol: 标准证券代码（A股6位如 600660.SS / 002415.SZ；港股5位如 01364.HK；美股大写如 AAPL；截图未显示代码或现金时填 null）',
        '- market: 仅限以下之一："A股"、"美股"、"港股"、"现金及等价物"（可用现金余额以及 SGOV/BIL/SHV/USFR/TFLO/BOXX/511880/511990 等超短期国债或货币基金 ETF 均归为 market: "现金及等价物"）',
        '- currency: 仅限以下之一："CNY"、"USD"、"HKD"',
        '- quantity: 持仓股数/份数（纯数字；现金余额填金额数字）',
        '- price: 当前单价/现价（纯数字；现金填 1）',
        '- costPrice: 成本价（纯数字，无则省略或填 null）',
        '- unrealizedPnl: 持仓盈亏（纯数字，无则省略或填 null）',
        '- type: 资产类型（纯现金填“现金”，短债/货基 ETF 填“现金等价物”，其余填“股票”或“基金”）',
        '请严格保证数字准确，忽略总资产、总市值、总盈亏、当日参考盈亏与表头汇总信息。'
    ].join('\n');

    const parts = [
        { text: prompt },
        ...encodedImages.map(img => ({
            inline_data: {
                mime_type: img.mimeType,
                data: img.data
            }
        }))
    ];

    const res = await callGeminiGenerateContent(apiKey, {
        contents: [{ parts }],
        generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
        }
    });

    if (!res.ok) {
        throw new Error(formatGeminiHttpError(res.status, res.errBody, res.model));
    }

    const result = res.data;
    const rawText = extractGeminiResponseText(result);
    const cleanedJson = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

    let parsed;
    try {
        parsed = JSON.parse(cleanedJson);
    } catch (e) {
        throw new Error('AI 返回格式无法解析为 JSON，请重试或换一张更清晰的截图');
    }

    if (!Array.isArray(parsed)) {
        throw new Error('AI 未能提取出持仓列表');
    }

    const fallbackAccount = normalizeAccountName(account);
    const { broker: fallbackBroker, suffix: fallbackSuffix } = parseAccountLabel(fallbackAccount);
    const prepared = parsed.map(item => {
        const detectedAcc = String(item?.account || '').trim();
        const detectedSuffix = extractAccountSuffix(item?.accountSuffix);
        const detectedParsed = detectedAcc ? parseAccountLabel(detectedAcc) : { broker: '', suffix: '' };
        let targetAcc;
        if (autoDetectAccount && detectedAcc && detectedAcc !== DEFAULT_ACCOUNT) {
            const inheritedSuffix = detectedSuffix || detectedParsed.suffix || (detectedParsed.broker === fallbackBroker ? fallbackSuffix : '');
            targetAcc = normalizeAccountName(detectedParsed.broker || detectedAcc, inheritedSuffix);
        } else {
            targetAcc = normalizeAccountName(fallbackAccount, detectedSuffix || detectedParsed.suffix || fallbackSuffix);
        }

        let nextName = item?.name;
        const { broker: accBroker } = parseAccountLabel(targetAcc);
        if (!item?.symbol && isCashEquivalentMarket(item?.market) && nextName && accBroker !== DEFAULT_ACCOUNT) {
            const rawStr = String(nextName).trim();
            if (rawStr.startsWith(accBroker) && !rawStr.startsWith(targetAcc)) {
                nextName = targetAcc + rawStr.slice(accBroker.length);
            }
        }

        return {
            ...item,
            name: nextName,
            account: targetAcc,
            source: 'screenshot_ai'
        };
    });

    const enriched = enrichSymbols ? await enrichHoldingsWithStockApi(prepared) : prepared;
    return mergeIncomingItems(enriched, fallbackAccount, true);
}

/**
 * @brief 将计算出的账户 Diff 应用到资产服务
 * @param {Object} diff computeAccountDiff 返回的 Diff 对象
 * @param {Object} options 执行选项
 * @param {boolean} [options.removeMissing=false] 是否删除该账户中未出现的旧持仓
 * @param {Object} options.assetService 资产 CRUD 服务实例
 * @return {Promise<{ addedCount: number, updatedCount: number, removedCount: number }>} 实际变更统计
 */
export async function applyAccountDiff(diff, { removeMissing = false, assetService }) {
    let addedCount = 0;
    let updatedCount = 0;
    let removedCount = 0;

    for (const item of diff.added) {
        await assetService.add(item);
        addedCount += 1;
    }

    for (const { existing, incoming } of diff.updated) {
        await assetService.update(existing.id, {
            ...existing,
            ...incoming
        });
        updatedCount += 1;
    }

    if (removeMissing) {
        for (const oldAsset of diff.removed) {
            await assetService.delete(oldAsset.id);
            removedCount += 1;
        }
    }

    return { addedCount, updatedCount, removedCount };
}

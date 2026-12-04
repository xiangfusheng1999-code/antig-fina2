/**
 * Stock API Service
 * Primary: Tencent Smartbox/Gtimg
 * Backup: Sina Finance
 */

// ============================================
// API CONFIGURATION
// ============================================

// 搜索缓存，降低频繁输入导致的请求失败（如限流）
const SEARCH_CACHE_TTL_MS = 60 * 1000;
const searchCache = new Map();

function getCachedSearch(queryKey) {
    const cached = searchCache.get(queryKey);
    if (!cached) return null;
    if (Date.now() - cached.at > SEARCH_CACHE_TTL_MS) {
        searchCache.delete(queryKey);
        return null;
    }
    return cached.results;
}

function setCachedSearch(queryKey, results) {
    searchCache.set(queryKey, { at: Date.now(), results });
}

// ============================================

// Exchange to market mapping
const EXCHANGE_TO_MARKET = {
    // A股
    'SHH': 'A股',
    'SHZ': 'A股',
    'Shanghai': 'A股',
    'Shenzhen': 'A股',
    'SSE': 'A股',
    'SZSE': 'A股',
    // 美股
    'NASDAQ': '美股',
    'NYSE': '美股',
    'AMEX': '美股',
    'NYSEArca': '美股',
    'United States': '美股',
    // 港股
    'HKSE': '港股',
    'HKG': '港股',
    'Hong Kong': '港股'
};

// Exchange to currency mapping
const EXCHANGE_TO_CURRENCY = {
    // A股
    'SHH': 'CNY',
    'SHZ': 'CNY',
    'Shanghai': 'CNY',
    'Shenzhen': 'CNY',
    'SSE': 'CNY',
    'SZSE': 'CNY',
    // 美股
    'NASDAQ': 'USD',
    'NYSE': 'USD',
    'AMEX': 'USD',
    'NYSEArca': 'USD',
    'United States': 'USD',
    // 港股
    'HKSE': 'HKD',
    'HKG': 'HKD',
    'Hong Kong': 'HKD'
};

/**
 * Search stocks by query
 * @param {string} query - Search term (stock name or symbol)
 * @returns {Promise<Array>} Array of matching stocks
 */
// 腾讯 API Configuration
const TENCENT_SMARTBOX_BASE = '/api/tencent/suggest';

/**
 * @brief 将字符串中的 Unicode 转义序列（如 \u83ab 或 \\u83ab）安全解码为中文字符
 * @param {string} text 原始文本
 * @return {string} 解码后的文本
 */
export function decodeUnicodeEscapes(text) {
    if (text === null || text === undefined) return '';
    return String(text).replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
    );
}

/**
 * Search stocks using Tencent Smartbox API (Best for HK/A-shares)
 */
async function searchStocksTencent(query) {
    try {
        const response = await fetch(`${TENCENT_SMARTBOX_BASE}?query=${encodeURIComponent(query)}`);
        if (!response.ok) return [];

        const text = await response.text();
        // Extract content from v_hint="content"
        const match = text.match(/v_hint="([^"]*)"/);
        if (!match || !match[1]) return [];

        const rawResults = match[1].split('^');
        return rawResults.map(item => {
            const parts = item.split('~');
            if (parts.length < 4) return null;

            // Format: market~code~name~pinyin~type~...
            const marketCode = parts[0]; // hk, sz, sh, us
            const code = parts[1];

            const name = decodeUnicodeEscapes(parts[2]);

            let market = '其他';
            let formattedSymbol = code;
            let currency = 'CNY';

            if (marketCode === 'hk') {
                market = '港股';
                formattedSymbol = `${code}.HK`;
                currency = 'HKD';
            } else if (marketCode === 'sh' || marketCode === 'sz') {
                market = 'A股';
                formattedSymbol = marketCode === 'sh' ? `${code}.SS` : `${code}.SZ`;
                currency = 'CNY';
            } else if (marketCode === 'us') {
                market = '美股';
                // 腾讯美股格式如 'aapl.oq'，我们需要去掉后缀
                formattedSymbol = code.split('.')[0].toUpperCase();
                currency = 'USD';
            }

            return {
                symbol: formattedSymbol,
                name: name,
                market: market,
                currency: currency,
                exchange: marketCode.toUpperCase()
            };
        }).filter(item => item && (item.market === '港股' || item.market === 'A股' || item.market === '美股'));
    } catch (e) {
        console.error('Tencent search error:', e);
        return [];
    }
}

/**
 * Search stocks by query
 * @param {string} query - Search term (stock name or symbol)
 * @returns {Promise<Array>} Array of matching stocks
 */
export async function searchStocks(query) {
    if (!query || query.trim().length < 1) {
        return [];
    }

    const queryKey = query.trim().toLowerCase();
    const cached = getCachedSearch(queryKey);
    if (cached) {
        console.log(`[Search] Using cached results for "${query}"`);
        return cached;
    }

    console.log(`[Search] Searching for "${query}"`);
    let results = [];

    try {
        // 方案：全量优先使用腾讯 Smartbox
        // 它支持 A股、港股、美股，且无限制，速度快
        results = await searchStocksTencent(query);

        // 如果腾讯无结果且看起来像中文 A股，尝试新浪兜底
        if (results.length === 0 && /[\u4e00-\u9fff]/.test(query)) {
            if (canUseSinaSuggest()) {
                const sinaResults = await searchStocksSina(query);
                results = sinaResults;
            }
        }

    } catch (error) {
        console.error('[Search] Error during search:', error);
        return [];
    }

    setCachedSearch(queryKey, results);
    return results;
}

function canUseSinaSuggest() {
    return typeof document !== 'undefined';
}

async function searchStocksSina(query) {
    if (!canUseSinaSuggest()) return [];

    try {
        const response = await fetch(`/api/sina/suggest?query=${encodeURIComponent(query)}`);
        if (!response.ok) {
            throw new Error(`Sina suggest error: ${response.status}`);
        }
        const data = await response.json();
        return parseSinaSuggest(data?.raw || '');
    } catch (error) {
        console.error('Sina suggest error:', error);
        return [];
    }
}

function parseSinaSuggest(raw) {
    if (!raw || typeof raw !== 'string') return [];

    return raw
        .split(';')
        .map(item => item.trim())
        .filter(Boolean)
        .map(item => {
            const fields = item.split(',');
            if (fields.length < 4) return null;

            const name = fields[0];
            const typeCode = fields[1]; // 类型代码：11=A股, 12=B股, 13=权证, 14=期货, 15=债券
            const code = fields[2]; // 股票代码：如 600519
            const rawSymbol = fields[3]; // 完整代码：如 sh600519

            const symbol = normalizeSinaSymbol(rawSymbol, code);
            if (!symbol) return null;

            return {
                symbol,
                name,
                exchange: 'SinaSuggest',
                market: detectMarket(symbol),
                currency: detectCurrency(symbol)
            };
        })
        .filter(Boolean)
        .slice(0, 8);
}

function normalizeSinaSymbol(rawSymbol, code) {
    const raw = (rawSymbol || '').toLowerCase();
    const normalizedCode = (code || '').trim();

    if (raw.startsWith('sh')) {
        const digits = normalizedCode || raw.slice(2);
        return digits ? `${digits}.SS` : null;
    }
    if (raw.startsWith('sz')) {
        const digits = normalizedCode || raw.slice(2);
        return digits ? `${digits}.SZ` : null;
    }
    if (raw.startsWith('hk')) {
        const digits = normalizedCode || raw.slice(2);
        return digits ? `${digits.padStart(5, '0')}.HK` : null;
    }
    if (raw.startsWith('us')) {
        const symbol = raw.slice(2).toUpperCase();
        return symbol || null;
    }

    if (/^\d{6}$/.test(normalizedCode)) return `${normalizedCode}.SS`;
    if (/^\d{4,5}$/.test(normalizedCode)) return `${normalizedCode.padStart(5, '0')}.HK`;
    if (/^[A-Za-z.\-]+$/.test(normalizedCode)) return normalizedCode.toUpperCase();
    return null;
}

/**
 * Get real-time stock quote
 * @param {string} symbol - Stock symbol
 * @returns {Promise<Object|null>} Quote data or null
 */
export async function getStockQuote(symbol) {
    if (!symbol) {
        return null;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    const market = detectMarket(normalizedSymbol);

    // Prioritize Tencent for all markets as it is fast and supports all
    try {
        const tencentQuote = await getStockQuoteTencent(normalizedSymbol);
        if (tencentQuote && tencentQuote.price) {
            return tencentQuote;
        }
    } catch (error) {
        console.error('Tencent quote error:', error);
    }

    // Fallback to Sina
    try {
        const sinaQuote = await getStockQuoteSina(normalizedSymbol);
        if (sinaQuote && sinaQuote.price) {
            return sinaQuote;
        }
    } catch (error) {
        console.error('Sina quote error:', error);
    }

    return null;
}

/**
 * Get stock quote using Tencent API (Fast & Stable for HK/US)
 */
async function getStockQuoteTencent(symbol) {
    const market = detectMarket(symbol);
    try {
        const response = await fetch(`/api/tencent/quote?symbol=${encodeURIComponent(symbol)}`);
        if (!response.ok) {
            // throw new Error(`Tencent API error: ${response.status}`);
            return null;
        }
        const data = await response.json();
        return parseTencentQuote(symbol, market, data?.dataStr);
    } catch (e) {
        console.error('Tencent API error:', e);
        return null;
    }
}

function parseTencentQuote(symbol, market, dataStr) {
    if (!dataStr) return null;
    // Tencent usually uses ~, but we handle comma just in case or if format varies
    const values = dataStr.includes('~') ? dataStr.split('~') : dataStr.split(',');

    // 验证数据长度，确保至少能取到价格
    if (values.length < 4) return null;

    let name = symbol;
    let price = 0;
    let change = 0;
    let changePercent = 0;
    let currency = 'USD';

    try {
        // Tencent qt.gtimg.cn/q= 接口返回的格式通常是统一的 (A股/港股/美股)
        // 格式参考: 
        // 0: 市场/状态标记 (如 "100", "51", "1")
        // 1: 股票名称 (如 "腾讯控股", "贵州茅台")
        // 2: 股票代码 (如 "00700", "600519")
        // 3: 当前价格 (Price)
        // 4: 昨日收盘
        // 5: 开盘价
        // 6: 成交量 (之前错误地取了这个作为价格)
        // ...
        // 31: 涨跌额
        // 32: 涨跌幅(%)

        // 1. 解析名称
        if (values[1]) name = values[1];

        // 2. 解析价格
        price = parseFloat(values[3]);

        // 3. 解析涨跌
        // 如果数据足够长，直接取涨跌字段
        if (values.length > 32) {
            change = parseFloat(values[31]);
            changePercent = parseFloat(values[32]);
        } else {
            // 某些情况下数据可能较短（如简版），尝试计算
            // 昨收通常在索引 4
            const preClose = parseFloat(values[4]);
            if (!isNaN(preClose) && preClose !== 0) {
                change = price - preClose;
                changePercent = (change / preClose) * 100;
            }
        }

        // 4. 设置货币
        if (market === '港股') currency = 'HKD';
        else if (market === 'A股') currency = 'CNY';

    } catch (e) {
        console.error('Parse Tencent Error', e);
        return null;
    }

    // Safety check
    if (isNaN(price)) price = 0;
    if (isNaN(change)) change = 0;
    if (isNaN(changePercent)) changePercent = 0;

    return {
        symbol: symbol,
        name: name,
        price: price,
        change: change,
        changePercent: changePercent,
        exchange: 'Tencent',
        market: market,
        currency: currency
    };
}

/**
 * Get stock quote using Sina Finance API (Real-time for Global Markets)
 * Proxy: /sina-api -> http://hq.sinajs.cn
 */
async function getStockQuoteSina(symbol) {
    let sinaCode = '';
    const market = detectMarket(symbol);

    // 1. Determine Sina Code
    if (market === 'A股') {
        const code = symbol.split('.')[0];
        if (symbol.endsWith('.SH') || symbol.endsWith('.SS') || symbol.endsWith('.SHH') || code.startsWith('6')) {
            sinaCode = `sh${code}`;
        } else {
            sinaCode = `sz${code}`;
        }
    } else if (market === '港股') {
        // HK format: rt_hk00700
        const code = symbol.split('.')[0];
        // Ensure 5 digits for Sina? Usually 5 digits. 700 -> 00700
        const paddedCode = code.padStart(5, '0');
        sinaCode = `rt_hk${paddedCode}`;
    } else {
        // US format: gb_aapl (lowercase)
        // Symbol might be 'AAPL' or 'AAPL.US', strip suffix
        const code = symbol.split('.')[0].toLowerCase();
        sinaCode = `gb_${code}`;
    }

    try {
        const dataStr = await fetchSinaQuoteByApi(symbol);
        if (!dataStr) return null;
        return parseSinaQuote(symbol, market, dataStr);
    } catch (e) {
        console.error('Sina API error:', e);
        return null;
    }
}

/**
 * Detect market from symbol pattern
 */
function detectMarket(symbol) {
    if (!symbol) return '美股';

    // A股: 6位数字 或 6位数字 + .SS/.SZ/.SH/.SHH/.SHZ
    if (/^\d{6}$/.test(symbol) || /^\d{6}\.(SS|SZ|SH|SHH|SHZ)$/.test(symbol)) return 'A股';
    // 港股: 4-5位数字 + .HK
    if (/^\d{4,5}\.HK$/.test(symbol)) return '港股';
    // 默认美股
    return '美股';
}

/**
 * Detect currency from symbol pattern
 */
function detectCurrency(symbol) {
    if (!symbol) return 'USD';

    if (/^\d{6}$/.test(symbol) || /^\d{6}\.(SS|SZ|SH|SHH|SHZ)$/.test(symbol)) return 'CNY';
    if (/^\d{4,5}\.HK$/.test(symbol)) return 'HKD';
    return 'USD';
}

async function fetchSinaQuoteByApi(symbol) {
    const response = await fetch(`/api/sina/quote?symbol=${encodeURIComponent(symbol)}`);
    if (!response.ok) {
        throw new Error(`Sina API error: ${response.status}`);
    }
    const data = await response.json();
    return data?.dataStr || null;
}

function parseSinaQuote(symbol, market, dataStr) {
    const data = dataStr.split(',');
    if (data.length < 5) return null;

    let name = symbol;
    let price = 0;
    let change = 0;
    let changePercent = 0;
    let currency = 'CNY';

    if (market === 'A股') {
        name = data[0] || symbol;
        price = parseFloat(data[3]);
        const preClose = parseFloat(data[2]);
        change = price - preClose;
        changePercent = preClose === 0 ? 0 : (change / preClose) * 100;
        currency = 'CNY';

    } else if (market === '港股') {
        name = data[1] && data[1] !== 'CN_Name' ? data[1] : (data[0] || symbol);
        price = parseFloat(data[6]);
        const preClose = parseFloat(data[3]);
        change = price - preClose;
        changePercent = preClose === 0 ? 0 : (change / preClose) * 100;
        currency = 'HKD';

    } else {
        name = data[0] || symbol;
        price = parseFloat(data[1]);
        change = parseFloat(data[4]);
        changePercent = parseFloat(data[2]);
        currency = 'USD';
    }

    return {
        symbol: symbol,
        name: name,
        price: price,
        change: change,
        changePercent: changePercent,
        exchange: 'Sina',
        market: market,
        currency: currency
    };
}

/**
 * Format stock display
 */
export function formatStockDisplay(stock) {
    return `${stock.symbol} - ${stock.name} (${stock.market})`;
}

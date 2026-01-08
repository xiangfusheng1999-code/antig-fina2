/**
 * Stock API Service
 * Supports both Financial Modeling Prep (FMP) and Alpha Vantage APIs
 * Switch between APIs by changing the API_PROVIDER constant
 */

// ============================================
// API CONFIGURATION - 修改这里的 API Key
// ============================================

// 选择 API 提供商: 'FMP' 或 'ALPHA_VANTAGE'
const API_PROVIDER = 'ALPHA_VANTAGE';

// FMP API Configuration (Financial Modeling Prep)
// 获取免费 API Key: https://financialmodelingprep.com/developer
const FMP_API_KEY = 'jRAh6ghSYxWOpIcGjCFuYYZg75rWShII';
const FMP_BASE = 'https://financialmodelingprep.com/api/v3';

// Alpha Vantage API Configuration  
// 获取免费 API Key: https://www.alphavantage.co/support/#api-key
export const ALPHA_VANTAGE_API_KEY = 'MNXJ2IAPQZA9GX7G';
// Direct API call (CORS is supported by Alpha Vantage)
const ALPHA_VANTAGE_BASE = 'https://www.alphavantage.co/query';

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

// Region to market mapping for Alpha Vantage
const REGION_TO_MARKET = {
    'United States': '美股',
    'Hong Kong': '港股',
    'China': 'A股',
    'Shanghai': 'A股',
    'Shenzhen': 'A股'
};

// Region to currency mapping for Alpha Vantage
const REGION_TO_CURRENCY = {
    'United States': 'USD',
    'Hong Kong': 'HKD',
    'China': 'CNY',
    'Shanghai': 'CNY',
    'Shenzhen': 'CNY'
};

/**
 * Search stocks by query
 * @param {string} query - Search term (stock name or symbol)
 * @returns {Promise<Array>} Array of matching stocks
 */
export async function searchStocks(query) {
    if (!query || query.trim().length < 1) {
        return [];
    }

    const providers = API_PROVIDER === 'ALPHA_VANTAGE'
        ? ['ALPHA_VANTAGE', 'FMP']
        : ['FMP', 'ALPHA_VANTAGE'];

    let lastResults = [];

    for (const provider of providers) {
        try {
            const results = provider === 'ALPHA_VANTAGE'
                ? await searchStocksAlphaVantage(query)
                : await searchStocksFMP(query);

            if (Array.isArray(results)) {
                lastResults = results;
            }

            if (results && results.length > 0) {
                return results;
            }
        } catch (error) {
            console.error(`${provider} search error:`, error);
        }
    }

    return lastResults;
}

/**
 * Search stocks using FMP API
 */
async function searchStocksFMP(query) {
    const response = await fetch(
        `${FMP_BASE}/search?query=${encodeURIComponent(query)}&limit=10&apikey=${FMP_API_KEY}`
    );

    if (!response.ok) {
        throw new Error(`FMP API error: ${response.status}`);
    }

    const data = await response.json();

    // Check for API error messages
    if (data['Error Message'] || data['Note']) {
        throw new Error(data['Error Message'] || data['Note']);
    }

    // Filter and map results
    return data
        .filter(item => {
            const exchange = item.exchangeShortName || item.exchange;
            return EXCHANGE_TO_MARKET[exchange];
        })
        .map(item => {
            const exchange = item.exchangeShortName || item.exchange;
            return {
                symbol: item.symbol,
                name: item.name,
                exchange: exchange,
                market: EXCHANGE_TO_MARKET[exchange] || '其他',
                currency: EXCHANGE_TO_CURRENCY[exchange] || 'USD'
            };
        })
        .slice(0, 8);
}

/**
 * Search stocks using Alpha Vantage API
 */
async function searchStocksAlphaVantage(query) {
    const response = await fetch(
        `${ALPHA_VANTAGE_BASE}?function=SYMBOL_SEARCH&keywords=${encodeURIComponent(query)}&apikey=${ALPHA_VANTAGE_API_KEY}`
    );

    if (!response.ok) {
        throw new Error(`Alpha Vantage API error: ${response.status}`);
    }

    const data = await response.json();

    // Check for API error messages
    if (data['Error Message'] || data['Note']) {
        throw new Error(data['Error Message'] || data['Note']);
    }

    const matches = data['bestMatches'] || [];

    // Extended region mapping - include more regions
    const extendedRegionToMarket = {
        'United States': '美股',
        'Hong Kong': '港股',
        'China': 'A股',
        'Shanghai': 'A股',
        'Shenzhen': 'A股',
        // Allow other regions but mark them appropriately
        'Frankfurt': '其他',
        'London': '其他',
        'Toronto': '其他',
        'Brazil/Sao Paolo': '其他'
    };

    return matches
        .map(item => {
            const region = item['4. region'] || 'United States';
            const symbol = item['1. symbol'] || '';
            const currency = item['8. currency'] || 'USD';

            // Detect market from symbol pattern or region
            let market = extendedRegionToMarket[region];
            if (!market) {
                // Try to detect from symbol suffix
                if (symbol.endsWith('.SHH') || symbol.endsWith('.SHZ')) {
                    market = 'A股';
                } else if (symbol.endsWith('.HK')) {
                    market = '港股';
                } else {
                    market = '其他';
                }
            }

            // Prioritize recognized markets (A股, 美股, 港股)
            const priorityMarkets = ['A股', '美股', '港股'];

            return {
                symbol: symbol,
                name: item['2. name'],
                exchange: region,
                market: market,
                currency: currency,
                isPriority: priorityMarkets.includes(market)
            };
        })
        // Sort: priority markets first
        .sort((a, b) => {
            if (a.isPriority && !b.isPriority) return -1;
            if (!a.isPriority && b.isPriority) return 1;
            return 0;
        })
        // Remove isPriority flag before returning
        .map(({ isPriority, ...rest }) => rest)
        .slice(0, 10); // Show more results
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

    try {
        // Use Sina Finance for ALL markets (Real-time & Free)
        return await getStockQuoteSina(symbol);
    } catch (error) {
        console.error('Get quote error:', error);
        return null;
    }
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
        // Use CORS proxy for Sina API in production
        // In development, Vite proxy will handle /sina-api
        // In production, we need a CORS proxy or direct JSONP call
        const corsProxy = 'https://corsproxy.io/?';
        const sinaUrl = `http://hq.sinajs.cn/list=${sinaCode}`;
        const response = await fetch(`${corsProxy}${encodeURIComponent(sinaUrl)}`, {
            headers: {
                'Accept': 'application/javascript, text/javascript, */*',
            }
        });

        if (!response.ok) {
            throw new Error(`Sina API error: ${response.status}`);
        }

        const script = await response.text();
        // Regex to capture content inside quotes: var hq_str_sh688018="content";
        const match = script.match(/hq_str_\w+="([^"]+)"/);

        if (!match || !match[1]) {
            return null;
        }

        const dataStr = match[1];
        const data = dataStr.split(',');

        if (data.length < 5) return null;

        let name = symbol;
        let price = 0;
        let change = 0;
        let changePercent = 0;
        let currency = 'CNY';

        // 2. Parse based on Market
        if (market === 'A股') {
            // A-Share: 0:Name, 1:Open, 2:PreClose, 3:Price
            name = data[0] || symbol;
            price = parseFloat(data[3]);
            const preClose = parseFloat(data[2]);
            change = price - preClose;
            changePercent = preClose === 0 ? 0 : (change / preClose) * 100;
            currency = 'CNY';

        } else if (market === '港股') {
            // HK (rt_hk): 0:EngName, 1:Name, 2:Open, 3:PreClose, 4:High, 5:Low, 6:Price
            name = data[1] && data[1] !== 'CN_Name' ? data[1] : (data[0] || symbol);
            price = parseFloat(data[6]);
            const preClose = parseFloat(data[3]);
            change = price - preClose;
            changePercent = preClose === 0 ? 0 : (change / preClose) * 100;
            currency = 'HKD';

        } else {
            // US (gb_): 0:Name, 1:Price, 2:ChangePercent, 3:Time, 4:ChangeAmount
            // Note: Sina US change percent is usually whole number or direct? 
            // example: -0.21 might be -0.21%. Let's verify standard.
            // Usually returns like -0.21 for -0.21%.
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

    } catch (e) {
        console.error('Sina API error:', e);
        return null;
    }
}

/**
 * Get stock quote using FMP API (Legacy/Backup)
 */
async function getStockQuoteFMP(symbol) {
    const response = await fetch(
        `${FMP_BASE}/quote/${encodeURIComponent(symbol)}?apikey=${FMP_API_KEY}`
    );

    if (!response.ok) {
        throw new Error(`FMP Quote API error: ${response.status}`);
    }

    const data = await response.json();

    if (!data || data.length === 0) {
        return null;
    }

    const quote = data[0];
    const exchange = quote.exchange || '';

    return {
        symbol: quote.symbol,
        name: quote.name,
        price: quote.price,
        change: quote.change,
        changePercent: quote.changesPercentage,
        exchange: exchange,
        market: EXCHANGE_TO_MARKET[exchange] || detectMarket(quote.symbol),
        currency: EXCHANGE_TO_CURRENCY[exchange] || detectCurrency(quote.symbol)
    };
}

/**
 * Get stock quote using Alpha Vantage API (Legacy - Search Only)
 */
async function getStockQuoteAlphaVantage(symbol) {
    // Deprecated for Quotes, kept specific implementation if needed
    return null;
}

/**
 * Detect market from symbol pattern
 */
function detectMarket(symbol) {
    if (!symbol) return '美股';

    // A股: 6位数字 + .SS/.SZ/.SHH/.SHZ
    if (/^\d{6}\.(SS|SZ|SHH|SHZ)$/.test(symbol)) return 'A股';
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

    if (/^\d{6}\.(SS|SZ|SHH|SHZ)$/.test(symbol)) return 'CNY';
    if (/^\d{4,5}\.HK$/.test(symbol)) return 'HKD';
    return 'USD';
}

/**
 * Format stock display
 */
export function formatStockDisplay(stock) {
    return `${stock.symbol} - ${stock.name} (${stock.market})`;
}

/**
 * Get current API provider name
 */
export function getAPIProviderName() {
    return API_PROVIDER === 'ALPHA_VANTAGE' ? 'Alpha Vantage' : 'Financial Modeling Prep';
}

/**
 * Check if API is configured properly
 */
export function isAPIConfigured() {
    if (API_PROVIDER === 'ALPHA_VANTAGE') {
        return ALPHA_VANTAGE_API_KEY && ALPHA_VANTAGE_API_KEY !== 'demo';
    }
    return FMP_API_KEY && FMP_API_KEY.length > 0;
}

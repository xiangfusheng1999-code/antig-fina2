/**
 * @file exchangeRate.js
 * @brief 汇率服务模块
 * @details 统一使用公开免 Key 的 Open Exchange Rates API 获取实时汇率，并结合本地数据库缓存与默认值兜底
 */
import { exchangeRateService } from '../db/database.js';

/** @brief 公开汇率接口地址（以 CNY 为基准货币） */
const ER_API_BASE = 'https://open.er-api.com/v6/latest/CNY';

// Default fallback rates (in case API fails)
const DEFAULT_RATES = {
    USD: 7.25,  // USD to CNY
    HKD: 0.93,  // HKD to CNY
    CNY: 1.0
};

/**
 * @brief 从 Open Exchange Rates API 获取最新汇率
 * @return {Promise<Object|null>} 包含 USD、HKD、CNY 兑人民币汇率的对象，失败时返回 null
 */
async function fetchRatesFromOpenERAPI() {
    try {
        const response = await fetch(ER_API_BASE);

        if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
        }

        const data = await response.json();
        if (!data || data.result !== 'success' || !data.rates) {
            return null;
        }

        const usdPerCny = data.rates.USD;
        const hkdPerCny = data.rates.HKD;

        if (!usdPerCny || !hkdPerCny) {
            return null;
        }

        return {
            USD: 1 / usdPerCny,
            HKD: 1 / hkdPerCny,
            CNY: 1.0
        };
    } catch (error) {
        console.error('Error fetching rates from OpenER:', error);
        return null;
    }
}

/**
 * @brief 统一获取实时汇率（本地开发与生产环境均使用 OpenER API）
 * @return {Promise<Object|null>} 最新汇率对象或 null
 */
async function fetchRatesFromAPI() {
    return await fetchRatesFromOpenERAPI();
}

/**
 * Get current exchange rates, with caching
 */
export async function getExchangeRates() {
    const rates = {};
    let needsFetch = false;

    // Check if any needed rate is stale
    for (const currency of ['USD', 'HKD']) {
        const isStale = await exchangeRateService.isStale(currency);
        if (isStale) {
            needsFetch = true;
            break;
        }
    }

    if (!needsFetch) {
        // Load all from cache
        const cachedUSD = await exchangeRateService.get('USD');
        const cachedHKD = await exchangeRateService.get('HKD');

        if (cachedUSD && cachedHKD) {
            return {
                USD: cachedUSD.rate,
                HKD: cachedHKD.rate,
                CNY: 1.0
            };
        }
        // If cache missing even if not stale (edge case), fetch.
        needsFetch = true;
    }

    if (needsFetch) {
        const freshRates = await fetchRatesFromAPI();

        if (freshRates) {
            // Update cache
            for (const [curr, rate] of Object.entries(freshRates)) {
                await exchangeRateService.set(curr, rate);
            }
            return freshRates;
        } else {
            // Fetch failed, use available cache or defaults
            const cachedUSD = await exchangeRateService.get('USD');
            const cachedHKD = await exchangeRateService.get('HKD');

            return {
                USD: (cachedUSD ? cachedUSD.rate : DEFAULT_RATES.USD),
                HKD: (cachedHKD ? cachedHKD.rate : DEFAULT_RATES.HKD),
                CNY: 1.0
            };
        }
    }

    return DEFAULT_RATES;
}

/**
 * Convert amount to CNY
 */
export async function convertToCNY(amount, fromCurrency) {
    if (fromCurrency === 'CNY') return amount;

    const rates = await getExchangeRates();
    // Fallback logic inside getExchangeRates guarantees return format
    const rate = rates[fromCurrency] || 1;

    return amount * rate;
}

/**
 * Get currency symbol
 */
export function getCurrencySymbol(currency) {
    const symbols = {
        CNY: '¥',
        USD: '$',
        HKD: 'HK$'
    };
    return symbols[currency] || currency;
}

/**
 * Format currency display
 */
export function formatCurrency(amount, currency = 'CNY') {
    const symbol = getCurrencySymbol(currency);
    const formatted = new Intl.NumberFormat('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(amount);

    return `${symbol}${formatted}`;
}

/**
 * @brief 强制刷新实时汇率并更新本地缓存
 * @return {Promise<Object>} 最新汇率对象
 * @throws {Error} 当 OpenER API 请求失败时抛出异常
 */
export async function refreshExchangeRates() {
    const freshRates = await fetchRatesFromAPI();

    if (freshRates) {
        for (const [currency, rate] of Object.entries(freshRates)) {
            await exchangeRateService.set(currency, rate);
        }
        return freshRates;
    } else {
        throw new Error('Could not fetch exchange rates from OpenER API');
    }
}

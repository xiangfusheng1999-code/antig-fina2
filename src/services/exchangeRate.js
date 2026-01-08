/**
 * Exchange Rate API Service
 * Uses Alpha Vantage API via local proxy (to avoid CORS)
 */
import { exchangeRateService } from '../db/database.js';
import { ALPHA_VANTAGE_API_KEY } from './stockApi.js';

// Use local proxy to call Alpha Vantage Standard API
// Configured in vite.config.js: /av-api -> https://www.alphavantage.co/query
const API_BASE = '/av-api';

// Default fallback rates (in case API fails)
const DEFAULT_RATES = {
    USD: 7.25,  // USD to CNY
    HKD: 0.93,  // HKD to CNY
    CNY: 1.0
};

/**
 * Fetch a single currency pair rate
 * @param {string} fromCurrency 
 * @param {string} toCurrency 
 */
async function fetchRate(fromCurrency, toCurrency) {
    try {
        const response = await fetch(
            `${API_BASE}?function=CURRENCY_EXCHANGE_RATE&from_currency=${fromCurrency}&to_currency=${toCurrency}&apikey=${ALPHA_VANTAGE_API_KEY}`
        );

        if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
        }

        const data = await response.json();

        // Check for error/limit message
        if (data['Error Message'] || data['Note']) {
            console.warn(`Alpha Vantage API warning for ${fromCurrency}:`, data['Error Message'] || data['Note']);
            return null;
        }

        const rateData = data['Realtime Currency Exchange Rate'];
        if (!rateData || !rateData['5. Exchange Rate']) {
            return null;
        }

        return parseFloat(rateData['5. Exchange Rate']);
    } catch (error) {
        console.error(`Error fetching rate ${fromCurrency}->${toCurrency}:`, error);
        return null;
    }
}

/**
 * Fetch exchange rates from API
 */
async function fetchRatesFromAPI() {
    // We need to fetch USD->CNY and HKD->CNY separately
    // Alpha Vantage has a rate limit (5 calls/min for free key usually), so we should be careful.
    // But since this is a user-triggered refresh or occasional background, it might be fine.

    // Parallelize? Maybe better serial to avoid hitting burst limit if strict?
    // Let's try parallel first.
    const [usdRate, hkdRate] = await Promise.all([
        fetchRate('USD', 'CNY'),
        fetchRate('HKD', 'CNY')
    ]);

    if (usdRate && hkdRate) {
        return {
            USD: usdRate,
            HKD: hkdRate,
            CNY: 1.0
        };
    }

    // Partial success? 
    // If one fails, maybe return mixed or fail vs defaults.
    // Let's return mixed if possible, fallback to defaults for missing.
    if (usdRate || hkdRate) {
        return {
            USD: usdRate || DEFAULT_RATES.USD,
            HKD: hkdRate || DEFAULT_RATES.HKD,
            CNY: 1.0
        };
    }

    return null;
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
 * Force refresh exchange rates from API
 */
export async function refreshExchangeRates() {
    const freshRates = await fetchRatesFromAPI();

    if (freshRates) {
        for (const [currency, rate] of Object.entries(freshRates)) {
            await exchangeRateService.set(currency, rate);
        }
        return freshRates;
    } else {
        throw new Error('Could not fetch rates from Alpha Vantage');
    }
}

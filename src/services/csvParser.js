/**
 * CSV Parser Service
 * Uses PapaParse for CSV parsing
 */
import Papa from 'papaparse';
import { assetService } from '../db/database.js';

// Expected CSV columns mapping
const COLUMN_MAPPING = {
    // Chinese column names
    '名称': 'name',
    '代码': 'symbol',
    '股票代码': 'symbol',
    '证券代码': 'symbol',
    '市场': 'market',
    '类型': 'type',
    '数量': 'quantity',
    '价格': 'price',
    '成本价': 'price',
    '成本价格': 'price',
    '币种': 'currency',
    // English column names
    'name': 'name',
    'symbol': 'symbol',
    'ticker': 'symbol',
    'market': 'market',
    'type': 'type',
    'quantity': 'quantity',
    'price': 'price',
    'costprice': 'price',
    'cost_price': 'price',
    'cost': 'price',
    'currency': 'currency'
};

// Market value mapping
const MARKET_MAPPING = {
    'a股': 'A股',
    'a-share': 'A股',
    'ashare': 'A股',
    '美股': '美股',
    'us': '美股',
    'us-stock': '美股',
    '港股': '港股',
    'hk': '港股',
    'hk-stock': '港股',
    '现金': '现金',
    'cash': '现金',
    '国债': '国债',
    'bond': '国债',
    'bonds': '国债'
};

// Currency mapping
const CURRENCY_MAPPING = {
    'cny': 'CNY',
    'rmb': 'CNY',
    '人民币': 'CNY',
    'usd': 'USD',
    '美元': 'USD',
    'hkd': 'HKD',
    '港币': 'HKD'
};

/**
 * Normalize column name
 */
function normalizeColumnName(name) {
    const cleaned = name.replace(/^\uFEFF/, '').trim();
    const normalized = cleaned.toLowerCase();
    return COLUMN_MAPPING[normalized] || COLUMN_MAPPING[cleaned] || null;
}

/**
 * Normalize market value
 */
function normalizeMarket(value) {
    if (!value) return null;
    const normalized = value.toLowerCase().trim();
    return MARKET_MAPPING[normalized] || value;
}

/**
 * Normalize currency value
 */
function normalizeCurrency(value) {
    if (!value) return 'CNY';
    const normalized = value.toLowerCase().trim();
    return CURRENCY_MAPPING[normalized] || value.toUpperCase();
}

/**
 * Normalize symbol based on market
 */
function normalizeSymbol(symbol, market) {
    if (!symbol) return null;
    const trimmed = symbol.trim().toUpperCase();

    if (market === 'A股') {
        if (/^\d{6}\.(SS|SZ|SHH|SHZ)$/.test(trimmed)) {
            return trimmed;
        }
        if (/^\d{6}$/.test(trimmed)) {
            return trimmed.startsWith('6') ? `${trimmed}.SS` : `${trimmed}.SZ`;
        }
    }

    if (market === '港股') {
        if (/^\d{4,5}\.HK$/.test(trimmed)) {
            return trimmed;
        }
        if (/^\d{4,5}$/.test(trimmed)) {
            return `${trimmed}.HK`;
        }
    }

    return trimmed;
}

/**
 * Try to extract symbol from name like "AAPL - Apple"
 */
function extractSymbolFromName(name) {
    if (!name) return null;
    const match = name.match(/^\s*([A-Za-z0-9.\-]+)\s*[-–—]/);
    if (match && match[1]) {
        return match[1];
    }
    const leadingToken = name.match(/^\s*([A-Za-z0-9.\-]{2,})\s+/);
    if (leadingToken && leadingToken[1]) {
        return leadingToken[1];
    }
    if (/^[A-Za-z0-9.\-]+$/.test(name.trim())) {
        return name.trim();
    }
    return null;
}

/**
 * Validate asset data
 */
function validateAsset(asset) {
    const errors = [];

    if (!asset.name || asset.name.trim() === '') {
        errors.push('Missing name');
    }

    if (!asset.market) {
        errors.push('Missing market');
    }

    if (asset.quantity === undefined || asset.quantity === '' || isNaN(parseFloat(asset.quantity))) {
        errors.push('Invalid quantity');
    }

    if (asset.price === undefined || asset.price === '' || isNaN(parseFloat(asset.price))) {
        errors.push('Invalid price');
    }

    return errors;
}

/**
 * Parse CSV file and return structured data
 */
export function parseCSV(file) {
    return new Promise((resolve, reject) => {
        Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            encoding: 'UTF-8',
            complete: (results) => {
                if (results.errors.length > 0) {
                    reject(new Error(`CSV parsing error: ${results.errors[0].message}`));
                    return;
                }

                const assets = [];
                const errors = [];

                results.data.forEach((row, index) => {
                    // Map columns
                    const mappedRow = {};
                    for (const [key, value] of Object.entries(row)) {
                        const normalizedKey = normalizeColumnName(key);
                        if (normalizedKey) {
                            mappedRow[normalizedKey] = value;
                        }
                    }

                    // Normalize values
                    const normalizedMarket = normalizeMarket(mappedRow.market);
                    const asset = {
                        name: mappedRow.name?.trim() || '',
                        market: normalizedMarket,
                        type: mappedRow.type?.trim() || '股票',
                        quantity: parseFloat(mappedRow.quantity) || 0,
                        price: parseFloat(mappedRow.price) || 0,
                        currency: normalizeCurrency(mappedRow.currency),
                        symbol: normalizeSymbol(
                            mappedRow.symbol || extractSymbolFromName(mappedRow.name),
                            normalizedMarket
                        )
                    };

                    // Validate
                    const validationErrors = validateAsset(asset);
                    if (validationErrors.length > 0) {
                        errors.push({
                            row: index + 2, // +2 for header row and 1-based index
                            errors: validationErrors,
                            data: row
                        });
                    } else {
                        assets.push(asset);
                    }
                });

                resolve({
                    success: assets,
                    errors: errors,
                    total: results.data.length
                });
            },
            error: (error) => {
                reject(new Error(`Failed to parse CSV: ${error.message}`));
            }
        });
    });
}

/**
 * Import assets from CSV file to database
 */
export async function importFromCSV(file) {
    const parseResult = await parseCSV(file);

    if (parseResult.success.length > 0) {
        await assetService.bulkAdd(parseResult.success);
    }

    return {
        imported: parseResult.success.length,
        failed: parseResult.errors.length,
        errors: parseResult.errors,
        total: parseResult.total
    };
}

/**
 * Generate sample CSV content for download
 */
export function generateSampleCSV() {
    const headers = ['名称', '代码', '市场', '类型', '数量', '价格', '币种'];
    const samples = [
        ['贵州茅台', '600519.SS', 'A股', '股票', '100', '1800.00', 'CNY'],
        ['Apple Inc.', 'AAPL', '美股', '股票', '50', '175.50', 'USD'],
        ['腾讯控股', '0700.HK', '港股', '股票', '200', '350.00', 'HKD'],
        ['招商银行活期', '', '现金', '存款', '1', '50000.00', 'CNY'],
        ['10年期国债', '', '国债', '债券', '1', '100000.00', 'CNY']
    ];

    const csvContent = [
        headers.join(','),
        ...samples.map(row => row.join(','))
    ].join('\n');

    return csvContent;
}

/**
 * Download sample CSV file
 */
export function downloadSampleCSV() {
    const content = generateSampleCSV();
    const blob = new Blob(['\ufeff' + content], { type: 'text/csv;charset=utf-8' }); // BOM for Excel
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = 'sample_assets.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    URL.revokeObjectURL(url);
}

/**
 * @file csvParser.js
 * @brief CSV 解析与导出服务
 * @details 使用 PapaParse 解析持仓 CSV，支持所属账户（account）字段映射
 */
import Papa from 'papaparse';
import { assetService } from '../db/database.js';
import {
    CASH_EQUIVALENT_MARKET,
    isCashEquivalentMarket,
    normalizeAccountName,
    isBondCashEtfSymbol
} from './accountSyncService.js';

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
    '账户': 'account',
    '所属账户': 'account',
    '平台': 'account',
    '尾号': 'accountSuffix',
    '账号尾号': 'accountSuffix',
    '客户号': 'accountSuffix',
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
    'currency': 'currency',
    'account': 'account',
    'broker': 'account',
    'account_suffix': 'accountSuffix',
    'accountsuffix': 'accountSuffix',
    'suffix': 'accountSuffix'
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
    '现金': CASH_EQUIVALENT_MARKET,
    'cash': CASH_EQUIVALENT_MARKET,
    '现金等价物': CASH_EQUIVALENT_MARKET,
    '现金及等价物': CASH_EQUIVALENT_MARKET,
    'cash equivalent': CASH_EQUIVALENT_MARKET,
    'cash_equivalent': CASH_EQUIVALENT_MARKET,
    '国债': CASH_EQUIVALENT_MARKET,
    'bond': CASH_EQUIVALENT_MARKET,
    'bonds': CASH_EQUIVALENT_MARKET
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

function normalizeColumnName(name) {
    const cleaned = name.replace(/^\uFEFF/, '').trim();
    const normalized = cleaned.toLowerCase();
    return COLUMN_MAPPING[normalized] || COLUMN_MAPPING[cleaned] || null;
}

function normalizeMarket(value) {
    if (!value) return null;
    const normalized = value.toLowerCase().trim();
    return MARKET_MAPPING[normalized] || value;
}

function normalizeCurrency(value) {
    if (!value) return 'CNY';
    const normalized = value.toLowerCase().trim();
    return CURRENCY_MAPPING[normalized] || value.toUpperCase();
}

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
 * @brief 解析 CSV 文件为结构化资产列表
 * @param {File} file CSV 文件对象
 * @return {Promise<{ success: Array, errors: Array, total: number }>} 解析结果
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
                    const mappedRow = {};
                    for (const [key, value] of Object.entries(row)) {
                        const normalizedKey = normalizeColumnName(key);
                        if (normalizedKey) {
                            mappedRow[normalizedKey] = value;
                        }
                    }

                    const normalizedMarket = normalizeMarket(mappedRow.market);
                    const parsedSymbol = normalizeSymbol(
                        mappedRow.symbol || extractSymbolFromName(mappedRow.name),
                        normalizedMarket
                    );
                    const isBondCashEtf = isBondCashEtfSymbol(parsedSymbol);
                    const rawType = mappedRow.type?.trim();
                    const finalMarket = isBondCashEtf || isCashEquivalentMarket(normalizedMarket)
                        ? CASH_EQUIVALENT_MARKET
                        : normalizedMarket;
                    const asset = {
                        name: mappedRow.name?.trim() || '',
                        market: finalMarket,
                        type: isBondCashEtf && (!rawType || rawType === '股票')
                            ? '现金等价物'
                            : (rawType || (finalMarket === CASH_EQUIVALENT_MARKET ? '现金' : '股票')),
                        quantity: parseFloat(mappedRow.quantity) || 0,
                        price: parseFloat(mappedRow.price) || 0,
                        currency: normalizeCurrency(mappedRow.currency),
                        symbol: parsedSymbol,
                        account: normalizeAccountName(mappedRow.account, mappedRow.accountSuffix)
                    };

                    const validationErrors = validateAsset(asset);
                    if (validationErrors.length > 0) {
                        errors.push({
                            row: index + 2,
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
 * @brief 从 CSV 导入资产到云端数据库
 * @param {File} file CSV 文件
 * @return {Promise<Object>} 导入统计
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
 * @brief 生成示例 CSV 模板内容（包含所属账户列）
 * @return {string} CSV 文本
 */
export function generateSampleCSV() {
    const headers = ['名称', '代码', '市场', '类型', '数量', '价格', '币种', '所属账户'];
    const samples = [
        ['贵州茅台', '600519.SS', 'A股', '股票', '100', '1800.00', 'CNY', '东方财富(1234)'],
        ['Apple Inc.', 'AAPL', '美股', '股票', '50', '175.50', 'USD', 'IBKR(3883)'],
        ['腾讯控股', '0700.HK', '港股', '股票', '200', '350.00', 'HKD', '富途(5678)'],
        ['招商银行活期', '', CASH_EQUIVALENT_MARKET, '现金', '1', '50000.00', 'CNY', '招商银行(9012)'],
        ['SGOV 短期美债ETF', 'SGOV', CASH_EQUIVALENT_MARKET, '现金等价物', '100', '100.50', 'USD', 'IBKR(3883)']
    ];

    return [
        headers.join(','),
        ...samples.map(row => row.join(','))
    ].join('\n');
}

/**
 * @brief 触发下载示例 CSV 文件
 */
export function downloadSampleCSV() {
    const content = generateSampleCSV();
    const blob = new Blob(['\ufeff' + content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = 'sample_assets.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    URL.revokeObjectURL(url);
}

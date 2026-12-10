/**
 * @file import-dongwu-statements.mjs
 * @brief 东吴证券「单户对账单.xlsx」校验、去重与幂等写入 Firestore 脚本
 * @details 先执行逐笔余额连续性、跨表金额勾稽、净值守恒与个股盈亏守恒四道硬护栏校验，
 *          再将区间净值锚点（含精简成交记录）与去重流水幂等持久化至 Firestore
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deduplicateLedgerEntries } from '../src/services/ibkrStatementParser.js';
import {
    parseDongwuStatementXlsx,
    validateDongwuStatements
} from '../src/services/dongwuStatementParser.js';
import {
    toFirestoreFields,
    fromFirestoreDoc
} from './sync-ibkr-to-firestore.mjs';
import { main as reconstructDongwuNavMain } from './reconstruct-dongwu-nav.mjs';

const DEFAULT_PROJECT_ID = 'antig-fina2git-22242749-2e386';
const DEFAULT_EXPORT_CANDIDATES = [
    path.resolve(process.cwd(), 'exports/东吴证券'),
    path.resolve(process.cwd(), 'exports/dongwu')
];

/**
 * @brief 带指数退避重试的 HTTP 请求封装
 * @param {string} url 请求地址
 * @param {RequestInit} [options={}] fetch 配置
 * @param {number} [maxAttempts=3] 最大重试次数
 * @return {Promise<Response>} HTTP 响应对象
 */
async function fetchWithRetry(url, options = {}, maxAttempts = 3) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fetch(url, options);
        } catch (err) {
            lastError = err;
            if (attempt < maxAttempts) {
                await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
            }
        }
    }
    throw new Error(`网络请求失败: ${lastError?.message || 'unknown error'}`);
}

/**
 * @brief 分页列出 Firestore 集合中的所有文档
 * @param {string} baseUrl Firestore 文档根 URL
 * @param {string} collectionName 集合名称
 * @return {Promise<Array<Object>>} 文档对象数组
 */
async function listFirestoreCollection(baseUrl, collectionName) {
    const docs = [];
    let pageToken = '';

    do {
        const url = `${baseUrl}/${collectionName}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const resp = await fetchWithRetry(url);
        if (!resp.ok) {
            throw new Error(`读取集合 ${collectionName} 失败: HTTP ${resp.status}`);
        }
        const data = await resp.json();
        for (const doc of data.documents || []) {
            docs.push(fromFirestoreDoc(doc));
        }
        pageToken = data.nextPageToken || '';
    } while (pageToken);

    return docs;
}

/**
 * @brief 按指定并发度执行异步任务
 * @param {Array<*>} items 待处理列表
 * @param {number} concurrency 最大并发数
 * @param {Function} worker 异步处理函数
 */
async function runWithConcurrency(items, concurrency, worker) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            await worker(items[idx], idx);
        }
    });
    await Promise.all(workers);
}

/**
 * @brief 自动定位东吴对账单默认目录
 * @param {string|undefined} explicitDir 显式传入目录
 * @return {Promise<string>} 解析到的绝对目录路径
 */
async function resolveExportDir(explicitDir) {
    if (explicitDir) return path.resolve(explicitDir);
    for (const candidate of DEFAULT_EXPORT_CANDIDATES) {
        try {
            const stat = await fs.stat(candidate);
            if (stat.isDirectory()) return candidate;
        } catch {
            // 继续尝试下一个候选路径
        }
    }
    return DEFAULT_EXPORT_CANDIDATES[0];
}

/**
 * @brief 执行东吴 XLSX 校验、去重与幂等入库主流程
 * @param {Object} [options={}] 运行参数
 * @param {string} [options.dir] XLSX 所在目录
 * @param {boolean} [options.dryRun] 仅校验不写入
 * @return {Promise<Object>} 导入与对账摘要
 */
export async function main(options = {}) {
    const rawArgs = process.argv.slice(2);
    const hasWithNavFlag = rawArgs.includes('--with-nav') || process.env.WITH_NAV === 'true';
    const explicitDir = options.dir || rawArgs.find(arg => !arg.startsWith('--'));
    const targetDir = await resolveExportDir(explicitDir);
    const projectId = String(process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
    const dryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
    const withNav = options.withNav ?? hasWithNavFlag;
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

    const fileNames = (await fs.readdir(targetDir))
        .filter(name => name.toLowerCase().endsWith('.xlsx') && !name.startsWith('~$'))
        .sort();

    if (fileNames.length === 0) {
        throw new Error(`目录 ${targetDir} 下未找到任何 XLSX 文件`);
    }

    const statements = [];
    const rawEntries = [];

    for (const fileName of fileNames) {
        const fullPath = path.join(targetDir, fileName);
        const buf = await fs.readFile(fullPath);
        const parsed = await parseDongwuStatementXlsx(buf, { fileName });
        statements.push(parsed);
        rawEntries.push(...parsed.entries);
    }

    const validation = validateDongwuStatements(statements);
    console.log(`[Dongwu Audit] 解析文件 ${statements.length} 份，护栏校验项 ${validation.checks.length} 项`);
    for (const chk of validation.checks) {
        console.log(`  ${chk.ok ? 'PASS' : 'FAIL'} | ${chk.name}: expected=${chk.expected}, actual=${chk.actual}, diff=${chk.diff}`);
    }
    for (const warn of validation.warnings) {
        console.warn(`  WARN | ${warn}`);
    }

    if (!validation.passed) {
        throw new Error(`东吴护栏校验未通过，已中止入库：\n${validation.errors.join('\n')}`);
    }

    const { entries, duplicateCount, totalInput } = deduplicateLedgerEntries(rawEntries);
    console.log(`[Dongwu Dedup] 原始流水 ${totalInput} 条，去重剔除 ${duplicateCount} 条，去重后净流水 ${entries.length} 条`);

    if (dryRun) {
        return { statements, entries, validation, duplicateCount, writtenStatements: 0, writtenLedger: 0 };
    }

    const now = new Date();

    // 1. 幂等写入区间官方净值锚点 broker_statements
    await runWithConcurrency(statements, 5, async (stmt) => {
        const docId = `${stmt.accountId}_${stmt.period.startDate || 'start'}_${stmt.period.endDate || 'end'}`;
        const payload = {
            broker: 'DONGWU',
            account: '东吴证券',
            accountId: stmt.accountId,
            baseCurrency: 'CNY',
            startDate: stmt.period.startDate,
            endDate: stmt.period.endDate,
            generatedAt: stmt.generatedAt,
            beginningNav: stmt.summary.beginningNav,
            endingNav: stmt.summary.endingNav,
            twrPct: stmt.summary.twrPct,
            beginningCash: stmt.summary.beginningCash,
            endingCash: stmt.summary.endingCash,
            endingCashByCurrency: stmt.summary.endingCashByCurrency,
            navChange: stmt.summary.navChange,
            stockPerformance: stmt.summary.stockPerformance || [],
            tradeRecords: stmt.tradeRecords || [],
            fxMtmTotal: 0,
            openPositionCount: stmt.openPositions.length,
            entryCount: stmt.entries.length,
            updatedAt: now
        };
        const resp = await fetchWithRetry(`${baseUrl}/broker_statements/${encodeURIComponent(docId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: toFirestoreFields(payload) })
        });
        if (!resp.ok) {
            throw new Error(`写入 broker_statements/${docId} 失败: HTTP ${resp.status}`);
        }
    });

    // 2. 幂等写入去重流水 broker_ledger
    await runWithConcurrency(entries, 15, async (entry) => {
        const resp = await fetchWithRetry(`${baseUrl}/broker_ledger/${encodeURIComponent(entry.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fields: toFirestoreFields({
                    ...entry,
                    updatedAt: now
                })
            })
        });
        if (!resp.ok) {
            throw new Error(`写入 broker_ledger/${entry.id} 失败: HTTP ${resp.status}`);
        }
    });

    const [savedStatements, savedLedger] = await Promise.all([
        listFirestoreCollection(baseUrl, 'broker_statements'),
        listFirestoreCollection(baseUrl, 'broker_ledger')
    ]);

    console.log(`[Dongwu Import] Firestore 持久化完成：broker_statements=${savedStatements.length}，broker_ledger=${savedLedger.length}`);

    let navReport = null;
    if (withNav) {
        navReport = await reconstructDongwuNavMain({ dir: targetDir, dryRun });
    }

    return {
        statements,
        entries,
        validation,
        duplicateCount,
        writtenStatements: statements.length,
        writtenLedger: entries.length,
        cloudStatementsCount: savedStatements.length,
        cloudLedgerCount: savedLedger.length,
        navReport
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error('[Dongwu Import] Failed:', err.message);
        process.exit(1);
    });
}

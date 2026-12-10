/**
 * @file import-ibkr-statements.mjs
 * @brief IBKR 历史活动报表 CSV 校验、去重与幂等写入 Firestore 脚本
 * @details 先执行净值守恒、明细勾稽、跨期连续性三道护栏校验，再将官方区间锚点与全量流水按唯一指纹幂等入库
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    parseIbkrActivityCsv,
    deduplicateLedgerEntries,
    validateIbkrStatements
} from '../src/services/ibkrStatementParser.js';
import {
    toFirestoreFields,
    fromFirestoreDoc
} from './sync-ibkr-to-firestore.mjs';

const DEFAULT_PROJECT_ID = 'antig-fina2git-22242749-2e386';
const DEFAULT_EXPORT_DIR = path.resolve(process.cwd(), 'exports/ibkr');

/**
 * @brief 带退避重试的 HTTP 请求包装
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
 * @brief 按指定并发度批量执行异步任务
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
 * @brief 执行 IBKR CSV 校验、去重与幂等入库主流程
 * @param {Object} [options={}] 运行参数
 * @param {string} [options.dir] CSV 所在目录
 * @param {boolean} [options.dryRun] 仅校验不写入
 * @return {Promise<Object>} 导入与对账摘要
 */
export async function main(options = {}) {
    const targetDir = path.resolve(options.dir || process.argv[2] || DEFAULT_EXPORT_DIR);
    const projectId = String(process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
    const dryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

    const fileNames = (await fs.readdir(targetDir))
        .filter(name => name.toLowerCase().endsWith('.csv'))
        .sort();

    if (fileNames.length === 0) {
        throw new Error(`目录 ${targetDir} 下未找到任何 CSV 文件`);
    }

    const statements = [];
    const rawEntries = [];

    for (const fileName of fileNames) {
        const fullPath = path.join(targetDir, fileName);
        const csvText = await fs.readFile(fullPath, 'utf8');
        const parsed = parseIbkrActivityCsv(csvText, { fileName });
        statements.push(parsed);
        rawEntries.push(...parsed.entries);
    }

    const validation = validateIbkrStatements(statements);
    console.log(`[IBKR Audit] 解析文件 ${statements.length} 份，护栏校验项 ${validation.checks.length} 项`);
    for (const chk of validation.checks) {
        console.log(`  ${chk.ok ? 'PASS' : 'FAIL'} | ${chk.name}: expected=${chk.expected}, actual=${chk.actual}, diff=${chk.diff}`);
    }
    for (const warn of validation.warnings) {
        console.warn(`  WARN | ${warn}`);
    }

    if (!validation.passed) {
        throw new Error(`护栏校验未通过，已中止入库：\n${validation.errors.join('\n')}`);
    }

    const { entries, duplicateCount, totalInput } = deduplicateLedgerEntries(rawEntries);
    console.log(`[IBKR Dedup] 原始流水 ${totalInput} 条，去重剔除 ${duplicateCount} 条，去重后净流水 ${entries.length} 条`);

    if (dryRun) {
        return { statements, entries, validation, duplicateCount, writtenStatements: 0, writtenLedger: 0 };
    }

    const now = new Date();

    // 1. 幂等写入区间官方净值锚点 broker_statements
    await runWithConcurrency(statements, 5, async (stmt) => {
        const docId = `${stmt.accountId}_${stmt.period.startDate || 'start'}_${stmt.period.endDate || 'end'}`;
        const payload = {
            broker: 'IBKR',
            account: 'IBKR',
            accountId: stmt.accountId,
            baseCurrency: stmt.baseCurrency,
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
            fxMtmTotal: stmt.summary.fxMtmTotal || 0,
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

    // 2. 幂等写入全部流水 broker_ledger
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

    console.log(`[IBKR Import] Firestore 持久化完成：broker_statements=${savedStatements.length}，broker_ledger=${savedLedger.length}`);
    return {
        statements,
        entries,
        validation,
        duplicateCount,
        writtenStatements: statements.length,
        writtenLedger: entries.length,
        cloudStatementsCount: savedStatements.length,
        cloudLedgerCount: savedLedger.length
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error('[IBKR Import] Failed:', err.message);
        process.exit(1);
    });
}

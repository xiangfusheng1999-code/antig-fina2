/**
 * @file reconstruct-dongwu-nav.mjs
 * @brief 东吴证券历史日线行情拉取、每日净值（NAV）与基金份额法 TWR 重建及 Firestore 入库脚本
 * @details 读取 exports/东吴证券 最新单户对账单 XLSX，从腾讯日线接口拉取全量 91 只标的未复权收盘价
 *          与沪深300/标普500基准指数，执行股份守恒/逆回购归零/期末净值三重护栏校验后，
 *          将紧凑净值曲线写入 broker_nav_curves 并回填 reconstructedTwr 摘要至 broker_statements。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    parseDongwuStatementXlsx,
    parseXlsxFirstSheetRows
} from '../src/services/dongwuStatementParser.js';
import {
    extractDongwuDailyLedger,
    reconstructDongwuNavSeries
} from '../src/services/dongwuNavReconstructor.js';
import { calculateXirr, summarizeBrokerLedger } from '../src/services/ledgerCalculator.js';
import { toFirestoreFields } from './sync-ibkr-to-firestore.mjs';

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
            const resp = await fetch(url, {
                ...options,
                signal: options.signal || AbortSignal.timeout(8000)
            });
            if (resp.ok || attempt === maxAttempts) return resp;
            lastError = new Error(`HTTP ${resp.status}`);
        } catch (err) {
            lastError = err;
        }
        if (attempt < maxAttempts) {
            await new Promise(resolve => setTimeout(resolve, 800 * attempt));
        }
    }
    throw new Error(`网络请求失败: ${lastError?.message || 'unknown error'}`);
}

/**
 * @brief 按最大并发度批量执行异步任务
 * @param {Array<*>} items 任务项集合
 * @param {number} concurrency 最大并发数
 * @param {Function} worker 异步处理回调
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
 * @brief 自动定位东吴对账单默认导出目录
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
            // 继续尝试下一个候选目录
        }
    }
    return DEFAULT_EXPORT_CANDIDATES[0];
}

/**
 * @brief 按 5 年分段切分日期窗口，避免触发腾讯单次 K 线接口 2000 条上限
 * @param {string} startDate 起始日期 YYYY-MM-DD
 * @param {string} endDate 结束日期 YYYY-MM-DD
 * @return {Array<{ beg: string, end: string }>} 日期区间数组
 */
function buildDateChunks(startDate, endDate) {
    const startYear = Number(startDate.slice(0, 4));
    const endYear = Number(endDate.slice(0, 4));
    if (endYear - startYear <= 6) {
        return [{ beg: startDate, end: endDate }];
    }
    const chunks = [];
    for (let y = startYear; y <= endYear; y += 5) {
        const beg = y === startYear ? startDate : `${y}-01-01`;
        const segEndYear = Math.min(endYear, y + 4);
        const end = segEndYear === endYear ? endDate : `${segEndYear}-12-31`;
        chunks.push({ beg, end });
    }
    return chunks;
}

/**
 * @brief 从腾讯证券 K 线接口拉取指定标的的未复权历史日收盘价序列
 * @details 第5个参数留空以严格获取未复权（除权除息当期真实价格）收盘价，与真实持股数对齐
 * @param {string} quoteSym 腾讯代码（如 sh600660 / sz002415 / sh000300 / us.INX）
 * @param {string} startDate 起始日期 YYYY-MM-DD
 * @param {string} endDate 截至日期 YYYY-MM-DD
 * @return {Promise<Map<string, number>>} 日期到未复权收盘价的映射表
 */
async function fetchTencentUnadjustedDaily(quoteSym, startDate, endDate) {
    const chunks = buildDateChunks(startDate, endDate);
    const priceMap = new Map();

    for (const chunk of chunks) {
        const endpoints = [
            `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=${encodeURIComponent(quoteSym)},day,${chunk.beg},${chunk.end},2000,`,
            `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(quoteSym)},day,${chunk.beg},${chunk.end},2000,`
        ];
        let json = null;
        let lastErr = null;
        for (const url of endpoints) {
            try {
                const resp = await fetchWithRetry(url, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                        'Referer': 'https://gu.qq.com/'
                    }
                });
                if (!resp.ok) {
                    lastErr = new Error(`HTTP ${resp.status}`);
                    continue;
                }
                const text = await resp.text();
                if (!text.trim().startsWith('{')) {
                    lastErr = new Error('Non-JSON response');
                    continue;
                }
                json = JSON.parse(text);
                break;
            } catch (err) {
                lastErr = err;
            }
        }
        if (!json) {
            throw new Error(`拉取 ${quoteSym} 日线失败: ${lastErr?.message || 'unknown error'}`);
        }
        const node = json?.data?.[quoteSym];
        const rows = node?.day || node?.qfqday || [];
        for (const item of rows) {
            const dt = String(item?.[0] || '').trim();
            const close = parseFloat(item?.[2]);
            if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && Number.isFinite(close) && close > 0) {
                priceMap.set(dt, close);
            }
        }
    }

    return priceMap;
}

/**
 * @brief 执行东吴历史每日净值与 TWR 重建及 Firestore 持久化主流程
 * @param {Object} [options={}] 运行选项
 * @param {string} [options.dir] 对账单 XLSX 目录
 * @param {boolean} [options.dryRun] 为 true 时仅校验并输出报告，不写入 Firestore
 * @return {Promise<Object>} 重建报告与校验结果
 */
export async function main(options = {}) {
    const targetDir = await resolveExportDir(options.dir || process.argv[2]);
    const projectId = String(process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
    const dryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

    const fileNames = (await fs.readdir(targetDir))
        .filter(name => name.toLowerCase().endsWith('.xlsx') && !name.startsWith('~$'))
        .sort();

    if (fileNames.length === 0) {
        throw new Error(`目录 ${targetDir} 下未找到任何东吴 XLSX 文件`);
    }

    // 选择周期跨度最广（最新截止日优先）的全量对账单文件
    const candidates = [];
    for (const fileName of fileNames) {
        const buf = await fs.readFile(path.join(targetDir, fileName));
        const [stmt, rows] = await Promise.all([
            parseDongwuStatementXlsx(buf, { fileName }),
            parseXlsxFirstSheetRows(buf)
        ]);
        candidates.push({ fileName, stmt, rows });
    }
    candidates.sort((a, b) =>
        String(b.stmt.period?.endDate || '').localeCompare(String(a.stmt.period?.endDate || '')) ||
        String(a.stmt.period?.startDate || '').localeCompare(String(b.stmt.period?.startDate || ''))
    );

    const target = candidates[0];
    const { stmt, rows, fileName } = target;
    console.log(`[Dongwu NAV] 使用全量对账单: ${fileName} (${stmt.period.startDate} ~ ${stmt.period.endDate})`);

    const dailyLedger = extractDongwuDailyLedger(rows, stmt.auditMeta?.ipoAliasMap || {});
    const symList = Array.from(dailyLedger.symbolMeta.values());
    console.log(`[Dongwu NAV] 识别历史交易标的 ${symList.length} 只，开始拉取未复权日线与基准指数...`);

    const [csi300Map, spxMap] = await Promise.all([
        fetchTencentUnadjustedDaily('sh000300', stmt.period.startDate, stmt.period.endDate),
        fetchTencentUnadjustedDaily('us.INX', stmt.period.startDate, stmt.period.endDate)
    ]);

    const priceMaps = new Map();
    const missingSymbols = [];
    await runWithConcurrency(symList, 6, async (item) => {
        try {
            const map = await fetchTencentUnadjustedDaily(item.quoteSym, item.firstDate, stmt.period.endDate);
            priceMaps.set(item.sym, map);
            if (map.size === 0) {
                missingSymbols.push(item);
            }
        } catch (err) {
            missingSymbols.push({ ...item, err: err.message });
        }
    });

    console.log(`[Dongwu NAV] 日线行情拉取完成：覆盖 ${symList.length - missingSymbols.length}/${symList.length} 只，沪深300=${csi300Map.size}日，标普500=${spxMap.size}日`);
    if (missingSymbols.length > 0) {
        console.warn('[Dongwu NAV] 缺失日线的标的:', missingSymbols.map(m => `${m.sym}(${m.name})`).join(', '));
    }

    const result = reconstructDongwuNavSeries({
        dailyLedger,
        priceMaps,
        benchmarkMaps: { csi300: csi300Map, spx: spxMap },
        officialOpenPositions: stmt.openPositions,
        officialEndingNav: stmt.summary.endingNav,
        startDate: stmt.period.startDate,
        endDate: stmt.period.endDate
    });

    const { guardrails, summary, series } = result;
    const ledgerSummary = summarizeBrokerLedger([stmt], stmt.entries);
    const accXirr = ledgerSummary.primaryAccount?.xirrPct ?? calculateXirr([]);

    console.log('=== 东吴历史净值重建三重护栏 ===');
    console.log(`  Share mismatches: ${guardrails.shareMismatches.length}`);
    console.log(`  Final repoOut: ${guardrails.finalRepoOut}`);
    console.log(`  Reconstructed endingNav: ${guardrails.reconstructedEndingNav} vs Official: ${guardrails.officialEndingNav} | Nav diff: ${guardrails.navDiff.toFixed(2)}`);

    if (!guardrails.passed) {
        throw new Error(`东吴历史净值重建护栏校验失败: shareMismatches=${guardrails.shareMismatches.length}, finalRepoOut=${guardrails.finalRepoOut}, navDiff=${guardrails.navDiff}`);
    }

    console.log('=== 东吴双口径年化对比 ===');
    console.log(`  统计周期: ${summary.startDate} ~ ${summary.endDate} (${summary.spanDays}天, 有效日线 ${summary.pointCount} 个)`);
    console.log(`  资金加权年化 (XIRR): ${accXirr !== null ? `${accXirr.toFixed(2)}%` : '--'}`);
    console.log(`  时间加权年化 (TWR 净值法): ${summary.annualizedTwrPct.toFixed(2)}% (累计 ${summary.cumulativeTwrPct.toFixed(2)}%, 单位净值 ${summary.finalUnitNav})`);
    console.log(`  历史最大回撤: ${summary.maxDrawdownPct.toFixed(2)}% (${summary.maxDrawdownPeakDate} -> ${summary.maxDrawdownTroughDate})`);
    console.log(`  同期沪深300: 累计 ${summary.csi300CumulativePct.toFixed(2)}% / 年化 ${summary.csi300AnnualizedPct.toFixed(2)}%`);
    console.log(`  同期标普500: 累计 ${summary.spxCumulativePct.toFixed(2)}% / 年化 ${summary.spxAnnualizedPct.toFixed(2)}%`);
    console.log('=== 逐年净值法收益对照 ===');
    for (const yr of summary.annualReturns) {
        console.log(
            `  ${yr.year} | 期初=${yr.beginningNav.toFixed(0).padStart(7)} | 净转入=${yr.netDeposits.toFixed(0).padStart(8)} | 期末=${yr.endingNav.toFixed(0).padStart(7)} | 盈亏=${yr.profit.toFixed(0).padStart(8)} | 账户TWR=${(yr.twrPct >= 0 ? '+' : '') + yr.twrPct.toFixed(2).padStart(6)}% | 沪深300=${(yr.csi300Pct >= 0 ? '+' : '') + yr.csi300Pct.toFixed(2).padStart(6)}% | 标普500=${(yr.spxPct >= 0 ? '+' : '') + yr.spxPct.toFixed(2).padStart(6)}% | 回撤=${yr.maxDrawdownPct.toFixed(2)}%`
        );
    }

    const seriesJson = JSON.stringify(series);
    console.log(`[Dongwu NAV] seriesJson 体积: ${(seriesJson.length / 1024).toFixed(1)} KB`);

    if (dryRun) {
        return { ...result, xirrPct: accXirr, persisted: false };
    }

    const now = new Date();
    const stmtDocId = `${stmt.accountId}_${stmt.period.startDate}_${stmt.period.endDate}`;
    const stmtPatchUrl = `${baseUrl}/broker_statements/${encodeURIComponent(stmtDocId)}?updateMask.fieldPaths=reconstructedTwr&updateMask.fieldPaths=updatedAt`;
    const stmtResp = await fetchWithRetry(stmtPatchUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            fields: toFirestoreFields({
                reconstructedTwr: summary,
                updatedAt: now
            })
        })
    });
    if (!stmtResp.ok) {
        const errText = await stmtResp.text();
        throw new Error(`写入 broker_statements/${stmtDocId} 失败: HTTP ${stmtResp.status} ${errText}`);
    }

    const curveDocId = stmt.accountId;
    const curveUrl = `${baseUrl}/broker_nav_curves/${encodeURIComponent(curveDocId)}`;
    const curvePayload = {
        broker: 'DONGWU',
        account: '东吴证券',
        accountId: stmt.accountId,
        startDate: summary.startDate,
        endDate: summary.endDate,
        pointCount: series.length,
        summary,
        seriesJson,
        updatedAt: now
    };
    const curveResp = await fetchWithRetry(curveUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreFields(curvePayload) })
    });
    if (!curveResp.ok) {
        const errText = await curveResp.text();
        throw new Error(`写入 broker_nav_curves/${curveDocId} 失败: HTTP ${curveResp.status} ${errText}`);
    }

    console.log(`[Dongwu NAV] Firestore 持久化成功: broker_statements/${stmtDocId} (HTTP ${stmtResp.status}) & broker_nav_curves/${curveDocId} (HTTP ${curveResp.status})`);
    return { ...result, xirrPct: accXirr, persisted: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error('[Dongwu NAV] Failed:', err.message);
        process.exit(1);
    });
}

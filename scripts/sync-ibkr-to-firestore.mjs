/**
 * @file sync-ibkr-to-firestore.mjs
 * @brief GitHub Actions / 本机定时拉取 IBKR Flex 持仓并同步至 Firestore 的独立脚本
 * @details 仅使用 Node 22 原生 fetch，通过 Firestore REST API 更新 IBKR 账户持仓并刷新当日资产快照
 */
import { pathToFileURL } from 'node:url';
import {
    parseIbkrFlexXml,
    diagnoseIbkrFlexXml,
    computeAccountDiff
} from '../src/services/accountSyncService.js';
import { calculateAssetsTotals } from '../src/services/snapshotCalculator.js';

const DEFAULT_PROJECT_ID = 'antig-fina2git-22242749-2e386';

/**
 * @brief 将 JavaScript 值编码为 Firestore REST API Value 对象
 * @param {*} value 原始 JS 值
 * @return {Object} Firestore Value 结构
 */
export function toFirestoreValue(value) {
    if (value === null || value === undefined) {
        return { nullValue: null };
    }
    if (typeof value === 'boolean') {
        return { booleanValue: value };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return { doubleValue: 0 };
        return Number.isInteger(value)
            ? { integerValue: String(value) }
            : { doubleValue: value };
    }
    if (value instanceof Date) {
        return { timestampValue: value.toISOString() };
    }
    if (typeof value === 'string') {
        return { stringValue: value };
    }
    if (Array.isArray(value)) {
        return { arrayValue: { values: value.map(toFirestoreValue) } };
    }
    if (typeof value === 'object') {
        const fields = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) {
                fields[k] = toFirestoreValue(v);
            }
        }
        return { mapValue: { fields } };
    }
    return { stringValue: String(value) };
}

/**
 * @brief 将 Firestore REST API Value 对象解码为 JavaScript 原生值
 * @param {Object} fsVal Firestore Value 对象
 * @return {*} 解码后的 JS 值
 */
export function fromFirestoreValue(fsVal) {
    if (!fsVal || typeof fsVal !== 'object') return null;
    if ('nullValue' in fsVal) return null;
    if ('booleanValue' in fsVal) return Boolean(fsVal.booleanValue);
    if ('integerValue' in fsVal) return Number(fsVal.integerValue);
    if ('doubleValue' in fsVal) return Number(fsVal.doubleValue);
    if ('timestampValue' in fsVal) return fsVal.timestampValue;
    if ('stringValue' in fsVal) return fsVal.stringValue;
    if ('arrayValue' in fsVal) {
        return (fsVal.arrayValue?.values || []).map(fromFirestoreValue);
    }
    if ('mapValue' in fsVal) {
        const out = {};
        for (const [k, v] of Object.entries(fsVal.mapValue?.fields || {})) {
            out[k] = fromFirestoreValue(v);
        }
        return out;
    }
    return null;
}

/**
 * @brief 将 Firestore REST 文档解码为扁平对象（含 id）
 * @param {Object} doc Firestore REST 文档对象
 * @return {Object} 标准业务对象
 */
export function fromFirestoreDoc(doc) {
    const id = String(doc?.name || '').split('/').pop() || '';
    const obj = { id };
    for (const [k, v] of Object.entries(doc?.fields || {})) {
        obj[k] = fromFirestoreValue(v);
    }
    return obj;
}

/**
 * @brief 将普通 JS 对象编码为 Firestore REST fields 映射
 * @param {Object} obj 普通业务对象（自动忽略 id 与 undefined）
 * @return {Object} Firestore fields 对象
 */
export function toFirestoreFields(obj) {
    const fields = {};
    for (const [k, v] of Object.entries(obj || {})) {
        if (k === 'id' || v === undefined) continue;
        fields[k] = toFirestoreValue(v);
    }
    return fields;
}

/**
 * @brief 从 XML 字符串中提取指定标签文本
 * @param {string} xml XML 原文
 * @param {string} tagName 标签名
 * @return {string} 标签内容
 */
function extractTag(xml, tagName) {
    const match = String(xml || '').match(new RegExp(`<${tagName}>([^<]*)</${tagName}>`, 'i'));
    return match ? match[1].trim() : '';
}

/**
 * @brief 带退避重试的网络请求包装函数，自动恢复瞬时连接中断
 * @param {string} url 目标请求 URL
 * @param {RequestInit} [options={}] fetch 请求配置
 * @param {number} [maxAttempts=3] 最大尝试次数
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
                await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
            }
        }
    }
    const detail = lastError?.cause?.code || lastError?.message || 'network error';
    throw new Error(`网络请求失败 (${detail})`);
}

/**
 * @brief 通过 IBKR Flex Web Service 拉取最新 XML 报表（兼容 ndcdyn 与 gdcdyn 端点）
 * @param {string} token IBKR Flex Token
 * @param {string} queryId IBKR Flex Query ID
 * @return {Promise<string>} 完整 Flex XML 字符串
 */
async function fetchIbkrXml(token, queryId) {
    const headers = {
        'User-Agent': 'Java/1.8.0_202',
        'Accept': 'application/xml, text/xml, */*'
    };
    const sendBases = [
        'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest',
        'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest'
    ];

    let sendXml = null;
    let lastStatus = null;

    for (const base of sendBases) {
        const url = `${base}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
        const resp = await fetchWithRetry(url, { headers });
        if (resp.ok) {
            sendXml = await resp.text();
            break;
        }
        lastStatus = resp.status;
    }

    if (!sendXml) {
        throw new Error(`IBKR SendRequest HTTP ${lastStatus || 500}`);
    }

    if (extractTag(sendXml, 'Status') !== 'Success') {
        const errCode = extractTag(sendXml, 'ErrorCode');
        const errMsg = extractTag(sendXml, 'ErrorMessage') || 'IBKR 请求失败';
        throw new Error(`IBKR 错误 (${errCode}): ${errMsg}`);
    }

    const refCode = extractTag(sendXml, 'ReferenceCode');
    const getBase = extractTag(sendXml, 'Url')
        || 'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement';
    const getUrl = `${getBase}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(refCode)}&v=3`;

    for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 1500 : 2500));
        const resp = await fetchWithRetry(getUrl, { headers });
        if (!resp.ok) {
            throw new Error(`IBKR GetStatement HTTP ${resp.status}`);
        }
        const text = await resp.text();
        const errCode = extractTag(text, 'ErrorCode');
        if (errCode === '1019' || /in progress/i.test(text)) {
            continue;
        }
        if (extractTag(text, 'Status') === 'Fail') {
            throw new Error(`IBKR GetStatement 错误 (${errCode}): ${extractTag(text, 'ErrorMessage')}`);
        }
        return text;
    }

    throw new Error('IBKR 报表生成超时');
}

/**
 * @brief 通过 Firestore REST API 读取集合内全部文档
 * @param {string} baseUrl Firestore 文档根 URL
 * @param {string} collectionName 集合名称
 * @return {Promise<Array<Object>>} 解码后的文档对象数组
 */
async function listFirestoreCollection(baseUrl, collectionName) {
    const docs = [];
    let pageToken = '';

    do {
        const url = `${baseUrl}/${collectionName}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const resp = await fetchWithRetry(url);
        if (!resp.ok) {
            throw new Error(`Firestore 读取 ${collectionName} 失败: HTTP ${resp.status}`);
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
 * @brief 获取最新人民币汇率（OpenER API，失败时回退默认汇率）
 * @return {Promise<{ USD: number, HKD: number, CNY: number }>} 汇率映射
 */
async function fetchRates() {
    const fallback = { USD: 7.25, HKD: 0.93, CNY: 1.0 };
    try {
        const resp = await fetchWithRetry('https://open.er-api.com/v6/latest/CNY');
        if (!resp.ok) return fallback;
        const data = await resp.json();
        const usd = data?.rates?.USD;
        const hkd = data?.rates?.HKD;
        if (!usd || !hkd) return fallback;
        return { USD: 1 / usd, HKD: 1 / hkd, CNY: 1.0 };
    } catch {
        return fallback;
    }
}

/**
 * @brief 执行 IBKR 定时同步主流程
 */
export async function main() {
    const token = String(process.env.IBKR_FLEX_TOKEN || '').trim();
    const queryId = String(process.env.IBKR_FLEX_QUERY_ID || '').trim();
    const projectId = String(process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
    const dryRun = process.env.DRY_RUN === 'true';

    if (!token || !queryId) {
        throw new Error('缺少环境变量 IBKR_FLEX_TOKEN 或 IBKR_FLEX_QUERY_ID');
    }

    const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
    console.log(`[IBKR Sync] Fetching Flex Query ${queryId}...`);
    const xml = await fetchIbkrXml(token, queryId);
    const stmtTag = xml.match(/<FlexStatement\b[^>]*>/i)?.[0] || '';
    const toDate = stmtTag.match(/toDate="([^"]*)"/i)?.[1] || 'unknown';
    const whenGen = stmtTag.match(/whenGenerated="([^"]*)"/i)?.[1] || 'unknown';
    console.log(`[IBKR Sync] Statement date=${toDate}, generated=${whenGen}`);
    const incomingItems = parseIbkrFlexXml(xml, 'IBKR');
    const targetAccount = incomingItems[0]?.account || 'IBKR';
    console.log(`[IBKR Sync] Target account=${targetAccount}`);

    if (incomingItems.length === 0) {
        const diag = diagnoseIbkrFlexXml(xml);
        throw new Error(diag.message);
    }

    const existingAssets = await listFirestoreCollection(baseUrl, 'assets');
    const diff = computeAccountDiff(existingAssets, incomingItems, targetAccount);
    console.log(`[IBKR Sync] Diff summary -> added: ${diff.added.length}, updated: ${diff.updated.length}, unchanged: ${diff.unchanged.length}, removed: ${diff.removed.length}`);

    if (dryRun) {
        console.log('[IBKR Sync] DRY_RUN=true, skipping Firestore writes.');
        return;
    }

    const now = new Date();
    for (const item of diff.added) {
        const resp = await fetchWithRetry(`${baseUrl}/assets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fields: toFirestoreFields({
                    ...item,
                    createdAt: now,
                    updatedAt: now
                })
            })
        });
        if (!resp.ok) {
            throw new Error(`新增资产 ${item.name} 失败: HTTP ${resp.status}`);
        }
    }

    for (const { existing, incoming } of diff.updated) {
        const merged = {
            ...existing,
            ...incoming,
            createdAt: existing.createdAt ? new Date(existing.createdAt) : now,
            updatedAt: now
        };
        const resp = await fetchWithRetry(`${baseUrl}/assets/${encodeURIComponent(existing.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: toFirestoreFields(merged) })
        });
        if (!resp.ok) {
            throw new Error(`更新资产 ${incoming.name} 失败: HTTP ${resp.status}`);
        }
    }

    for (const oldAsset of diff.removed) {
        const resp = await fetchWithRetry(`${baseUrl}/assets/${encodeURIComponent(oldAsset.id)}`, {
            method: 'DELETE'
        });
        if (!resp.ok) {
            throw new Error(`移除清仓资产 ${oldAsset.name} 失败: HTTP ${resp.status}`);
        }
    }

    // 同步完成后重新汇总并刷新北京时间今日快照（保留 netFlowCNY）
    const [latestAssets, rates] = await Promise.all([
        listFirestoreCollection(baseUrl, 'assets'),
        fetchRates()
    ]);
    const totals = calculateAssetsTotals(latestAssets, rates);
    const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());

    let netFlowCNY = 0;
    const snapGetResp = await fetchWithRetry(`${baseUrl}/asset_snapshots/${dateKey}`);
    if (snapGetResp.ok) {
        const existingSnap = fromFirestoreDoc(await snapGetResp.json());
        const existingFlow = Number(existingSnap.netFlowCNY);
        if (Number.isFinite(existingFlow)) netFlowCNY = existingFlow;
    }

    const snapPatchResp = await fetchWithRetry(`${baseUrl}/asset_snapshots/${dateKey}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            fields: toFirestoreFields({
                date: dateKey,
                totalCNY: totals.totalCNY,
                byMarket: totals.byMarket,
                rates,
                netFlowCNY,
                assetCount: totals.assetCount,
                source: 'ibkr_actions',
                updatedAt: new Date()
            })
        })
    });
    if (!snapPatchResp.ok) {
        throw new Error(`更新今日快照 ${dateKey} 失败: HTTP ${snapPatchResp.status}`);
    }

    console.log(`[IBKR Sync] Completed! Snapshot ${dateKey} totalCNY=${totals.totalCNY}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error('[IBKR Sync] Failed:', err.message);
        process.exit(1);
    });
}

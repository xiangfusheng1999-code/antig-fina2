/**
 * @file ledgerService.js
 * @brief Firestore 官方券商报表与流水账本持久化服务
 * @details 管理 broker_statements（官方区间净值锚点）与 broker_ledger（幂等去重流水）集合，并导出账本汇总方法
 */
import {
    collection,
    doc,
    getDocs,
    writeBatch,
    serverTimestamp
} from 'firebase/firestore';
import { db } from './firebase.js';
import {
    summarizeBrokerLedger,
    buildHoldingsAccountAudit,
    calculateXirr,
    computePortfolioCombinedAudit
} from './ledgerCalculator.js';
import { formatAccountName, extractAccountSuffix } from './accountSyncService.js';

const STATEMENTS_COLLECTION = 'broker_statements';
const LEDGER_COLLECTION = 'broker_ledger';
const NAV_CURVES_COLLECTION = 'broker_nav_curves';
const BATCH_LIMIT = 400;

/**
 * @brief 获取官方报表集合引用
 * @return {import('firebase/firestore').CollectionReference} 集合引用
 */
function getStatementsCollection() {
    return collection(db, STATEMENTS_COLLECTION);
}

/**
 * @brief 获取流水账本集合引用
 * @return {import('firebase/firestore').CollectionReference} 集合引用
 */
function getLedgerCollection() {
    return collection(db, LEDGER_COLLECTION);
}

/**
 * @brief 获取重建历史净值曲线集合引用
 * @return {import('firebase/firestore').CollectionReference} 集合引用
 */
function getNavCurvesCollection() {
    return collection(db, NAV_CURVES_COLLECTION);
}

/**
 * @brief 去除对象中值为 undefined 的字段，防止 Firestore writeBatch 报错
 * @param {Object} obj 原始对象
 * @return {Object} 清理后的对象
 */
function stripUndefinedFields(obj = {}) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) {
            out[k] = v;
        }
    }
    return out;
}

/**
 * @brief 分批幂等写入文档集合（单批不超过 400 条）
 * @param {import('firebase/firestore').CollectionReference} colRef 目标集合引用
 * @param {Array<{ id: string, data: Object }>} records 待写入文档数组
 * @return {Promise<number>} 实际写入文档数
 */
async function batchMergeSet(colRef, records = []) {
    if (records.length === 0) return 0;
    let batch = writeBatch(db);
    let count = 0;

    for (const rec of records) {
        const docRef = doc(colRef, rec.id);
        batch.set(docRef, {
            ...stripUndefinedFields(rec.data),
            updatedAt: serverTimestamp()
        }, { merge: true });
        count += 1;
        if (count % BATCH_LIMIT === 0) {
            await batch.commit();
            batch = writeBatch(db);
        }
    }

    if (count % BATCH_LIMIT !== 0) {
        await batch.commit();
    }
    return count;
}

/**
 * @brief 券商流水账本与对账报表存取服务
 */
export const ledgerService = {
    /**
     * @brief 读取云端保存的全部官方区间报表摘要
     * @return {Promise<Array<Object>>} 报表摘要数组
     */
    async getStatements() {
        const snapshot = await getDocs(getStatementsCollection());
        return snapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
        }));
    },

    /**
     * @brief 读取云端保存的全部券商明细流水
     * @return {Promise<Array<Object>>} 流水条目数组
     */
    async getLedger() {
        const snapshot = await getDocs(getLedgerCollection());
        return snapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
        }));
    },

    /**
     * @brief 读取云端保存的历史重建净值曲线与基准对比序列
     * @return {Promise<Array<Object>>} 标准化净值曲线对象数组
     */
    async getNavCurves() {
        const snapshot = await getDocs(getNavCurvesCollection());
        return snapshot.docs.map(docSnap => {
            const raw = docSnap.data() || {};
            let series = [];
            if (typeof raw.seriesJson === 'string' && raw.seriesJson) {
                try {
                    const parsed = JSON.parse(raw.seriesJson);
                    if (Array.isArray(parsed)) {
                        series = parsed;
                    }
                } catch {
                    series = [];
                }
            } else if (Array.isArray(raw.series)) {
                series = raw.series;
            }
            return {
                id: docSnap.id,
                broker: raw.broker || '',
                account: raw.account || '',
                accountId: raw.accountId || docSnap.id,
                startDate: raw.startDate || '',
                endDate: raw.endDate || '',
                pointCount: Number(raw.pointCount) || series.length,
                summary: raw.summary || null,
                series
            };
        });
    },

    /**
     * @brief 幂等保存官方报表区间摘要与去重后的流水明细至云端 Firestore
     * @param {Array<Object>} statements 解析后的报表数组
     * @param {Array<Object>} entries 去重后的流水条目数组
     * @return {Promise<{ statementCount: number, ledgerCount: number }>} 写入数量统计
     */
    async saveStatementsAndLedger(statements = [], entries = []) {
        const stmtRecords = statements.map(stmt => {
            const startDate = stmt.startDate || stmt.period?.startDate || 'start';
            const endDate = stmt.endDate || stmt.period?.endDate || 'end';
            const accountId = stmt.accountId || 'UNKNOWN';
            const rawBrokerName = stmt.broker === 'DONGWU' ? '东吴证券' : (stmt.broker || 'IBKR');
            const idSuffix = accountId !== 'UNKNOWN' ? extractAccountSuffix(accountId) : '';
            const canonicalAccount = formatAccountName(stmt.account || rawBrokerName, idSuffix);
            const summary = stmt.summary || stmt;
            return {
                id: `${accountId}_${startDate}_${endDate}`,
                data: {
                    broker: stmt.broker || 'IBKR',
                    account: canonicalAccount,
                    accountId,
                    baseCurrency: stmt.baseCurrency || 'USD',
                    startDate,
                    endDate,
                    generatedAt: stmt.generatedAt || '',
                    beginningNav: summary.beginningNav || 0,
                    endingNav: summary.endingNav || 0,
                    twrPct: summary.twrPct ?? null,
                    beginningCash: summary.beginningCash || 0,
                    endingCash: summary.endingCash || 0,
                    endingCashByCurrency: summary.endingCashByCurrency || {},
                    navChange: summary.navChange || {},
                    stockPerformance: summary.stockPerformance || [],
                    tradeRecords: stmt.tradeRecords || summary.tradeRecords || [],
                    fxMtmTotal: summary.fxMtmTotal || 0,
                    reconstructedTwr: stmt.reconstructedTwr || summary.reconstructedTwr || undefined,
                    openPositionCount: stmt.openPositions?.length ?? stmt.openPositionCount ?? 0,
                    entryCount: stmt.entries?.length ?? stmt.entryCount ?? 0
                }
            };
        });

        const ledgerRecords = entries.map(entry => ({
            id: entry.id,
            data: entry
        }));

        const statementCount = await batchMergeSet(getStatementsCollection(), stmtRecords);
        const ledgerCount = await batchMergeSet(getLedgerCollection(), ledgerRecords);
        return { statementCount, ledgerCount };
    }
};

export {
    summarizeBrokerLedger,
    buildHoldingsAccountAudit,
    calculateXirr,
    computePortfolioCombinedAudit
};

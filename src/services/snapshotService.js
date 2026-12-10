/**
 * @file snapshotService.js
 * @brief 资产快照 Firestore 持久化与实时订阅服务
 * @details 管理 asset_snapshots 集合（以 YYYY-MM-DD 为文档 ID），并导出日/月/年收益聚合方法
 */
import {
    collection,
    doc,
    getDocs,
    getDoc,
    setDoc,
    deleteDoc,
    writeBatch,
    onSnapshot,
    query,
    orderBy,
    serverTimestamp
} from 'firebase/firestore';
import { db } from './firebase.js';
import {
    getLocalDateKey,
    calculateAssetsTotals,
    normalizeSnapshots,
    filterSnapshotsByRange,
    calculateProfitSeries,
    calculateAnnualizedStats
} from './snapshotCalculator.js';

const SNAPSHOTS_COLLECTION = 'asset_snapshots';
const BATCH_LIMIT = 450;

/**
 * @brief 获取 asset_snapshots 集合引用
 * @return {import('firebase/firestore').CollectionReference} 集合引用
 */
function getSnapshotsCollection() {
    return collection(db, SNAPSHOTS_COLLECTION);
}

/**
 * @brief 规范化单条快照文档对象
 * @param {string} id 文档 ID（日期键）
 * @param {Object} data Firestore 文档字段
 * @return {Object} 标准化快照对象
 */
function mapSnapshotDoc(id, data = {}) {
    return {
        id,
        date: data.date || id,
        totalCNY: Number(data.totalCNY) || 0,
        byMarket: data.byMarket || {},
        rates: data.rates || {},
        netFlowCNY: Number(data.netFlowCNY) || 0,
        assetCount: Number(data.assetCount) || 0,
        source: data.source || 'auto',
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || data.updatedAt || null
    };
}

/**
 * @brief 资产快照存取服务
 */
export const snapshotService = {
    _unsubscribe: null,

    /**
     * @brief 获取全部历史快照（按日期升序）
     * @return {Promise<Array<Object>>} 快照数组
     */
    async getAll() {
        const q = query(getSnapshotsCollection(), orderBy('date', 'asc'));
        const snapshot = await getDocs(q);
        return snapshot.docs.map(docSnap => mapSnapshotDoc(docSnap.id, docSnap.data()));
    },

    /**
     * @brief 获取指定日期的快照
     * @param {string} dateKey 日期键（YYYY-MM-DD）
     * @return {Promise<Object|null>} 快照对象或 null
     */
    async getByDate(dateKey) {
        if (!dateKey) return null;
        const docRef = doc(getSnapshotsCollection(), dateKey);
        const docSnap = await getDoc(docRef);
        return docSnap.exists() ? mapSnapshotDoc(docSnap.id, docSnap.data()) : null;
    },

    /**
     * @brief 保存或覆盖指定日期的资产快照（传入 byMarket 时整文档覆写以清理历史旧市场键）
     * @param {Object} payload 快照数据（至少包含 date 与 totalCNY）
     * @param {Object} [options={}] 保存选项
     * @param {boolean} [options.preserveNetFlow=false] 是否保留已有文档中的 netFlowCNY
     * @return {Promise<string>} 保存后的日期键
     */
    async saveSnapshot(payload, options = {}) {
        const { preserveNetFlow = false } = options;
        const dateKey = payload?.date || getLocalDateKey();
        const docRef = doc(getSnapshotsCollection(), dateKey);

        let netFlowCNY = Number(payload.netFlowCNY);
        if (!Number.isFinite(netFlowCNY)) netFlowCNY = 0;

        const hasByMarket = Boolean(payload.byMarket && typeof payload.byMarket === 'object');
        let existingData = null;
        if (preserveNetFlow || hasByMarket) {
            const existing = await getDoc(docRef);
            if (existing.exists()) {
                existingData = existing.data() || {};
            }
        }

        if (preserveNetFlow && existingData) {
            const existingFlow = Number(existingData.netFlowCNY);
            if (Number.isFinite(existingFlow)) {
                netFlowCNY = existingFlow;
            }
        }

        const record = {
            date: dateKey,
            totalCNY: Math.round((Number(payload.totalCNY) || 0) * 100) / 100,
            netFlowCNY: Math.round(netFlowCNY * 100) / 100,
            source: payload.source || 'manual',
            updatedAt: serverTimestamp()
        };

        if (hasByMarket) {
            // 在内存中继承必要顶层字段后整文档覆写，彻底清除 byMarket 中遗留的旧键
            record.byMarket = payload.byMarket;
            if (payload.rates && typeof payload.rates === 'object') {
                record.rates = payload.rates;
            } else if (existingData?.rates && typeof existingData.rates === 'object') {
                record.rates = existingData.rates;
            }
            if (payload.assetCount !== undefined) {
                record.assetCount = Number(payload.assetCount) || 0;
            } else if (existingData?.assetCount !== undefined) {
                record.assetCount = Number(existingData.assetCount) || 0;
            }
            await setDoc(docRef, record);
        } else {
            if (payload.rates && typeof payload.rates === 'object') {
                record.rates = payload.rates;
            }
            if (payload.assetCount !== undefined) {
                record.assetCount = Number(payload.assetCount) || 0;
            }
            await setDoc(docRef, record, { merge: true });
        }

        return dateKey;
    },

    /**
     * @brief 删除指定日期的快照
     * @param {string} dateKey 日期键（YYYY-MM-DD）
     * @return {Promise<boolean>} 是否成功删除
     */
    async deleteSnapshot(dateKey) {
        if (!dateKey) return false;
        const docRef = doc(getSnapshotsCollection(), dateKey);
        await deleteDoc(docRef);
        return true;
    },

    /**
     * @brief 批量导入历史快照（用于补录或备份恢复）
     * @param {Array<Object>} rows 快照条目数组（每项需包含 date、totalCNY，可选 netFlowCNY）
     * @return {Promise<number>} 实际导入的条数
     */
    async bulkImport(rows = []) {
        const validRows = normalizeSnapshots(rows);
        if (validRows.length === 0) return 0;

        const colRef = getSnapshotsCollection();
        let batch = writeBatch(db);
        let count = 0;

        for (const row of validRows) {
            const docRef = doc(colRef, row.date);
            batch.set(docRef, {
                date: row.date,
                totalCNY: Math.round(row.totalCNY * 100) / 100,
                netFlowCNY: Math.round((Number(row.netFlowCNY) || 0) * 100) / 100,
                byMarket: row.byMarket || {},
                rates: row.rates || {},
                assetCount: Number(row.assetCount) || 0,
                source: row.source || 'import',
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
    },

    /**
     * @brief 实时订阅历史快照变化（自动清理旧订阅）
     * @param {Function} callback 快照变更回调，接收升序快照数组
     * @return {Function} 取消订阅函数
     */
    subscribe(callback) {
        this.unsubscribe();
        const q = query(getSnapshotsCollection(), orderBy('date', 'asc'));

        this._unsubscribe = onSnapshot(q, (snapshot) => {
            const list = snapshot.docs.map(docSnap => mapSnapshotDoc(docSnap.id, docSnap.data()));
            callback(list);
        }, (error) => {
            console.error('Snapshot subscription error:', error);
        });

        return this._unsubscribe;
    },

    /**
     * @brief 取消当前快照实时订阅
     */
    unsubscribe() {
        if (this._unsubscribe) {
            this._unsubscribe();
            this._unsubscribe = null;
        }
    }
};

/**
 * @brief 根据当前资产与汇率自动写入/更新今日快照（保留今日已填写的净转入）
 * @param {Array<Object>} assets 当前全部资产
 * @param {Object} rates 当前汇率映射
 * @param {string} [source='auto'] 快照来源标识
 * @return {Promise<Object|null>} 写入后的汇总对象；无资产时返回 null
 */
export async function recordTodaySnapshot(assets = [], rates = {}, source = 'auto') {
    if (!assets || assets.length === 0) {
        return null;
    }

    const date = getLocalDateKey();
    const { totalCNY, byMarket, assetCount } = calculateAssetsTotals(assets, rates);

    await snapshotService.saveSnapshot({
        date,
        totalCNY,
        byMarket,
        rates,
        assetCount,
        source
    }, { preserveNetFlow: true });

    return { date, totalCNY, byMarket, assetCount };
}

export {
    getLocalDateKey,
    calculateAssetsTotals,
    normalizeSnapshots,
    filterSnapshotsByRange,
    calculateProfitSeries,
    calculateAnnualizedStats
};

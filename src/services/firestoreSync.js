/**
 * @file firestoreSync.js
 * @brief Firestore 公共资产与云端设置同步服务
 * @details 负责 assets 集合 CRUD、实时订阅，以及 app_settings/global 云端配置持久化
 */
import {
    collection,
    doc,
    getDocs,
    getDocsFromServer,
    getDoc,
    getDocFromServer,
    addDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    onSnapshot,
    query,
    orderBy,
    serverTimestamp
} from 'firebase/firestore';
import { db } from './firebase.js';

const ASSETS_COLLECTION = 'assets';
const SETTINGS_COLLECTION = 'app_settings';
const GLOBAL_SETTINGS_DOC = 'global';
const BATCH_LIMIT = 450;

function getAssetsCollection() {
    return collection(db, ASSETS_COLLECTION);
}

/**
 * @brief 优先从 Firestore 服务端拉取查询集合，避免移动端恢复后读到过时离线缓存；离线时自动回退本地缓存
 * @param {import('firebase/firestore').Query} q Firestore 查询对象
 * @return {Promise<import('firebase/firestore').QuerySnapshot>} 查询快照
 */
async function getDocsPreferServer(q) {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        try {
            return await getDocsFromServer(q);
        } catch {
            // 网络不可用或服务端超时，回退默认读取以利用离线缓存
        }
    }
    return await getDocs(q);
}

/**
 * @brief 优先从 Firestore 服务端读取单条文档，离线时自动回退本地缓存
 * @param {import('firebase/firestore').DocumentReference} docRef 文档引用
 * @return {Promise<import('firebase/firestore').DocumentSnapshot>} 文档快照
 */
async function getDocPreferServer(docRef) {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        try {
            return await getDocFromServer(docRef);
        } catch {
            // 网络不可用或服务端超时，回退默认读取
        }
    }
    return await getDoc(docRef);
}

/**
 * @brief 清理待写入 Firestore 的资产字段（剔除 id 与 undefined 值）
 * @param {Object} asset 原始资产对象
 * @return {Object} 可安全写入 Firestore 的字段对象
 */
export function sanitizeAssetPayload(asset = {}) {
    const cleaned = {};
    for (const [k, v] of Object.entries(asset || {})) {
        if (k === 'id' || v === undefined) continue;
        cleaned[k] = v;
    }
    return {
        ...cleaned,
        quantity: parseFloat(asset?.quantity) || 0,
        price: parseFloat(asset?.price) || 0
    };
}

/**
 * Firestore Asset Service - 公共同步
 */
export const firestoreAssetService = {
    /**
     * 获取所有资产
     */
    async getAll() {
        try {
            const q = query(getAssetsCollection(), orderBy('createdAt', 'desc'));
            const snapshot = await getDocsPreferServer(q);
            return snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            }));
        } catch (error) {
            console.error('Firestore getAll error:', error);
            throw error;
        }
    },

    /**
     * 获取单个资产
     */
    async getById(id) {
        try {
            const docRef = doc(getAssetsCollection(), id);
            const docSnap = await getDocPreferServer(docRef);
            if (docSnap.exists()) {
                return { id: docSnap.id, ...docSnap.data() };
            }
            return null;
        } catch (error) {
            console.error('Firestore getById error:', error);
            throw error;
        }
    },

    /**
     * 添加资产
     */
    async add(asset) {
        try {
            const docRef = await addDoc(getAssetsCollection(), {
                ...sanitizeAssetPayload(asset),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            return docRef.id;
        } catch (error) {
            console.error('Firestore add error:', error);
            throw error;
        }
    },

    /**
     * 更新资产
     */
    async update(id, asset) {
        try {
            const docRef = doc(getAssetsCollection(), id);
            await updateDoc(docRef, {
                ...sanitizeAssetPayload(asset),
                updatedAt: serverTimestamp()
            });
            return true;
        } catch (error) {
            console.error('Firestore update error:', error);
            throw error;
        }
    },

    /**
     * 删除资产
     */
    async delete(id) {
        try {
            const docRef = doc(getAssetsCollection(), id);
            await deleteDoc(docRef);
            return true;
        } catch (error) {
            console.error('Firestore delete error:', error);
            throw error;
        }
    },

    /**
     * 批量添加资产
     */
    async bulkAdd(assets) {
        try {
            const assetsRef = getAssetsCollection();
            let batch = writeBatch(db);
            let count = 0;

            for (const asset of assets) {
                const docRef = doc(assetsRef);
                batch.set(docRef, {
                    ...sanitizeAssetPayload(asset),
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
                count += 1;
                if (count % BATCH_LIMIT === 0) {
                    await batch.commit();
                    batch = writeBatch(db);
                }
            }

            if (count % BATCH_LIMIT !== 0) {
                await batch.commit();
            }
            return true;
        } catch (error) {
            console.error('Firestore bulkAdd error:', error);
            throw error;
        }
    },

    /**
     * 清空所有资产
     */
    async clearAll() {
        try {
            const assetsRef = getAssetsCollection();
            const snapshot = await getDocs(assetsRef);
            if (snapshot.empty) return true;

            let batch = writeBatch(db);
            let count = 0;

            for (const docSnap of snapshot.docs) {
                batch.delete(docSnap.ref);
                count += 1;
                if (count % BATCH_LIMIT === 0) {
                    await batch.commit();
                    batch = writeBatch(db);
                }
            }

            if (count % BATCH_LIMIT !== 0) {
                await batch.commit();
            }
            return true;
        } catch (error) {
            console.error('Firestore clearAll error:', error);
            throw error;
        }
    },

    /**
     * 订阅实时更新
     * @param {Function} callback - 当数据变化时调用
     * @returns {Function} 取消订阅函数
     */
    subscribe(callback) {
        const q = query(getAssetsCollection(), orderBy('createdAt', 'desc'));

        return onSnapshot(q, (snapshot) => {
            const assets = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data(),
                createdAt: doc.data().createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
                updatedAt: doc.data().updatedAt?.toDate?.()?.toISOString() || new Date().toISOString()
            }));
            callback(assets);
        }, (error) => {
            console.error('Firestore subscription error:', error);
        });
    }
};

/**
 * @brief 获取全局云端设置文档引用
 * @return {import('firebase/firestore').DocumentReference} 文档引用
 */
function getGlobalSettingsDocRef() {
    return doc(db, SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC);
}

/**
 * @brief Firestore 全局云端设置服务（电脑/手机跨端共享）
 */
export const firestoreSettingsService = {
    /**
     * @brief 读取全部全局云端配置
     * @return {Promise<Object>} 配置键值对象
     */
    async getAll() {
        try {
            const docSnap = await getDocPreferServer(getGlobalSettingsDocRef());
            return docSnap.exists() ? { ...docSnap.data() } : {};
        } catch (error) {
            console.error('Firestore settings getAll error:', error);
            throw error;
        }
    },

    /**
     * @brief 读取指定配置项
     * @param {string} key 配置键名
     * @return {Promise<*>} 配置值或 null
     */
    async get(key) {
        const all = await this.getAll();
        return key in all ? all[key] : null;
    },

    /**
     * @brief 保存单个全局配置项到云端（合并更新）
     * @param {string} key 配置键名
     * @param {*} value 配置值
     * @return {Promise<boolean>} 是否成功
     */
    async set(key, value) {
        return await this.setAll({ [key]: value });
    },

    /**
     * @brief 批量合并保存全局配置到云端
     * @param {Object} partial 待写入的配置键值对
     * @return {Promise<boolean>} 是否成功
     */
    async setAll(partial = {}) {
        try {
            await setDoc(getGlobalSettingsDocRef(), {
                ...partial,
                updatedAt: serverTimestamp()
            }, { merge: true });
            return true;
        } catch (error) {
            console.error('Firestore settings setAll error:', error);
            throw error;
        }
    }
};

export default firestoreAssetService;

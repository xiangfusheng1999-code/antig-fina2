/**
 * Firestore Sync Service
 * 公共资产数据：所有人可读写
 */
import {
    collection,
    doc,
    getDocs,
    getDoc,
    addDoc,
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
const BATCH_LIMIT = 450;

function getAssetsCollection() {
    return collection(db, ASSETS_COLLECTION);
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
            const snapshot = await getDocs(q);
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
            const docSnap = await getDoc(docRef);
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
                ...asset,
                quantity: parseFloat(asset.quantity) || 0,
                price: parseFloat(asset.price) || 0,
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
                ...asset,
                quantity: parseFloat(asset.quantity) || 0,
                price: parseFloat(asset.price) || 0,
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
                    ...asset,
                    quantity: parseFloat(asset.quantity) || 0,
                    price: parseFloat(asset.price) || 0,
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

export default firestoreAssetService;

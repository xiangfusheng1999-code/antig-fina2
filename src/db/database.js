/**
 * Firestore 数据层（多用户隔离）
 */
import {
  collection,
  addDoc,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  setDoc,
  deleteDoc,
  writeBatch,
  query,
  orderBy
} from 'firebase/firestore';
import { auth, db } from '../services/firebase.js';

function requireUser() {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('请先登录后再操作数据');
  }
  return user;
}

function userCollection(path) {
  const user = requireUser();
  return collection(db, 'users', user.uid, path);
}

function stripId(asset) {
  const { id, ...rest } = asset || {};
  return rest;
}

/**
 * Asset CRUD Operations
 */
export const assetService = {
  async getAll() {
    const assetsRef = userCollection('assets');
    const snapshot = await getDocs(query(assetsRef, orderBy('createdAt', 'desc')));
    return snapshot.docs.map(docSnap => ({
      id: docSnap.id,
      ...docSnap.data()
    }));
  },

  async getById(id) {
    const docRef = doc(userCollection('assets'), id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return null;
    return { id: docSnap.id, ...docSnap.data() };
  },

  async add(asset) {
    const now = new Date().toISOString();
    const payload = {
      ...stripId(asset),
      quantity: parseFloat(asset.quantity) || 0,
      price: parseFloat(asset.price) || 0,
      createdAt: now,
      updatedAt: now
    };
    const docRef = await addDoc(userCollection('assets'), payload);
    return docRef.id;
  },

  async update(id, asset) {
    const payload = {
      ...stripId(asset),
      quantity: parseFloat(asset.quantity) || 0,
      price: parseFloat(asset.price) || 0,
      updatedAt: new Date().toISOString()
    };
    const docRef = doc(userCollection('assets'), id);
    return setDoc(docRef, payload, { merge: true });
  },

  async delete(id) {
    const docRef = doc(userCollection('assets'), id);
    return deleteDoc(docRef);
  },

  async bulkAdd(assets) {
    const now = new Date().toISOString();
    const batch = writeBatch(db);
    const assetsRef = userCollection('assets');

    assets.forEach(asset => {
      const docRef = doc(assetsRef);
      const payload = {
        ...stripId(asset),
        quantity: parseFloat(asset.quantity) || 0,
        price: parseFloat(asset.price) || 0,
        createdAt: now,
        updatedAt: now
      };
      batch.set(docRef, payload);
    });

    return batch.commit();
  },

  async clearAll() {
    const snapshot = await getDocs(userCollection('assets'));
    if (snapshot.empty) return;
    let batch = writeBatch(db);
    let count = 0;

    for (const docSnap of snapshot.docs) {
      batch.delete(docSnap.ref);
      count += 1;
      if (count % 450 === 0) {
        await batch.commit();
        batch = writeBatch(db);
      }
    }

    return batch.commit();
  },

  async getGroupedByMarket() {
    const assets = await this.getAll();
    return assets.reduce((groups, asset) => {
      const market = asset.market;
      if (!groups[market]) {
        groups[market] = [];
      }
      groups[market].push(asset);
      return groups;
    }, {});
  }
};

/**
 * Exchange Rate Cache Operations
 */
export const exchangeRateService = {
  async get(currency) {
    const docRef = doc(userCollection('exchangeRates'), currency);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return null;
    return docSnap.data();
  },

  async getAll() {
    const snapshot = await getDocs(userCollection('exchangeRates'));
    return snapshot.docs.map(docSnap => docSnap.data());
  },

  async set(currency, rate) {
    const docRef = doc(userCollection('exchangeRates'), currency);
    return setDoc(docRef, {
      currency,
      rate: parseFloat(rate),
      updatedAt: new Date().toISOString()
    });
  },

  async isStale(currency) {
    const cached = await this.get(currency);
    if (!cached) return true;

    const lastUpdate = new Date(cached.updatedAt);
    const now = new Date();
    const hoursDiff = (now - lastUpdate) / (1000 * 60 * 60);
    return hoursDiff > 24;
  }
};

/**
 * Settings Operations
 */
export const settingsService = {
  async get(key) {
    const docRef = doc(userCollection('settings'), key);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return null;
    return docSnap.data()?.value;
  },

  async set(key, value) {
    const docRef = doc(userCollection('settings'), key);
    return setDoc(docRef, { key, value });
  }
};

export default db;

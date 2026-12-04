/**
 * Database Layer - Firestore for shared cloud data
 * Local cache (exchange rates, settings) uses IndexedDB via Dexie
 */
import Dexie from 'dexie';
import { firestoreAssetService } from '../services/firestoreSync.js';

// Local cache database (for exchange rates and settings only)
const localDb = new Dexie('FinancialDashboardCache');
localDb.version(1).stores({
  exchangeRates: 'currency, rate, updatedAt',
  settings: 'key, value'
});

/**
 * Asset CRUD Operations - 公共云端集合
 */
export const assetService = {
  /**
   * Get all assets
   */
  async getAll() {
    return await firestoreAssetService.getAll();
  },

  /**
   * Get asset by ID
   */
  async getById(id) {
    return await firestoreAssetService.getById(id);
  },

  /**
   * Add new asset
   */
  async add(asset) {
    return await firestoreAssetService.add(asset);
  },

  /**
   * Update existing asset
   */
  async update(id, asset) {
    return await firestoreAssetService.update(id, asset);
  },

  /**
   * Delete asset
   */
  async delete(id) {
    return await firestoreAssetService.delete(id);
  },

  /**
   * Bulk add assets (for CSV import)
   */
  async bulkAdd(assets) {
    return await firestoreAssetService.bulkAdd(assets);
  },

  /**
   * Clear all assets
   */
  async clearAll() {
    return await firestoreAssetService.clearAll();
  },

  /**
   * Get assets grouped by market
   */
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
  },

  /**
   * 订阅实时更新
   * @param {Function} callback - 当数据变化时调用
   */
  subscribe(callback) {
    if (this._unsubscribe) {
      this._unsubscribe();
    }
    this._unsubscribe = firestoreAssetService.subscribe(callback);
    return this._unsubscribe;
  },

  /**
   * 取消订阅
   */
  unsubscribe() {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  }
};

/**
 * Exchange Rate Cache Operations
 */
export const exchangeRateService = {
  /**
   * Get cached exchange rate
   */
  async get(currency) {
    return await localDb.exchangeRates.get(currency);
  },

  /**
   * Get all cached rates
   */
  async getAll() {
    return await localDb.exchangeRates.toArray();
  },

  /**
   * Update exchange rate cache
   */
  async set(currency, rate) {
    return await localDb.exchangeRates.put({
      currency,
      rate: parseFloat(rate),
      updatedAt: new Date().toISOString()
    });
  },

  /**
   * Check if cache is stale (older than 24 hours)
   */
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
    const setting = await localDb.settings.get(key);
    return setting?.value;
  },

  async set(key, value) {
    return await localDb.settings.put({ key, value });
  }
};

export default localDb;

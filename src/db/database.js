/**
 * IndexedDB Database Layer using Dexie.js
 */
import Dexie from 'dexie';

// Create database instance
const db = new Dexie('FinancialDashboard');

// Define schema
db.version(1).stores({
  assets: '++id, name, market, type, quantity, price, currency, createdAt, updatedAt',
  exchangeRates: 'currency, rate, updatedAt',
  settings: 'key, value'
});

/**
 * Asset CRUD Operations
 */
export const assetService = {
  /**
   * Get all assets
   */
  async getAll() {
    return await db.assets.toArray();
  },

  /**
   * Get asset by ID
   */
  async getById(id) {
    return await db.assets.get(id);
  },

  /**
   * Add new asset
   */
  async add(asset) {
    const now = new Date().toISOString();
    return await db.assets.add({
      ...asset,
      quantity: parseFloat(asset.quantity) || 0,
      price: parseFloat(asset.price) || 0,
      createdAt: now,
      updatedAt: now
    });
  },

  /**
   * Update existing asset
   */
  async update(id, asset) {
    return await db.assets.update(id, {
      ...asset,
      quantity: parseFloat(asset.quantity) || 0,
      price: parseFloat(asset.price) || 0,
      updatedAt: new Date().toISOString()
    });
  },

  /**
   * Delete asset
   */
  async delete(id) {
    return await db.assets.delete(id);
  },

  /**
   * Bulk add assets (for CSV import)
   */
  async bulkAdd(assets) {
    const now = new Date().toISOString();
    const formattedAssets = assets.map(asset => ({
      ...asset,
      quantity: parseFloat(asset.quantity) || 0,
      price: parseFloat(asset.price) || 0,
      createdAt: now,
      updatedAt: now
    }));
    return await db.assets.bulkAdd(formattedAssets);
  },

  /**
   * Clear all assets
   */
  async clearAll() {
    return await db.assets.clear();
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
    return await db.exchangeRates.get(currency);
  },

  /**
   * Get all cached rates
   */
  async getAll() {
    return await db.exchangeRates.toArray();
  },

  /**
   * Update exchange rate cache
   */
  async set(currency, rate) {
    return await db.exchangeRates.put({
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
    const setting = await db.settings.get(key);
    return setting?.value;
  },

  async set(key, value) {
    return await db.settings.put({ key, value });
  }
};

export default db;

/**
 * @file database.js
 * @brief 数据访问层：Firestore 云端资产/全局设置与本地 IndexedDB 缓存封装
 */
import Dexie from 'dexie';
import { firestoreAssetService, firestoreSettingsService } from '../services/firestoreSync.js';
import { normalizeSectionOrder } from '../services/dashboardLayout.js';

const GEMINI_KEY_STORAGE = 'fina-gemini-api-key';
const DASHBOARD_ORDER_STORAGE = 'fina-dashboard-section-order';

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

/**
 * @brief 云端全局设置服务（优先读取 Firestore 并同步本地缓存）
 */
export const cloudSettingsService = {
  /**
   * @brief 获取指定云端配置项
   * @param {string} key 配置键名
   * @return {Promise<*>} 配置值或 null
   */
  async get(key) {
    return await firestoreSettingsService.get(key);
  },

  /**
   * @brief 写入指定云端配置项
   * @param {string} key 配置键名
   * @param {*} value 配置值
   * @return {Promise<boolean>} 是否成功
   */
  async set(key, value) {
    return await firestoreSettingsService.set(key, value);
  },

  /**
   * @brief 获取云端保存的 Gemini API Key（云端优先，本地 localStorage 兜底并回写加速缓存）
   * @return {Promise<string>} API Key 字符串
   */
  async getGeminiApiKey() {
    let localKey = '';
    try {
      localKey = String(localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
    } catch {
      localKey = '';
    }

    try {
      const cloudVal = await firestoreSettingsService.get('geminiApiKey');
      const cloudKey = String(cloudVal || '').trim();
      if (cloudKey) {
        try {
          localStorage.setItem(GEMINI_KEY_STORAGE, cloudKey);
        } catch {
          // 忽略存储异常
        }
        return cloudKey;
      }
    } catch (error) {
      console.warn('[CloudSettings] 读取云端 Gemini Key 失败，回退本地缓存:', error?.message || error);
    }

    return localKey;
  },

  /**
   * @brief 保存 Gemini API Key 到云端 Firestore 并同步更新本地缓存
   * @param {string} key 用户的 Gemini API Key
   * @return {Promise<string>} 规范化后的 Key
   */
  async setGeminiApiKey(key) {
    const normalized = String(key || '').trim();
    try {
      if (normalized) {
        localStorage.setItem(GEMINI_KEY_STORAGE, normalized);
      } else {
        localStorage.removeItem(GEMINI_KEY_STORAGE);
      }
    } catch {
      // 忽略存储异常
    }

    await firestoreSettingsService.set('geminiApiKey', normalized);
    return normalized;
  },

  /**
   * @brief 同步读取本地缓存的资产总览板块排列顺序（用于首屏无闪烁渲染）
   * @return {Array<string>} 规范化后的板块 ID 数组
   */
  getLocalDashboardSectionOrder() {
    try {
      const raw = localStorage.getItem(DASHBOARD_ORDER_STORAGE);
      if (!raw) return normalizeSectionOrder(null);
      return normalizeSectionOrder(JSON.parse(raw));
    } catch {
      return normalizeSectionOrder(null);
    }
  },

  /**
   * @brief 从云端 Firestore 读取资产总览板块顺序（云端优先，本地兜底并回写加速缓存）
   * @return {Promise<Array<string>>} 规范化后的板块 ID 数组
   */
  async getDashboardSectionOrder() {
    const localOrder = this.getLocalDashboardSectionOrder();
    try {
      const cloudVal = await firestoreSettingsService.get('dashboardSectionOrder');
      if (Array.isArray(cloudVal) && cloudVal.length > 0) {
        const normalized = normalizeSectionOrder(cloudVal);
        try {
          localStorage.setItem(DASHBOARD_ORDER_STORAGE, JSON.stringify(normalized));
        } catch {
          // 忽略存储异常
        }
        return normalized;
      }
    } catch (error) {
      console.warn('[CloudSettings] 读取云端板块顺序失败，回退本地缓存:', error?.message || error);
    }
    return localOrder;
  },

  /**
   * @brief 保存资产总览板块顺序到本地缓存与云端 Firestore
   * @param {Array<string>} order 新的板块 ID 数组
   * @return {Promise<Array<string>>} 规范化后的板块 ID 数组
   */
  async setDashboardSectionOrder(order) {
    const normalized = normalizeSectionOrder(order);
    try {
      localStorage.setItem(DASHBOARD_ORDER_STORAGE, JSON.stringify(normalized));
    } catch {
      // 忽略存储异常
    }
    await firestoreSettingsService.set('dashboardSectionOrder', normalized);
    return normalized;
  }
};

export default localDb;

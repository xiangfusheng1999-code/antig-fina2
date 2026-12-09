/**
 * Asset Form Component with Stock Search Autocomplete
 */
import { assetService } from '../db/database.js';
import { icons } from './navbar.js';
import { searchStocks, getStockQuote, decodeUnicodeEscapes } from '../services/stockApi.js';
import { PRESET_ACCOUNTS, DEFAULT_ACCOUNT, normalizeAccountName, isBondCashEtfSymbol } from '../services/accountSyncService.js';

const MARKETS = ['A股', '美股', '港股', '现金', '国债'];
const CURRENCIES = {
  'A股': 'CNY',
  '美股': 'USD',
  '港股': 'HKD',
  '现金': 'CNY',
  '国债': 'CNY'
};

// 不需要股票搜索的市场类型
const NON_STOCK_MARKETS = ['现金', '国债'];

// Debounce helper
function debounce(fn, delay) {
  let timeoutId;
  return (...args) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

/**
 * Create asset form modal with stock search
 */
export function createAssetFormModal(asset = null, onSave = null) {
  const isEdit = !!asset;
  let selectedStock = null;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'asset-modal';

  overlay.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <h3 class="modal-title">${isEdit ? '编辑资产' : '添加资产'}</h3>
        <button class="modal-close" id="modal-close">
          ${icons.close}
        </button>
      </div>
      <div class="modal-body">
        <form id="asset-form" class="flex flex-col gap-4">
          <!-- Stock Search with Autocomplete -->
          <div class="form-group">
            <label class="form-label" for="asset-name">
              资产名称
              <span class="text-secondary text-sm">（输入股票名称或代码搜索）</span>
            </label>
            <div class="autocomplete-container">
              <input 
                type="text" 
                class="form-input" 
                id="asset-name" 
                placeholder="输入股票名称或代码搜索，如：茅台、AAPL、腾讯"
                value="${decodeUnicodeEscapes(asset?.name || '')}"
                autocomplete="off"
                required
              >
              <div class="autocomplete-dropdown hidden" id="autocomplete-dropdown">
                <div class="autocomplete-loading hidden" id="autocomplete-loading">
                  搜索中...
                </div>
                <div class="autocomplete-results" id="autocomplete-results"></div>
                <div class="autocomplete-empty hidden" id="autocomplete-empty">
                  未找到匹配的股票，您可以手动输入
                </div>
              </div>
            </div>
            <div class="stock-info hidden" id="stock-info">
              <span class="badge badge-primary" id="stock-symbol"></span>
              <span class="text-sm text-secondary" id="stock-price"></span>
            </div>
          </div>
          
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="asset-market">市场</label>
              <select class="form-select" id="asset-market" required>
                ${MARKETS.map(m => `
                  <option value="${m}" ${asset?.market === m ? 'selected' : ''}>${m}</option>
                `).join('')}
              </select>
            </div>
            
            <div class="form-group">
              <label class="form-label" for="asset-currency">币种</label>
              <select class="form-select" id="asset-currency" required>
                <option value="CNY" ${asset?.currency === 'CNY' ? 'selected' : ''}>CNY (人民币)</option>
                <option value="USD" ${asset?.currency === 'USD' ? 'selected' : ''}>USD (美元)</option>
                <option value="HKD" ${asset?.currency === 'HKD' ? 'selected' : ''}>HKD (港币)</option>
              </select>
            </div>
          </div>
          
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="asset-quantity">数量/份额</label>
              <input 
                type="number" 
                class="form-input" 
                id="asset-quantity" 
                placeholder="100"
                step="any"
                min="0"
                value="${asset?.quantity || ''}"
                required
              >
            </div>
            
            <div class="form-group">
              <label class="form-label" for="asset-price">
                单价
                <button type="button" class="btn btn-ghost btn-sm hidden" id="refresh-price-btn" title="刷新价格">
                  ${icons.refresh}
                </button>
              </label>
              <input 
                type="number" 
                class="form-input" 
                id="asset-price" 
                placeholder="自动获取或手动输入"
                step="any"
                min="0"
                value="${asset?.price || ''}"
                required
              >
            </div>
          </div>
          
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="asset-account">所属账户 / 平台</label>
              <input 
                type="text" 
                class="form-input" 
                id="asset-account" 
                list="account-presets"
                placeholder="如：IBKR、富途、东方财富、招行"
                value="${asset?.account || DEFAULT_ACCOUNT}"
              >
              <datalist id="account-presets">
                ${PRESET_ACCOUNTS.map(acc => `<option value="${acc}"></option>`).join('')}
              </datalist>
            </div>

            <div class="form-group">
              <label class="form-label" for="asset-type">类型（可选）</label>
              <input 
                type="text" 
                class="form-input" 
                id="asset-type" 
                placeholder="股票、存款、债券..."
                value="${asset?.type || ''}"
              >
            </div>
          </div>
        </form>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">取消</button>
        <button class="btn btn-primary" id="modal-save">${isEdit ? '保存' : '添加'}</button>
      </div>
    </div>
  `;

  // Get elements
  const nameInput = overlay.querySelector('#asset-name');
  const dropdown = overlay.querySelector('#autocomplete-dropdown');
  const resultsContainer = overlay.querySelector('#autocomplete-results');
  const loadingEl = overlay.querySelector('#autocomplete-loading');
  const emptyEl = overlay.querySelector('#autocomplete-empty');
  const stockInfo = overlay.querySelector('#stock-info');
  const stockSymbol = overlay.querySelector('#stock-symbol');
  const stockPrice = overlay.querySelector('#stock-price');
  const marketSelect = overlay.querySelector('#asset-market');
  const currencySelect = overlay.querySelector('#asset-currency');
  const priceInput = overlay.querySelector('#asset-price');
  const typeInput = overlay.querySelector('#asset-type');
  const accountInput = overlay.querySelector('#asset-account');
  const refreshPriceBtn = overlay.querySelector('#refresh-price-btn');

  // Close modal handler
  const closeModal = () => {
    overlay.classList.remove('active');
    setTimeout(() => overlay.remove(), 200);
  };

  // Show dropdown
  const showDropdown = () => {
    dropdown.classList.remove('hidden');
  };

  // Hide dropdown
  const hideDropdown = () => {
    dropdown.classList.add('hidden');
    loadingEl.classList.add('hidden');
    emptyEl.classList.add('hidden');
    resultsContainer.innerHTML = '';
  };

  /**
   * @brief 选中股票联想条目并自动填充市场、币种、类型及实时报价（短债/货基 ETF 自动归入国债）
   * @param {Object} stock 联想搜索选中的股票对象
   */
  const selectStock = async (stock) => {
    selectedStock = stock;
    nameInput.value = `${stock.symbol} - ${stock.name}`;
    hideDropdown();

    const isBondCashEtf = isBondCashEtfSymbol(stock.symbol);
    marketSelect.value = isBondCashEtf ? '国债' : stock.market;
    currencySelect.value = stock.currency;
    typeInput.value = isBondCashEtf ? '短债ETF' : '股票';
    updateUIForMarketType();

    // Show stock info
    stockSymbol.textContent = stock.symbol;
    stockInfo.classList.remove('hidden');
    refreshPriceBtn.classList.remove('hidden');

    // Fetch real-time price
    await fetchAndSetPrice(stock.symbol);
  };

  // Fetch and set price
  const fetchAndSetPrice = async (symbol) => {
    stockPrice.textContent = '获取价格中...';

    try {
      const quote = await getStockQuote(symbol);
      if (quote && quote.price) {
        priceInput.value = quote.price.toFixed(2);
        const changeClass = quote.change >= 0 ? 'text-success' : 'text-danger';
        const changeSign = quote.change >= 0 ? '+' : '';
        stockPrice.innerHTML = `
          当前价: ${quote.price.toFixed(2)} 
          <span class="${changeClass}">(${changeSign}${quote.changePercent?.toFixed(2) || 0}%)</span>
        `;
      } else {
        stockPrice.textContent = '价格获取失败，请手动输入';
      }
    } catch (error) {
      console.error('Failed to fetch price:', error);
      stockPrice.textContent = '价格获取失败';
    }
  };

  // Search stocks with debounce
  const performSearch = debounce(async (query) => {
    if (query.length < 1) {
      hideDropdown();
      return;
    }

    showDropdown();
    loadingEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');
    resultsContainer.innerHTML = '';

    try {
      const results = await searchStocks(query);
      loadingEl.classList.add('hidden');

      if (results.length === 0) {
        emptyEl.classList.remove('hidden');
      } else {
        resultsContainer.innerHTML = results.map(stock => `
          <div class="autocomplete-item" data-symbol="${stock.symbol}">
            <div class="autocomplete-item-main">
              <span class="autocomplete-symbol">${stock.symbol}</span>
              <span class="autocomplete-name">${stock.name}</span>
            </div>
            <span class="badge badge-${getMarketBadge(stock.market)}">${stock.market}</span>
          </div>
        `).join('');

        // Add click handlers to results
        resultsContainer.querySelectorAll('.autocomplete-item').forEach((item, index) => {
          item.addEventListener('click', () => {
            selectStock(results[index]);
          });
        });
      }
    } catch (error) {
      console.error('Search error:', error);
      loadingEl.classList.add('hidden');
      emptyEl.textContent = '搜索失败，请手动输入';
      emptyEl.classList.remove('hidden');
    }
  }, 300);

  /**
   * @brief 判断当前是否处于带交易代码且可刷新的国债/短债 ETF 状态
   * @return {boolean} 是否为带证券代码的国债/短债 ETF
   */
  const hasTickerBondState = () => (
    marketSelect.value === '国债' && Boolean(selectedStock?.symbol || asset?.symbol)
  );

  // Check if current market is non-stock type
  const isNonStockMarket = () => NON_STOCK_MARKETS.includes(marketSelect.value);

  /**
   * @brief 根据当前选择的市场更新联想搜索、价格刷新按钮及占位提示状态
   */
  const updateUIForMarketType = () => {
    const activeSymbol = selectedStock?.symbol || (isEdit ? asset?.symbol : null);
    if (isNonStockMarket()) {
      hideDropdown();
      if (hasTickerBondState() && activeSymbol) {
        stockSymbol.textContent = activeSymbol;
        stockInfo.classList.remove('hidden');
        refreshPriceBtn.classList.remove('hidden');
        nameInput.placeholder = '输入短债/货基 ETF 名称或国债名称，如：SGOV、511880.SS';
      } else {
        stockInfo.classList.add('hidden');
        refreshPriceBtn.classList.add('hidden');
        nameInput.placeholder = '输入资产名称，如：银行存款、工资、储蓄等';
        overlay.querySelector('.form-label span')?.remove();
        if (marketSelect.value === '现金' && !priceInput.value) {
          priceInput.value = '1';
        }
      }
    } else {
      nameInput.placeholder = '输入股票名称或代码搜索，如：茅台、AAPL、腾讯';
      if (activeSymbol) {
        stockSymbol.textContent = activeSymbol;
        stockInfo.classList.remove('hidden');
        refreshPriceBtn.classList.remove('hidden');
      }
    }
  };

  // Name input event listeners
  nameInput.addEventListener('input', (e) => {
    const query = e.target.value.trim();
    selectedStock = null;
    stockInfo.classList.add('hidden');
    refreshPriceBtn.classList.add('hidden');

    // 只有股票市场才触发搜索
    if (!isNonStockMarket()) {
      performSearch(query);
    } else {
      hideDropdown();
    }
  });

  nameInput.addEventListener('focus', () => {
    // 只有股票市场才在focus时触发搜索
    if (!isNonStockMarket() && nameInput.value.trim().length > 0 && !selectedStock) {
      performSearch(nameInput.value.trim());
    }
  });

  // Hide dropdown when clicking outside
  overlay.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-container')) {
      hideDropdown();
    }
    if (e.target === overlay) {
      closeModal();
    }
  });

  // Refresh price button
  refreshPriceBtn.addEventListener('click', async () => {
    const targetSymbol = selectedStock?.symbol || (isEdit ? asset?.symbol : null);
    if (targetSymbol) {
      await fetchAndSetPrice(targetSymbol);
    }
  });

  // Auto-select currency based on market and update UI
  marketSelect.addEventListener('change', (e) => {
    const market = e.target.value;
    const preserveSymbolCurrency = Boolean(selectedStock || (isEdit && asset?.symbol));

    // 更新币种（若已有明确交易代码选定标的或编辑带代码资产，不强制覆盖原币种）
    if (!preserveSymbolCurrency && CURRENCIES[market]) {
      currencySelect.value = CURRENCIES[market];
    }

    // 切换为现金或非白名单标的切入非股票市场时，清理股票选中态
    const activeSymbol = selectedStock?.symbol || (isEdit ? asset?.symbol : null);
    if (market === '现金' || (isNonStockMarket() && !isBondCashEtfSymbol(activeSymbol))) {
      selectedStock = null;
      stockInfo.classList.add('hidden');
      refreshPriceBtn.classList.add('hidden');
    }

    // 更新UI（隐藏/显示股票搜索相关元素）
    updateUIForMarketType();
  });

  // 初始化UI状态（根据默认选择的市场）
  updateUIForMarketType();

  // Save asset
  const saveAsset = async () => {
    const form = overlay.querySelector('#asset-form');
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const assetData = {
      name: nameInput.value.trim(),
      symbol: selectedStock?.symbol ?? asset?.symbol ?? null,
      market: marketSelect.value,
      currency: currencySelect.value,
      quantity: parseFloat(overlay.querySelector('#asset-quantity').value),
      price: parseFloat(priceInput.value),
      type: typeInput.value.trim() || '股票',
      account: normalizeAccountName(accountInput?.value)
    };

    try {
      if (isEdit) {
        await assetService.update(asset.id, assetData);
      } else {
        await assetService.add(assetData);
      }

      closeModal();
      if (onSave) onSave();
    } catch (error) {
      console.error('Failed to save asset:', error);
      alert('保存失败，请重试');
    }
  };

  // Event bindings
  overlay.querySelector('#modal-close').addEventListener('click', closeModal);
  overlay.querySelector('#modal-cancel').addEventListener('click', closeModal);
  overlay.querySelector('#modal-save').addEventListener('click', saveAsset);

  // Show modal
  document.body.appendChild(overlay);
  requestAnimationFrame(() => {
    overlay.classList.add('active');
    nameInput.focus();
  });

  return overlay;
}

// Helper function
function getMarketBadge(market) {
  const badges = {
    'A股': 'a-share',
    '美股': 'us-stock',
    '港股': 'hk-stock'
  };
  return badges[market] || 'primary';
}

/**
 * Show add asset modal
 */
export function showAddAssetModal(onSave) {
  return createAssetFormModal(null, onSave);
}

/**
 * Show edit asset modal
 */
export function showEditAssetModal(asset, onSave) {
  return createAssetFormModal(asset, onSave);
}

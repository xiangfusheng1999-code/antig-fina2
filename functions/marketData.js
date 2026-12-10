/**
 * @file marketData.js
 * @brief 云函数公共行情与汇率拉取模块
 * @details 封装市场识别、新浪/腾讯代码转换、GBK 编码请求、实时股价拉取（腾讯为主、新浪兜底）及人民币汇率拉取逻辑，供 API 路由、定时快照及远程 MCP Server 共同复用
 */

const iconv = require('iconv-lite');

/**
 * @brief 根据标准股票代码识别所属市场
 * @param {string} symbol 股票代码（如 600519.SH、00700.HK、AAPL）
 * @return {'A股'|'港股'|'美股'} 识别后的市场名称
 */
function detectMarket(symbol) {
  if (!symbol) return '美股';
  if (/^\d{6}$/.test(symbol) || /^\d{6}\.(SS|SZ|SH|SHH|SHZ)$/.test(symbol)) return 'A股';
  if (/^\d{4,5}\.HK$/.test(symbol)) return '港股';
  return '美股';
}

/**
 * @brief 将标准股票代码转换为新浪财经行情接口格式
 * @param {string} symbol 标准股票代码
 * @return {string} 新浪行情代码（如 sh600519、rt_hk00700、gb_aapl）
 */
function buildSinaCode(symbol) {
  const market = detectMarket(symbol);
  if (market === 'A股') {
    const code = symbol.split('.')[0];
    if (symbol.endsWith('.SH') || symbol.endsWith('.SS') || symbol.endsWith('.SHH') || code.startsWith('6')) {
      return `sh${code}`;
    }
    return `sz${code}`;
  }
  if (market === '港股') {
    const code = symbol.split('.')[0];
    return `rt_hk${code.padStart(5, '0')}`;
  }
  const code = symbol.split('.')[0].toLowerCase();
  return `gb_${code}`;
}

/**
 * @brief 将标准股票代码转换为腾讯财经行情接口格式
 * @param {string} symbol 标准股票代码
 * @return {string} 腾讯行情代码（如 sh600519、hk00700、usAAPL）
 */
function buildTencentCode(symbol) {
  const market = detectMarket(symbol);
  if (market === 'A股') {
    const code = symbol.split('.')[0];
    if (symbol.endsWith('.SH') || symbol.endsWith('.SS') || symbol.endsWith('.SHH') || code.startsWith('6')) {
      return `sh${code}`;
    }
    return `sz${code}`;
  }
  if (market === '港股') {
    const code = symbol.split('.')[0];
    return `hk${code.padStart(5, '0')}`;
  }
  const code = symbol.split('.')[0].toUpperCase();
  return `us${code}`;
}

/**
 * @brief 请求上游 GBK 编码接口并解码为 UTF-8 字符串
 * @param {string} url 目标请求地址
 * @return {Promise<string>} 解码后的文本响应
 */
async function fetchGbk(url) {
  const response = await fetch(url, {
    headers: {
      Referer: 'http://finance.sina.com.cn',
      'User-Agent': 'Mozilla/5.0'
    }
  });

  if (!response.ok) {
    throw new Error(`Sina API error: ${response.status}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  return iconv.decode(buffer, 'gbk');
}

/**
 * @brief 拉取单只股票最新价格及行情源详情（腾讯为主，新浪兜底）
 * @param {string} symbol 标准股票代码
 * @return {Promise<{ symbol: string, market: string, price: number, source: 'tencent'|'sina' }|null>} 行情详情或 null
 */
async function fetchQuoteDetail(symbol) {
  const normalized = String(symbol || '').trim().toUpperCase();
  if (!normalized) return null;
  const market = detectMarket(normalized);

  // 1. 主源：腾讯行情
  try {
    const tencentCode = buildTencentCode(normalized);
    const text = await fetchGbk(`http://qt.gtimg.cn/q=${tencentCode}`);
    const match = text.match(/v_\w+="([^"]*)"/);
    if (match && match[1]) {
      const values = match[1].includes('~') ? match[1].split('~') : match[1].split(',');
      const price = parseFloat(values[3]);
      if (values.length >= 4 && Number.isFinite(price) && price > 0) {
        return { symbol: normalized, market, price, source: 'tencent' };
      }
    }
  } catch (err) {
    console.warn(`Tencent quote failed for ${normalized}:`, err.message);
  }

  // 2. 备源：新浪行情
  try {
    const sinaCode = buildSinaCode(normalized);
    const text = await fetchGbk(`http://hq.sinajs.cn/list=${sinaCode}`);
    const match = text.match(/hq_str_\w+="([^"]*)"/);
    if (match && match[1]) {
      const data = match[1].split(',');
      let price = NaN;
      if (market === 'A股') price = parseFloat(data[3]);
      else if (market === '港股') price = parseFloat(data[6]);
      else price = parseFloat(data[1]);

      if (Number.isFinite(price) && price > 0) {
        return { symbol: normalized, market, price, source: 'sina' };
      }
    }
  } catch (err) {
    console.warn(`Sina quote failed for ${normalized}:`, err.message);
  }

  return null;
}

/**
 * @brief 拉取单只股票最新价格（腾讯为主，新浪兜底）
 * @param {string} symbol 标准股票代码
 * @return {Promise<number|null>} 最新价格或 null
 */
async function fetchQuotePrice(symbol) {
  const detail = await fetchQuoteDetail(symbol);
  return detail ? detail.price : null;
}

/**
 * @brief 获取最新人民币汇率（OpenER API，失败时回退默认汇率）
 * @return {Promise<{ USD: number, HKD: number, CNY: number }>} 汇率映射
 */
async function fetchExchangeRates() {
  const fallback = { USD: 7.25, HKD: 0.93, CNY: 1.0 };
  try {
    const response = await fetch('https://open.er-api.com/v6/latest/CNY');
    if (!response.ok) return fallback;
    const data = await response.json();
    const usdPerCny = data?.rates?.USD;
    const hkdPerCny = data?.rates?.HKD;
    if (!usdPerCny || !hkdPerCny) return fallback;
    return {
      USD: 1 / usdPerCny,
      HKD: 1 / hkdPerCny,
      CNY: 1.0
    };
  } catch (err) {
    console.warn('OpenER rate fetch failed, using fallback:', err.message);
    return fallback;
  }
}

module.exports = {
  detectMarket,
  buildSinaCode,
  buildTencentCode,
  fetchGbk,
  fetchQuoteDetail,
  fetchQuotePrice,
  fetchExchangeRates
};

const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
const iconv = require('iconv-lite');

if (!admin.apps.length) {
  admin.initializeApp();
}

// 通过云函数代理新浪接口，避免前端直连被 403 拦截
exports.api = onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const path = (req.path || '').replace(/^\/api/, '');

  try {
    if (path === '/sina/quote') {
      const symbol = String(req.query.symbol || '').trim().toUpperCase();
      if (!symbol) {
        res.status(400).json({ error: 'missing symbol' });
        return;
      }

      const sinaCode = buildSinaCode(symbol);
      const url = `http://hq.sinajs.cn/list=${sinaCode}`;
      const text = await fetchGbk(url);
      const match = text.match(/hq_str_\w+="([^"]*)"/);
      res.json({ dataStr: match && match[1] ? match[1] : null, sinaCode });
      return;
    }

    if (path === '/sina/suggest') {
      const query = String(req.query.query || '').trim();
      if (!query) {
        res.status(400).json({ error: 'missing query' });
        return;
      }

      const url = `https://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=${encodeURIComponent(query)}`;
      const text = await fetchGbk(url);
      const match = text.match(/="([^"]*)"/);
      res.json({ raw: match && match[1] ? match[1] : '' });
      return;
    }

    if (path === '/tencent/quote') {
      const symbol = String(req.query.symbol || '').trim(); // 移除 .toUpperCase()，保留原始格式
      if (!symbol) {
        res.status(400).json({ error: 'missing symbol' });
        return;
      }

      const tencentCode = buildTencentCode(symbol);
      const url = `http://qt.gtimg.cn/q=${tencentCode}`;
      const text = await fetchGbk(url);
      const match = text.match(/v_\w+="([^"]*)"/);
      res.json({ dataStr: match && match[1] ? match[1] : null, tencentCode });
      return;
    }

    // 腾讯 Smartbox 搜索代理 (支持 A股/港股)
    if (path === '/tencent/suggest') {
      const query = String(req.query.query || '').trim();
      if (!query) {
        res.status(400).json({ error: 'missing query' });
        return;
      }

      const url = `http://smartbox.gtimg.cn/s3/?t=all&q=${encodeURIComponent(query)}`;
      const text = await fetchGbk(url);
      res.send(text); // 直接返回原始字符串，前端解析
      return;
    }

    // IBKR Flex Web Service 代理（POST /api/ibkr/flex）
    if (path === '/ibkr/flex' && req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const token = String(body.token || '').trim();
      const queryId = String(body.queryId || '').trim();

      if (!token || !queryId) {
        res.status(400).json({ error: '请填写完整的 Flex Token 和 Query ID' });
        return;
      }

      try {
        const xml = await fetchIbkrFlexStatement(token, queryId);
        res.json({ xml });
      } catch (ibkrErr) {
        res.status(400).json({ error: ibkrErr.message || 'IBKR 拉取失败' });
      }
      return;
    }



    res.status(404).json({ error: 'not found' });
  } catch (error) {
    console.error('api error:', error);
    res.status(500).json({ error: 'upstream error' });
  }
});

function detectMarket(symbol) {
  if (!symbol) return '美股';
  if (/^\d{6}$/.test(symbol) || /^\d{6}\.(SS|SZ|SH|SHH|SHZ)$/.test(symbol)) return 'A股';
  if (/^\d{4,5}\.HK$/.test(symbol)) return '港股';
  return '美股';
}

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
 * @brief 从 IBKR Flex XML 响应中提取指定标签文本
 * @param {string} xml XML 字符串
 * @param {string} tagName 标签名称
 * @return {string} 标签内容
 */
function extractXmlTag(xml, tagName) {
  const match = String(xml || '').match(new RegExp(`<${tagName}>([^<]*)</${tagName}>`, 'i'));
  return match ? match[1].trim() : '';
}

/**
 * @brief 代理执行 IBKR Flex 两步拉取（SendRequest -> 轮询 GetStatement）
 * @details 依次兼容 ndcdyn 与 gdcdyn 端点，并在遇到云端 IP 被 IBKR WAF 拦截时返回清晰指引
 * @param {string} token Flex Web Service Token
 * @param {string} queryId Flex Query ID
 * @return {Promise<string>} Flex XML 报表文本
 */
async function fetchIbkrFlexStatement(token, queryId) {
  const headers = {
    'User-Agent': 'Java/1.8.0_202',
    'Accept': 'application/xml, text/xml, */*'
  };
  const sendBases = [
    'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest',
    'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest'
  ];

  let sendXml = null;
  let lastHttpStatus = null;

  for (const sendBase of sendBases) {
    const sendUrl = `${sendBase}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
    const sendResp = await fetch(sendUrl, { headers });
    if (sendResp.ok) {
      sendXml = await sendResp.text();
      break;
    }
    lastHttpStatus = sendResp.status;
  }

  if (!sendXml) {
    if (lastHttpStatus === 403) {
      throw new Error('IBKR 返回 HTTP 403（可能为云端机房 IP 被 IBKR 防火墙拦截，或 IBKR 后台限制了 IP）。请确认 IBKR「自主网络服务配置」未填写限制 IP，或直接使用下方「导入 IBKR XML 文件」/本地 npm run dev 一键拉取。');
    }
    throw new Error(`IBKR SendRequest HTTP ${lastHttpStatus || 500}`);
  }

  if (extractXmlTag(sendXml, 'Status') !== 'Success') {
    const errCode = extractXmlTag(sendXml, 'ErrorCode');
    const errMsg = extractXmlTag(sendXml, 'ErrorMessage') || 'IBKR 请求失败';
    throw new Error(`IBKR 错误 (${errCode || 'UNKNOWN'}): ${errMsg}`);
  }

  const referenceCode = extractXmlTag(sendXml, 'ReferenceCode');
  const baseGetUrl = extractXmlTag(sendXml, 'Url')
    || 'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement';

  if (!referenceCode) {
    throw new Error('IBKR 未返回有效的 ReferenceCode');
  }

  const getUrl = `${baseGetUrl}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(referenceCode)}&v=3`;

  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 1500 : 2000));
    const getResp = await fetch(getUrl, { headers });
    if (!getResp.ok) {
      if (getResp.status === 403) {
        throw new Error('IBKR GetStatement 返回 HTTP 403，请使用下方「导入 IBKR XML 文件」或本地 npm run dev 拉取。');
      }
      throw new Error(`IBKR GetStatement HTTP ${getResp.status}`);
    }
    const statementText = await getResp.text();
    const errCode = extractXmlTag(statementText, 'ErrorCode');
    if (errCode === '1019' || /in progress/i.test(statementText)) {
      continue;
    }
    if (extractXmlTag(statementText, 'Status') === 'Fail') {
      const msg = extractXmlTag(statementText, 'ErrorMessage') || '获取报表失败';
      throw new Error(`IBKR GetStatement 错误 (${errCode}): ${msg}`);
    }
    return statementText;
  }

  throw new Error('IBKR 报表生成超时，请几秒后重试');
}

/**
 * @brief 拉取单只股票最新价格（腾讯为主，新浪兜底）
 * @param {string} symbol 标准股票代码
 * @return {Promise<number|null>} 最新价格或 null
 */
async function fetchQuotePrice(symbol) {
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
        return price;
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
        return price;
      }
    }
  } catch (err) {
    console.warn(`Sina quote failed for ${normalized}:`, err.message);
  }

  return null;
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

/**
 * @brief 每日定时自动刷新行情并记录资产快照（北京时间每天 06:30）
 * @details 保留当日已填写的 netFlowCNY，不会覆盖手工净转入记录
 */
exports.dailyAssetSnapshot = onSchedule({
  schedule: '30 6 * * *',
  timeZone: 'Asia/Shanghai'
}, async () => {
  const db = admin.firestore();
  const assetsSnap = await db.collection('assets').get();
  if (assetsSnap.empty) {
    console.log('[dailyAssetSnapshot] No assets found, skipping.');
    return;
  }

  const rates = await fetchExchangeRates();
  let totalCNY = 0;
  const byMarket = {};
  let stockIndex = 0;

  for (const docSnap of assetsSnap.docs) {
    const asset = docSnap.data() || {};
    let price = Number(asset.price) || 0;
    const quantity = Number(asset.quantity) || 0;
    const market = asset.market || '其他';
    const currency = asset.currency || 'CNY';

    // 美股以 IBKR 同步数据为准：已有有效价格时不覆盖
    const isIbkrUsStock = market === '美股'
      && (asset.source === 'ibkr' || asset.account === 'IBKR')
      && price > 0;

    if (asset.symbol && !['现金', '国债'].includes(market) && !isIbkrUsStock) {
      if (stockIndex > 0) {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      stockIndex += 1;
      const latestPrice = await fetchQuotePrice(asset.symbol);
      if (latestPrice !== null && Math.abs(latestPrice - price) > 0.001) {
        price = latestPrice;
        await docSnap.ref.update({
          price: latestPrice,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }

    const rate = currency === 'CNY' ? 1 : (Number(rates[currency]) || 1);
    const valueCNY = quantity * price * rate;
    totalCNY += valueCNY;
    byMarket[market] = (byMarket[market] || 0) + valueCNY;
  }

  const dateKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai'
  }).format(new Date());

  const snapRef = db.collection('asset_snapshots').doc(dateKey);
  const existingSnap = await snapRef.get();
  const existingFlow = existingSnap.exists ? Number(existingSnap.data()?.netFlowCNY) : 0;
  const netFlowCNY = Number.isFinite(existingFlow) ? existingFlow : 0;

  await snapRef.set({
    date: dateKey,
    totalCNY: Math.round(totalCNY * 100) / 100,
    byMarket,
    rates,
    netFlowCNY,
    assetCount: assetsSnap.size,
    source: 'scheduled',
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });

  console.log(`[dailyAssetSnapshot] Recorded ${dateKey}: totalCNY=${totalCNY.toFixed(2)}`);
});

const { onRequest } = require('firebase-functions/v2/https');
const iconv = require('iconv-lite');

// 通过云函数代理新浪接口，避免前端直连被 403 拦截
exports.api = onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET,OPTIONS');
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

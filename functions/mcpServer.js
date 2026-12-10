/**
 * @file mcpServer.js
 * @brief 远程无状态 MCP Server 模块（Stateless Streamable HTTP）
 * @details 基于 @modelcontextprotocol/sdk 实现面向投资组合网站的远程 MCP 服务端，提供 9 个数据查询/写入工具与 3 个只读资源，支持 Bearer/X-API-Key 常量时间鉴权与只读模式开关
 */

const crypto = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const CASH_EQUIVALENT_ALIASES = new Set(['现金', '国债', '现金等价物', '现金及等价物']);
const ALLOWED_MARKETS = ['A股', '美股', '港股', '现金及等价物', '其他'];
const ALLOWED_CURRENCIES = ['CNY', 'USD', 'HKD'];
const ALLOWED_RANGES = ['30d', '90d', '1y', 'all'];

/**
 * @brief 归并市场分类名称（将现金/国债等统一为“现金及等价物”）
 * @param {string} rawMarket 原始市场名称
 * @return {string} 标准化后的市场名称
 */
function normalizeMarket(rawMarket) {
  const value = String(rawMarket || '').trim();
  if (!value) return '其他';
  return CASH_EQUIVALENT_ALIASES.has(value) ? '现金及等价物' : value;
}

/**
 * @brief 获取指定日期在北京时间（Asia/Shanghai）的日历键（YYYY-MM-DD）
 * @param {Date} [date=new Date()] 日期对象
 * @return {string} 形如 YYYY-MM-DD 的日期字符串
 */
function getShanghaiDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai'
  }).format(date);
}

/**
 * @brief 安全将 Firestore Timestamp、Date 或字符串序列化为 ISO 时间字符串
 * @param {*} val 原始时间字段值
 * @return {string|null} ISO 字符串或 null
 */
function serializeTimestamp(val) {
  if (val === null || val === undefined) return null;
  if (typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString();
  }
  if (typeof val === 'string') {
    return val;
  }
  return null;
}

/**
 * @brief 将数值四舍五入保留 2 位小数
 * @param {number} value 原始数值
 * @return {number} 四舍五入后的数值
 */
function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/**
 * @brief 计算两个 YYYY-MM-DD 日期字符串之间的自然日天数差
 * @param {string} startDateStr 起始日期
 * @param {string} endDateStr 结束日期
 * @return {number} 非负自然日天数差
 */
function daysBetweenDates(startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return 0;
  const [sy, sm, sd] = startDateStr.split('-').map(Number);
  const [ey, em, ed] = endDateStr.split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  return Math.max(0, Math.round((endUtc - startUtc) / 86400000));
}

/**
 * @brief 从请求头中读取指定名称的头部值（大小写不敏感）
 * @param {Object} req HTTP 请求对象
 * @param {string} headerName 头部名称
 * @return {string} 去除首尾空白的头部值
 */
function readHeader(req, headerName) {
  if (!req) return '';
  if (typeof req.get === 'function') {
    const val = req.get(headerName);
    if (typeof val === 'string') return val.trim();
  }
  const headers = req.headers || {};
  const target = headerName.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return String(val[0] || '').trim();
      return String(val || '').trim();
    }
  }
  return '';
}

/**
 * @brief 校验 MCP 请求身份凭证（Fail-Closed 策略）
 * @details 支持 Authorization: Bearer <token> 与 X-API-Key: <token>，使用 crypto.timingSafeEqual 进行常量时间比对
 * @param {Object} req HTTP 请求对象
 * @param {string} [expectedKey=process.env.MCP_API_KEY] 服务端配置的密钥
 * @return {{ ok: boolean, status?: number, error?: string }} 鉴权结果
 */
function verifyMcpAuth(req, expectedKey = process.env.MCP_API_KEY) {
  const configuredKey = String(expectedKey || '').trim();
  if (!configuredKey) {
    return {
      ok: false,
      status: 503,
      error: 'MCP_API_KEY 未配置，服务端已拒绝访问，请先在 functions/.env 中配置密钥'
    };
  }

  let providedKey = '';
  const authHeader = readHeader(req, 'authorization');
  if (authHeader) {
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (bearerMatch) {
      providedKey = bearerMatch[1].trim();
    }
  }
  if (!providedKey) {
    providedKey = readHeader(req, 'x-api-key');
  }

  if (!providedKey) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: invalid or missing MCP API key'
    };
  }

  const expectedBuf = Buffer.from(configuredKey, 'utf8');
  const providedBuf = Buffer.from(providedKey, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: invalid or missing MCP API key'
    };
  }

  return { ok: true };
}

/**
 * @brief 基于时间加权收益率（TWR）与年化口径计算历史快照区间统计
 * @details 口径与前端 snapshotCalculator.js 中 computeTwrAndAnnualized 保持一致：跨度不足 7 天时不返回年化百分比
 * @param {Array<Object>} snapshots 升序或未排序的快照数组
 * @return {Object} 区间收益统计对象
 */
function computeSnapshotStats(snapshots = []) {
  const map = new Map();
  for (const snap of snapshots) {
    if (!snap || typeof snap.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) {
      continue;
    }
    const totalCNY = Number(snap.totalCNY);
    if (!Number.isFinite(totalCNY)) continue;
    map.set(snap.date, {
      ...snap,
      date: snap.date,
      totalCNY,
      netFlowCNY: Number(snap.netFlowCNY) || 0
    });
  }

  const sorted = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) {
    return {
      count: 0,
      startDate: null,
      endDate: null,
      spanDays: 0,
      startTotalCNY: null,
      endTotalCNY: null,
      totalNetFlowCNY: 0,
      totalProfitCNY: 0,
      twrReturnPct: null,
      annualizedReturnPct: null,
      isShortSpan: true
    };
  }

  if (sorted.length === 1) {
    const only = sorted[0];
    return {
      count: 1,
      startDate: only.date,
      endDate: only.date,
      spanDays: 0,
      startTotalCNY: round2(only.totalCNY),
      endTotalCNY: round2(only.totalCNY),
      totalNetFlowCNY: round2(only.netFlowCNY),
      totalProfitCNY: 0,
      twrReturnPct: 0,
      annualizedReturnPct: null,
      isShortSpan: true
    };
  }

  let growth = 1;
  let totalProfit = 0;
  let totalNetFlow = 0;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const netFlow = Number(curr.netFlowCNY) || 0;
    const profit = curr.totalCNY - prev.totalCNY - netFlow;
    const base = prev.totalCNY + Math.max(0, netFlow);
    const subReturn = base > 0 ? profit / base : 0;

    growth *= (1 + subReturn);
    totalProfit += profit;
    totalNetFlow += netFlow;
  }

  const startDate = sorted[0].date;
  const endDate = sorted[sorted.length - 1].date;
  const spanDays = daysBetweenDates(startDate, endDate);
  const twrReturnPct = round2((growth - 1) * 100);
  const isShortSpan = spanDays < 7;

  let annualizedReturnPct = null;
  if (!isShortSpan && growth > 0) {
    const annualized = Math.pow(growth, 365 / spanDays) - 1;
    if (Number.isFinite(annualized)) {
      annualizedReturnPct = round2(annualized * 100);
    }
  }

  return {
    count: sorted.length,
    startDate,
    endDate,
    spanDays,
    startTotalCNY: round2(sorted[0].totalCNY),
    endTotalCNY: round2(sorted[sorted.length - 1].totalCNY),
    totalNetFlowCNY: round2(totalNetFlow),
    totalProfitCNY: round2(totalProfit),
    twrReturnPct,
    annualizedReturnPct,
    isShortSpan
  };
}

/**
 * @brief 按时间范围筛选升序快照列表（口径与前端 filterSnapshotsByRange 一致）
 * @param {Array<Object>} sortedSnapshots 已按 date 升序排列的快照数组
 * @param {'30d'|'90d'|'1y'|'all'} range 时间范围标识
 * @return {Array<Object>} 筛选后的快照数组
 */
function filterSnapshotsByRange(sortedSnapshots = [], range = '30d') {
  if (sortedSnapshots.length === 0 || range === 'all') {
    return sortedSnapshots;
  }
  const daysMap = { '30d': 30, '90d': 90, '1y': 365 };
  const days = daysMap[range];
  if (!days) return sortedSnapshots;

  const latestDateStr = sortedSnapshots[sortedSnapshots.length - 1].date;
  const [y, m, d] = latestDateStr.split('-').map(Number);
  const cutoff = new Date(Date.UTC(y, m - 1, d));
  cutoff.setUTCDate(cutoff.getUTCDate() - days);
  const cy = cutoff.getUTCFullYear();
  const cm = String(cutoff.getUTCMonth() + 1).padStart(2, '0');
  const cd = String(cutoff.getUTCDate()).padStart(2, '0');
  const cutoffKey = `${cy}-${cm}-${cd}`;

  return sortedSnapshots.filter(item => item.date >= cutoffKey);
}

/**
 * @brief 构建标准 JSON 文本工具返回结构
 * @param {*} data 待序列化的响应数据
 * @return {{ content: Array<{ type: 'text', text: string }> }} MCP 工具响应对象
 */
function jsonToolResult(data) {
  return {
    content: [{
      type: 'text',
      text: JSON.stringify(data, null, 2)
    }]
  };
}

/**
 * @brief 构建标准错误工具返回结构
 * @param {string} message 错误描述信息
 * @return {{ isError: true, content: Array<{ type: 'text', text: string }> }} MCP 错误响应对象
 */
function errorToolResult(message) {
  return {
    isError: true,
    content: [{
      type: 'text',
      text: message
    }]
  };
}

/**
 * @brief 读取资产并按实时汇率估值（可选内存刷新行情，不写回 Firestore）
 * @param {Object} db Firestore 实例
 * @param {Object} marketData 行情与汇率服务
 * @param {boolean} [refreshPrices=false] 是否实时拉取最新股价重估
 * @return {Promise<{ enrichedAssets: Array<Object>, totalCNY: number, rates: Object }>} 估值结果
 */
async function loadValuedAssets(db, marketData, refreshPrices = false) {
  const [assetsSnap, rates] = await Promise.all([
    db.collection('assets').get(),
    marketData.fetchExchangeRates()
  ]);

  const rawAssets = assetsSnap.docs.map(docSnap => {
    const data = docSnap.data() || {};
    return {
      id: docSnap.id,
      name: data.name || '',
      symbol: data.symbol || null,
      market: normalizeMarket(data.market),
      currency: data.currency || 'CNY',
      quantity: Number(data.quantity) || 0,
      price: Number(data.price) || 0,
      type: data.type || '其他',
      account: data.account || '未分配',
      createdAt: serializeTimestamp(data.createdAt),
      updatedAt: serializeTimestamp(data.updatedAt)
    };
  });

  if (refreshPrices) {
    const uniqueSymbols = Array.from(
      new Set(rawAssets.map(a => a.symbol).filter(Boolean).map(s => String(s).trim().toUpperCase()))
    );
    const quoteMap = new Map();
    for (let i = 0; i < uniqueSymbols.length; i++) {
      const sym = uniqueSymbols[i];
      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      const latest = await marketData.fetchQuotePrice(sym);
      if (latest !== null) {
        quoteMap.set(sym, latest);
      }
    }
    for (const asset of rawAssets) {
      if (asset.symbol) {
        const key = String(asset.symbol).trim().toUpperCase();
        if (quoteMap.has(key)) {
          asset.price = quoteMap.get(key);
          asset.priceRefreshed = true;
        }
      }
    }
  }

  let totalCNY = 0;
  const valued = rawAssets.map(asset => {
    const rate = asset.currency === 'CNY' ? 1 : (Number(rates[asset.currency]) || 1);
    const valueOriginal = round2(asset.quantity * asset.price);
    const valueCNY = round2(asset.quantity * asset.price * rate);
    totalCNY += valueCNY;
    return {
      ...asset,
      valueOriginal,
      valueCNY
    };
  });

  totalCNY = round2(totalCNY);
  const enrichedAssets = valued
    .map(asset => ({
      ...asset,
      weightPct: totalCNY > 0 ? round2((asset.valueCNY / totalCNY) * 100) : 0
    }))
    .sort((a, b) => b.valueCNY - a.valueCNY);

  return { enrichedAssets, totalCNY, rates };
}

/**
 * @brief 聚合投资组合总览统计信息
 * @param {Array<Object>} enrichedAssets 已估值并按市值降序排列的资产数组
 * @param {number} totalCNY 总资产人民币估值
 * @param {Object} rates 汇率映射
 * @param {boolean} refreshedPrices 是否已执行内存行情刷新
 * @return {Object} 组合总览对象
 */
function buildPortfolioSummary(enrichedAssets, totalCNY, rates, refreshedPrices) {
  const byMarketMap = {};
  const byAccountMap = {};
  const byCurrencyMap = {};

  for (const asset of enrichedAssets) {
    byMarketMap[asset.market] = (byMarketMap[asset.market] || 0) + asset.valueCNY;
    byAccountMap[asset.account] = (byAccountMap[asset.account] || 0) + asset.valueCNY;
    byCurrencyMap[asset.currency] = (byCurrencyMap[asset.currency] || 0) + asset.valueOriginal;
  }

  const formatDistribution = (mapObj) => Object.entries(mapObj)
    .map(([key, valueCNY]) => ({
      name: key,
      valueCNY: round2(valueCNY),
      weightPct: totalCNY > 0 ? round2((valueCNY / totalCNY) * 100) : 0
    }))
    .sort((a, b) => b.valueCNY - a.valueCNY);

  const byCurrency = Object.entries(byCurrencyMap)
    .map(([currency, valueOriginal]) => {
      const rate = currency === 'CNY' ? 1 : (Number(rates[currency]) || 1);
      const valueCNY = round2(valueOriginal * rate);
      return {
        currency,
        valueOriginal: round2(valueOriginal),
        valueCNY,
        weightPct: totalCNY > 0 ? round2((valueCNY / totalCNY) * 100) : 0
      };
    })
    .sort((a, b) => b.valueCNY - a.valueCNY);

  return {
    asOf: new Date().toISOString(),
    refreshedPrices,
    totalCNY,
    assetCount: enrichedAssets.length,
    rates: {
      CNY: 1,
      USD: Number(rates.USD) || 7.25,
      HKD: Number(rates.HKD) || 0.93
    },
    byMarket: formatDistribution(byMarketMap),
    byAccount: formatDistribution(byAccountMap),
    byCurrency,
    topHoldings: enrichedAssets.slice(0, 10)
  };
}

/**
 * @brief 读取并格式化历史资产快照及统计数据
 * @param {Object} db Firestore 实例
 * @param {Object} [params={}] 筛选参数（range, startDate, endDate, limit）
 * @return {Promise<Object>} 包含 count、stats 与 snapshots 的结果对象
 */
async function querySnapshotsData(db, params = {}) {
  const range = params.range || '30d';
  const limit = Math.min(Math.max(Number(params.limit) || 120, 1), 365);

  const snapshotDocs = await db.collection('asset_snapshots').orderBy('date', 'asc').get();
  let list = snapshotDocs.docs.map(docSnap => {
    const data = docSnap.data() || {};
    return {
      id: docSnap.id,
      date: data.date || docSnap.id,
      totalCNY: round2(data.totalCNY),
      netFlowCNY: round2(data.netFlowCNY),
      byMarket: data.byMarket || {},
      rates: data.rates || {},
      assetCount: Number(data.assetCount) || 0,
      source: data.source || 'auto',
      updatedAt: serializeTimestamp(data.updatedAt)
    };
  });

  if (params.startDate || params.endDate) {
    if (params.startDate) {
      list = list.filter(item => item.date >= params.startDate);
    }
    if (params.endDate) {
      list = list.filter(item => item.date <= params.endDate);
    }
  } else {
    list = filterSnapshotsByRange(list, range);
  }

  if (list.length > limit) {
    list = list.slice(list.length - limit);
  }

  return {
    count: list.length,
    stats: computeSnapshotStats(list),
    snapshots: list
  };
}

/**
 * @brief 创建注册好全部 Tools 与 Resources 的投资组合 MCP Server 实例
 * @param {Object} deps 依赖注入对象
 * @param {Object} deps.db Firestore 实例
 * @param {Object} deps.marketData 行情与汇率模块
 * @param {boolean} [deps.allowWrite=true] 是否允许通过 MCP 修改数据
 * @param {Function} [deps.serverTimestamp] Firestore 服务端时间戳生成函数
 * @return {McpServer} 配置完成的 McpServer 实例
 */
function createPortfolioMcpServer({
  db,
  marketData,
  allowWrite = process.env.MCP_ALLOW_WRITE !== 'false',
  serverTimestamp = () => new Date()
}) {
  const server = new McpServer({
    name: 'antig-fina2-portfolio',
    version: '1.0.0'
  });

  // =========================================================================
  // 注册 9 个 MCP Tools
  // =========================================================================

  server.registerTool(
    'get_portfolio_summary',
    {
      title: '获取投资组合总览',
      description: '汇总当前总资产（人民币）、实时汇率、各市场/账户/币种分布以及前十大重仓资产。可选开启实时行情刷新（仅内存重估，不写回数据库）。',
      inputSchema: {
        refreshPrices: z.boolean().optional().describe('是否实时拉取最新股价并在内存中重估总资产，默认 false')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async ({ refreshPrices = false } = {}) => {
      const { enrichedAssets, totalCNY, rates } = await loadValuedAssets(db, marketData, Boolean(refreshPrices));
      return jsonToolResult(buildPortfolioSummary(enrichedAssets, totalCNY, rates, Boolean(refreshPrices)));
    }
  );

  server.registerTool(
    'list_assets',
    {
      title: '查询持仓资产列表',
      description: '读取并筛选持仓资产明细，支持按市场、账户、币种及名称/代码关键词过滤，并附带人民币估值与仓位占比。',
      inputSchema: {
        market: z.string().optional().describe('按市场筛选，如 A股、美股、港股、现金及等价物'),
        account: z.string().optional().describe('按账户名称关键字筛选，如 IBKR、东吴'),
        currency: z.enum(['CNY', 'USD', 'HKD']).optional().describe('按币种筛选：CNY / USD / HKD'),
        keyword: z.string().optional().describe('按资产名称或股票代码关键字筛选（不区分大小写）')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async ({ market, account, currency, keyword } = {}) => {
      const { enrichedAssets, totalCNY, rates } = await loadValuedAssets(db, marketData, false);
      let filtered = enrichedAssets;

      if (market) {
        const targetMarket = normalizeMarket(market);
        filtered = filtered.filter(a => a.market === targetMarket);
      }
      if (account) {
        const kw = account.trim().toLowerCase();
        filtered = filtered.filter(a => String(a.account || '').toLowerCase().includes(kw));
      }
      if (currency) {
        filtered = filtered.filter(a => a.currency === currency);
      }
      if (keyword) {
        const kw = keyword.trim().toLowerCase();
        filtered = filtered.filter(a =>
          String(a.name || '').toLowerCase().includes(kw) ||
          String(a.symbol || '').toLowerCase().includes(kw)
        );
      }

      const filteredTotalCNY = round2(filtered.reduce((sum, item) => sum + item.valueCNY, 0));
      return jsonToolResult({
        totalPortfolioCNY: totalCNY,
        filteredTotalCNY,
        count: filtered.length,
        rates,
        assets: filtered
      });
    }
  );

  server.registerTool(
    'get_stock_quote',
    {
      title: '查询股票实时行情',
      description: '通过腾讯/新浪财经行情接口查询 A 股、港股、美股实时最新价格（例如 600519.SH、00700.HK、AAPL）。',
      inputSchema: {
        symbol: z.string().min(1).describe('股票代码，如 600519、600519.SH、00700.HK、AAPL')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async ({ symbol }) => {
      const detail = await marketData.fetchQuoteDetail(symbol);
      if (!detail) {
        return errorToolResult(`未查询到股票代码 "${symbol}" 的有效实时价格，请确认代码格式（如 600519.SH、00700.HK、AAPL）。`);
      }
      return jsonToolResult({
        ...detail,
        fetchedAt: new Date().toISOString()
      });
    }
  );

  server.registerTool(
    'upsert_asset',
    {
      title: '新增或更新持仓资产',
      description: '新增一条持仓资产，或根据已有资产 id 更新数量、价格、账户等信息。受 MCP_ALLOW_WRITE 写入开关控制。',
      inputSchema: {
        id: z.string().min(1).optional().describe('已有资产文档 ID；传入则更新，不传则新建'),
        name: z.string().min(1).describe('资产名称，如 贵州茅台、Apple Inc.、美元现金'),
        symbol: z.string().nullable().optional().describe('股票/基金代码，现金类资产可传 null 或省略'),
        market: z.enum(ALLOWED_MARKETS).describe('所属市场：A股 / 美股 / 港股 / 现金及等价物 / 其他'),
        currency: z.enum(ALLOWED_CURRENCIES).describe('计价币种：CNY / USD / HKD'),
        quantity: z.number().finite().nonnegative().describe('持有数量或份额'),
        price: z.number().finite().nonnegative().describe('单价（原币种）'),
        type: z.string().optional().describe('资产类型，如 股票、ETF、现金、国债'),
        account: z.string().optional().describe('所属券商或资金账户名称')
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false
      }
    },
    async (args) => {
      if (!allowWrite) {
        return errorToolResult('当前 MCP 服务处于只读模式（MCP_ALLOW_WRITE=false），禁止执行 upsert_asset 写入操作。');
      }

      const normalizedMarket = normalizeMarket(args.market);
      const payload = {
        name: args.name.trim(),
        symbol: args.symbol === undefined ? null : (args.symbol ? args.symbol.trim().toUpperCase() : null),
        market: normalizedMarket,
        currency: args.currency,
        quantity: Number(args.quantity) || 0,
        price: Number(args.price) || 0,
        type: (args.type && args.type.trim()) || (normalizedMarket === '现金及等价物' ? '现金' : '股票'),
        account: (args.account && args.account.trim()) || '默认账户',
        updatedAt: serverTimestamp()
      };

      const assetsCol = db.collection('assets');
      if (args.id) {
        const docRef = assetsCol.doc(args.id);
        const existing = await docRef.get();
        if (!existing.exists) {
          return errorToolResult(`未找到 id="${args.id}" 的资产记录，无法更新。`);
        }
        await docRef.update(payload);
        return jsonToolResult({
          action: 'updated',
          id: args.id,
          asset: {
            id: args.id,
            ...payload,
            updatedAt: new Date().toISOString()
          }
        });
      }

      const docRef = await assetsCol.add({
        ...payload,
        createdAt: serverTimestamp()
      });
      return jsonToolResult({
        action: 'created',
        id: docRef.id,
        asset: {
          id: docRef.id,
          ...payload,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      });
    }
  );

  server.registerTool(
    'delete_asset',
    {
      title: '删除持仓资产',
      description: '根据资产 id 删除一条持仓记录。受 MCP_ALLOW_WRITE 写入开关控制。',
      inputSchema: {
        id: z.string().min(1).describe('待删除资产的 Firestore 文档 ID')
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true
      }
    },
    async ({ id }) => {
      if (!allowWrite) {
        return errorToolResult('当前 MCP 服务处于只读模式（MCP_ALLOW_WRITE=false），禁止执行 delete_asset 删除操作。');
      }

      const docRef = db.collection('assets').doc(id);
      const existing = await docRef.get();
      if (!existing.exists) {
        return errorToolResult(`未找到 id="${id}" 的资产记录，无法删除。`);
      }

      const deletedData = existing.data() || {};
      await docRef.delete();
      return jsonToolResult({
        action: 'deleted',
        id,
        deletedAsset: {
          id,
          name: deletedData.name || '',
          symbol: deletedData.symbol || null,
          market: normalizeMarket(deletedData.market),
          currency: deletedData.currency || 'CNY',
          quantity: Number(deletedData.quantity) || 0,
          price: Number(deletedData.price) || 0,
          account: deletedData.account || ''
        }
      });
    }
  );

  server.registerTool(
    'get_asset_snapshots',
    {
      title: '查询历史资产快照与收益',
      description: '读取每日总资产快照，并计算区间净转入、绝对收益、时间加权收益率（TWR）及年化收益率（跨度满 7 天时提供）。',
      inputSchema: {
        range: z.enum(ALLOWED_RANGES).optional().describe('时间范围：30d / 90d / 1y / all，默认 30d'),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('自定义起始日期 YYYY-MM-DD'),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('自定义结束日期 YYYY-MM-DD'),
        limit: z.number().int().min(1).max(365).optional().describe('最多返回条数，默认 120，最大 365')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async (args = {}) => {
      const result = await querySnapshotsData(db, args);
      return jsonToolResult(result);
    }
  );

  server.registerTool(
    'get_broker_audit',
    {
      title: '查询券商官方报表与净值曲线',
      description: '读取云端保存的 IBKR/东吴证券官方区间报表摘要（broker_statements）及重建净值曲线（broker_nav_curves）。默认精简逐笔成交与曲线点位以避免上下文过长。',
      inputSchema: {
        broker: z.string().optional().describe('按券商筛选，如 IBKR、DONGWU'),
        account: z.string().optional().describe('按账户名称或账户 ID 关键字筛选'),
        includeSeries: z.boolean().optional().describe('是否包含完整逐日净值曲线点位数组，默认 false'),
        includeTradeRecords: z.boolean().optional().describe('是否包含区间内逐笔成交明细，默认 false')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async ({ broker, account, includeSeries = false, includeTradeRecords = false } = {}) => {
      const [stmtSnap, navSnap] = await Promise.all([
        db.collection('broker_statements').get(),
        db.collection('broker_nav_curves').get()
      ]);

      const brokerKw = broker ? broker.trim().toLowerCase() : '';
      const accountKw = account ? account.trim().toLowerCase() : '';

      const matchFilter = (item) => {
        if (brokerKw && !String(item.broker || '').toLowerCase().includes(brokerKw)) {
          return false;
        }
        if (accountKw) {
          const hitAccount = String(item.account || '').toLowerCase().includes(accountKw);
          const hitAccountId = String(item.accountId || '').toLowerCase().includes(accountKw);
          if (!hitAccount && !hitAccountId) return false;
        }
        return true;
      };

      const statements = stmtSnap.docs
        .map(docSnap => {
          const data = docSnap.data() || {};
          const tradeRecords = Array.isArray(data.tradeRecords) ? data.tradeRecords : [];
          const out = {
            id: docSnap.id,
            broker: data.broker || '',
            account: data.account || '',
            accountId: data.accountId || '',
            baseCurrency: data.baseCurrency || 'USD',
            startDate: data.startDate || '',
            endDate: data.endDate || '',
            beginningNav: data.beginningNav ?? 0,
            endingNav: data.endingNav ?? 0,
            twrPct: data.twrPct ?? null,
            beginningCash: data.beginningCash ?? 0,
            endingCash: data.endingCash ?? 0,
            endingCashByCurrency: data.endingCashByCurrency || {},
            navChange: data.navChange || {},
            stockPerformance: data.stockPerformance || [],
            fxMtmTotal: data.fxMtmTotal ?? 0,
            reconstructedTwr: data.reconstructedTwr ?? null,
            openPositionCount: data.openPositionCount ?? 0,
            entryCount: data.entryCount ?? 0,
            tradeRecordCount: tradeRecords.length,
            updatedAt: serializeTimestamp(data.updatedAt)
          };
          if (includeTradeRecords) {
            out.tradeRecords = tradeRecords;
          }
          return out;
        })
        .filter(matchFilter)
        .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));

      const navCurves = navSnap.docs
        .map(docSnap => {
          const data = docSnap.data() || {};
          let parsedSeries = [];
          if (typeof data.seriesJson === 'string' && data.seriesJson) {
            try {
              const parsed = JSON.parse(data.seriesJson);
              if (Array.isArray(parsed)) parsedSeries = parsed;
            } catch {
              parsedSeries = [];
            }
          } else if (Array.isArray(data.series)) {
            parsedSeries = data.series;
          }

          const out = {
            id: docSnap.id,
            broker: data.broker || '',
            account: data.account || '',
            accountId: data.accountId || docSnap.id,
            startDate: data.startDate || '',
            endDate: data.endDate || '',
            pointCount: Number(data.pointCount) || parsedSeries.length,
            summary: data.summary || null,
            updatedAt: serializeTimestamp(data.updatedAt)
          };
          if (includeSeries) {
            out.series = parsedSeries;
          }
          return out;
        })
        .filter(matchFilter);

      return jsonToolResult({
        statementCount: statements.length,
        navCurveCount: navCurves.length,
        statements,
        navCurves
      });
    }
  );

  server.registerTool(
    'query_ledger',
    {
      title: '查询券商交易与资金流水',
      description: '按券商、账户、标的、类型或起止日期筛选券商明细流水（broker_ledger），按日期降序返回。',
      inputSchema: {
        broker: z.string().optional().describe('按券商筛选，如 IBKR、DONGWU'),
        account: z.string().optional().describe('按账户名称或账户 ID 关键字筛选'),
        symbol: z.string().optional().describe('按股票/标的代码关键字筛选'),
        type: z.string().optional().describe('按流水类型筛选，如 TRADE、DEPOSIT、DIVIDEND'),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('起始日期 YYYY-MM-DD'),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('结束日期 YYYY-MM-DD'),
        limit: z.number().int().min(1).max(200).optional().describe('最大返回条数，默认 50，最大 200')
      },
      annotations: {
        readOnlyHint: true
      }
    },
    async ({ broker, account, symbol, type, startDate, endDate, limit = 50 } = {}) => {
      const ledgerSnap = await db.collection('broker_ledger').get();
      const brokerKw = broker ? broker.trim().toLowerCase() : '';
      const accountKw = account ? account.trim().toLowerCase() : '';
      const symbolKw = symbol ? symbol.trim().toLowerCase() : '';
      const typeKw = type ? type.trim().toLowerCase() : '';
      const maxRows = Math.min(Math.max(Number(limit) || 50, 1), 200);

      const entries = ledgerSnap.docs
        .map(docSnap => {
          const data = docSnap.data() || {};
          return {
            id: docSnap.id,
            ...data,
            updatedAt: serializeTimestamp(data.updatedAt)
          };
        })
        .filter(entry => {
          if (brokerKw && !String(entry.broker || '').toLowerCase().includes(brokerKw)) return false;
          if (accountKw) {
            const hitAcc = String(entry.account || '').toLowerCase().includes(accountKw);
            const hitAccId = String(entry.accountId || '').toLowerCase().includes(accountKw);
            if (!hitAcc && !hitAccId) return false;
          }
          if (symbolKw && !String(entry.symbol || '').toLowerCase().includes(symbolKw)) return false;
          if (typeKw && !String(entry.type || entry.category || '').toLowerCase().includes(typeKw)) return false;
          const dateStr = String(entry.date || entry.tradeDate || '').slice(0, 10);
          if (startDate && dateStr && dateStr < startDate) return false;
          if (endDate && dateStr && dateStr > endDate) return false;
          return true;
        })
        .sort((a, b) => {
          const da = String(a.date || a.tradeDate || '');
          const dbDate = String(b.date || b.tradeDate || '');
          return dbDate.localeCompare(da);
        });

      const totalMatched = entries.length;
      return jsonToolResult({
        totalMatched,
        returnedCount: Math.min(totalMatched, maxRows),
        entries: entries.slice(0, maxRows)
      });
    }
  );

  server.registerTool(
    'record_today_snapshot',
    {
      title: '记录今日资产快照',
      description: '按北京时间今日日期汇总当前全部持仓资产并写入 asset_snapshots。未传 netFlowCNY 时保留当日已有净转入记录。受 MCP_ALLOW_WRITE 写入开关控制。',
      inputSchema: {
        netFlowCNY: z.number().finite().optional().describe('今日净转入人民币金额（正数为转入、负数为转出）；省略时保留已有值'),
        refreshPrices: z.boolean().optional().describe('写入快照前是否实时拉取最新股价重估，默认 false')
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true
      }
    },
    async ({ netFlowCNY, refreshPrices = false } = {}) => {
      if (!allowWrite) {
        return errorToolResult('当前 MCP 服务处于只读模式（MCP_ALLOW_WRITE=false），禁止执行 record_today_snapshot 写入操作。');
      }

      const { enrichedAssets, totalCNY, rates } = await loadValuedAssets(db, marketData, Boolean(refreshPrices));
      if (enrichedAssets.length === 0) {
        return errorToolResult('当前持仓资产为空，未写入今日快照。');
      }

      const byMarket = {};
      for (const asset of enrichedAssets) {
        byMarket[asset.market] = round2((byMarket[asset.market] || 0) + asset.valueCNY);
      }

      const dateKey = getShanghaiDateKey(new Date());
      const snapRef = db.collection('asset_snapshots').doc(dateKey);

      let resolvedNetFlow = 0;
      if (netFlowCNY !== undefined) {
        resolvedNetFlow = round2(netFlowCNY);
      } else {
        const existingSnap = await snapRef.get();
        if (existingSnap.exists) {
          const existingFlow = Number((existingSnap.data() || {}).netFlowCNY);
          if (Number.isFinite(existingFlow)) {
            resolvedNetFlow = round2(existingFlow);
          }
        }
      }

      const record = {
        date: dateKey,
        totalCNY,
        byMarket,
        rates,
        netFlowCNY: resolvedNetFlow,
        assetCount: enrichedAssets.length,
        source: 'mcp',
        updatedAt: serverTimestamp()
      };

      await snapRef.set(record, { merge: true });
      return jsonToolResult({
        action: 'recorded',
        snapshot: {
          ...record,
          updatedAt: new Date().toISOString()
        }
      });
    }
  );

  // =========================================================================
  // 注册 3 个只读 MCP Resources
  // =========================================================================

  server.registerResource(
    'portfolio-summary',
    'portfolio://summary',
    {
      title: '当前投资组合总览',
      description: '当前总资产、各市场/账户/币种占比及前十大重仓（不触发行情刷新）',
      mimeType: 'application/json'
    },
    async (uri) => {
      const { enrichedAssets, totalCNY, rates } = await loadValuedAssets(db, marketData, false);
      const summary = buildPortfolioSummary(enrichedAssets, totalCNY, rates, false);
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2)
        }]
      };
    }
  );

  server.registerResource(
    'portfolio-assets',
    'portfolio://assets',
    {
      title: '当前全部持仓资产',
      description: '全部持仓资产明细及按实时汇率折算的人民币市值',
      mimeType: 'application/json'
    },
    async (uri) => {
      const { enrichedAssets, totalCNY, rates } = await loadValuedAssets(db, marketData, false);
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({
            totalCNY,
            count: enrichedAssets.length,
            rates,
            assets: enrichedAssets
          }, null, 2)
        }]
      };
    }
  );

  server.registerResource(
    'portfolio-snapshots-recent',
    'portfolio://snapshots/recent',
    {
      title: '最近 30 天资产快照',
      description: '最近 30 天每日资产净值快照及区间 TWR/年化收益统计',
      mimeType: 'application/json'
    },
    async (uri) => {
      const data = await querySnapshotsData(db, { range: '30d', limit: 60 });
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(data, null, 2)
        }]
      };
    }
  );

  return server;
}

/**
 * @brief 处理基于无状态 Streamable HTTP 协议的 /api/mcp 请求
 * @details 每次 POST 请求均创建独立 McpServer 与 StreamableHTTPServerTransport，并将预解析的请求体作为第 3 参数传入 handleRequest
 * @param {Object} req HTTP 请求对象
 * @param {Object} res HTTP 响应对象
 * @param {Object} options 运行依赖配置
 * @param {Object} options.db Firestore 实例
 * @param {Object} options.marketData 行情与汇率模块
 * @param {string} [options.apiKey] 鉴权密钥（默认读取 process.env.MCP_API_KEY）
 * @param {boolean} [options.allowWrite] 是否允许写入操作（默认读取 process.env.MCP_ALLOW_WRITE !== 'false'）
 * @param {Function} [options.serverTimestamp] Firestore 时间戳生成函数
 * @return {Promise<void>}
 */
async function handleMcpHttpRequest(req, res, options = {}) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const expectedKey = options.apiKey !== undefined ? options.apiKey : process.env.MCP_API_KEY;
  const authResult = verifyMcpAuth(req, expectedKey);
  if (!authResult.ok) {
    res.status(authResult.status).json({
      jsonrpc: '2.0',
      error: {
        code: authResult.status === 503 ? -32002 : -32001,
        message: authResult.error
      },
      id: null
    });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. This stateless MCP endpoint only accepts POST requests.'
      },
      id: null
    });
    return;
  }

  let parsedBody = req.body;
  if (typeof req.body === 'string') {
    if (req.body.trim().length === 0) {
      parsedBody = undefined;
    } else {
      try {
        parsedBody = JSON.parse(req.body);
      } catch {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32700,
            message: 'Parse error: Invalid JSON request body'
          },
          id: null
        });
        return;
      }
    }
  }

  const allowWrite = options.allowWrite !== undefined
    ? Boolean(options.allowWrite)
    : process.env.MCP_ALLOW_WRITE !== 'false';

  const server = createPortfolioMcpServer({
    db: options.db,
    marketData: options.marketData,
    allowWrite,
    serverTimestamp: options.serverTimestamp
  });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });

  res.on('close', () => {
    Promise.resolve(transport.close()).catch(() => {});
    Promise.resolve(server.close()).catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    console.error('MCP request error:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal server error'
        },
        id: null
      });
    }
  }
}

module.exports = {
  normalizeMarket,
  getShanghaiDateKey,
  serializeTimestamp,
  verifyMcpAuth,
  computeSnapshotStats,
  filterSnapshotsByRange,
  createPortfolioMcpServer,
  handleMcpHttpRequest
};

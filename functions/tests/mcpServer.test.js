/**
 * @file mcpServer.test.js
 * @brief 远程无状态 MCP Server 自动化集成测试
 * @details 基于 Node 内置 node:test 与内存级 Mock Firestore，覆盖鉴权（503/401/Bearer/X-API-Key）、HTTP 方法限制（204/405）、9 个 Tools、3 个 Resources 及只读模式开关
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { handleMcpHttpRequest, getShanghaiDateKey } = require('../mcpServer');

/**
 * @brief 创建内存级 Mock Firestore 数据库实例
 * @param {Object} [seed={}] 初始集合数据映射（collectionName -> { docId: data }）
 * @return {Object} 模拟 Firestore 实例（支持 collection/doc/add/get/set/update/delete/orderBy）
 */
function createMockFirestore(seed = {}) {
  const store = new Map();
  let autoIdSeq = 1;

  for (const [colName, docsObj] of Object.entries(seed)) {
    const colMap = new Map();
    for (const [docId, docData] of Object.entries(docsObj || {})) {
      colMap.set(docId, { ...docData });
    }
    store.set(colName, colMap);
  }

  function ensureCollection(name) {
    if (!store.has(name)) {
      store.set(name, new Map());
    }
    return store.get(name);
  }

  function buildCollectionApi(name, sortField = null, sortDir = 'asc') {
    const colMap = ensureCollection(name);

    return {
      orderBy(field, dir = 'asc') {
        return buildCollectionApi(name, field, dir);
      },
      async get() {
        let entries = Array.from(colMap.entries()).map(([id, data]) => ({
          id,
          data: () => ({ ...data }),
          ref: buildDocRef(name, id)
        }));
        if (sortField) {
          entries.sort((a, b) => {
            const va = String(a.data()[sortField] || '');
            const vb = String(b.data()[sortField] || '');
            return sortDir === 'desc' ? vb.localeCompare(va) : va.localeCompare(vb);
          });
        }
        return {
          empty: entries.length === 0,
          size: entries.length,
          docs: entries
        };
      },
      async add(data) {
        const id = `mock_id_${autoIdSeq++}`;
        colMap.set(id, { ...data });
        return { id };
      },
      doc(docId) {
        return buildDocRef(name, docId);
      }
    };
  }

  function buildDocRef(colName, docId) {
    const colMap = ensureCollection(colName);
    return {
      id: docId,
      async get() {
        const exists = colMap.has(docId);
        const data = exists ? { ...colMap.get(docId) } : undefined;
        return {
          id: docId,
          exists,
          data: () => data
        };
      },
      async set(data, options = {}) {
        if (options.merge && colMap.has(docId)) {
          colMap.set(docId, { ...colMap.get(docId), ...data });
        } else {
          colMap.set(docId, { ...data });
        }
      },
      async update(data) {
        if (!colMap.has(docId)) {
          throw new Error(`Document ${colName}/${docId} does not exist`);
        }
        colMap.set(docId, { ...colMap.get(docId), ...data });
      },
      async delete() {
        colMap.delete(docId);
      }
    };
  }

  return {
    collection(name) {
      return buildCollectionApi(name);
    },
    _dump(name) {
      return Object.fromEntries(ensureCollection(name).entries());
    }
  };
}

/**
 * @brief 创建模拟 Express req.body 预解析的本地 HTTP 测试服务器
 * @param {Function} getOptions 返回传给 handleMcpHttpRequest 的配置对象
 * @return {Promise<{ baseUrl: string, close: Function }>} 测试服务器信息
 */
async function startTestHttpServer(getOptions) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) {
        try {
          req.body = JSON.parse(raw);
        } catch {
          req.body = raw;
        }
      } else {
        req.body = undefined;
      }

      // 补齐 Express 风格辅助方法（status/json/send）
      res.status = (code) => {
        res.statusCode = code;
        return res;
      };
      res.json = (obj) => {
        if (!res.getHeader('Content-Type')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        res.end(JSON.stringify(obj));
      };
      res.send = (text) => {
        res.end(text);
      };

      await handleMcpHttpRequest(req, res, getOptions());
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

/**
 * @brief 发送 JSON-RPC 请求到测试 MCP 服务器
 * @param {string} url 目标地址
 * @param {Object} rpcPayload JSON-RPC 载荷
 * @param {Object} [headers={}] 额外请求头
 * @return {Promise<{ status: number, body: Object, headers: Headers }>} HTTP 响应
 */
async function postMcpRpc(url, rpcPayload, headers = {}) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers
    },
    body: JSON.stringify(rpcPayload)
  });
  const text = await resp.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { rawText: text };
  }
  return { status: resp.status, body, headers: resp.headers };
}

/**
 * @brief 构造默认测试种子数据集与 Mock 行情模块
 * @return {{ seed: Object, mockMarketData: Object }} 测试固件
 */
function createTestFixture() {
  const seed = {
    assets: {
      asset_1: {
        name: '贵州茅台',
        symbol: '600519.SH',
        market: 'A股',
        currency: 'CNY',
        quantity: 100,
        price: 1500,
        type: '股票',
        account: '东吴证券'
      },
      asset_2: {
        name: 'Apple Inc.',
        symbol: 'AAPL',
        market: '美股',
        currency: 'USD',
        quantity: 10,
        price: 200,
        type: '股票',
        account: 'IBKR'
      },
      asset_3: {
        name: '美元现金',
        symbol: null,
        market: '现金',
        currency: 'USD',
        quantity: 1000,
        price: 1,
        type: '现金',
        account: 'IBKR'
      }
    },
    asset_snapshots: {
      '2026-12-01': {
        date: '2026-12-01',
        totalCNY: 160000,
        netFlowCNY: 0,
        byMarket: { 'A股': 140000, '美股': 20000 },
        assetCount: 3,
        source: 'scheduled'
      },
      '2026-12-05': {
        date: '2026-12-05',
        totalCNY: 168000,
        netFlowCNY: 5000,
        byMarket: { 'A股': 145000, '美股': 23000 },
        assetCount: 3,
        source: 'manual'
      },
      '2026-12-10': {
        date: '2026-12-10',
        totalCNY: 171500,
        netFlowCNY: 0,
        byMarket: { 'A股': 150000, '美股': 14500, '现金及等价物': 7000 },
        assetCount: 3,
        source: 'scheduled'
      }
    },
    broker_statements: {
      'U1234_2026-11-01_2026-11-30': {
        broker: 'IBKR',
        account: '盈透证券 (1234)',
        accountId: 'U1234567',
        baseCurrency: 'USD',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        beginningNav: 20000,
        endingNav: 21500,
        twrPct: 7.5,
        tradeRecords: [{ symbol: 'AAPL', qty: 10, price: 195 }]
      }
    },
    broker_nav_curves: {
      'U1234567': {
        broker: 'IBKR',
        account: '盈透证券 (1234)',
        accountId: 'U1234567',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        pointCount: 2,
        summary: { twrPct: 7.5 },
        seriesJson: JSON.stringify([
          { date: '2026-11-01', nav: 20000 },
          { date: '2026-11-30', nav: 21500 }
        ])
      }
    },
    broker_ledger: {
      'ledger_1': {
        broker: 'IBKR',
        account: '盈透证券 (1234)',
        symbol: 'AAPL',
        type: 'TRADE',
        date: '2026-11-15',
        amount: -1950,
        currency: 'USD'
      },
      'ledger_2': {
        broker: 'DONGWU',
        account: '东吴证券',
        symbol: '600519.SH',
        type: 'DIVIDEND',
        date: '2026-11-20',
        amount: 2500,
        currency: 'CNY'
      }
    }
  };

  const mockMarketData = {
    async fetchExchangeRates() {
      return { USD: 7.0, HKD: 0.9, CNY: 1.0 };
    },
    async fetchQuotePrice(symbol) {
      const prices = {
        '600519.SH': 1550,
        'AAPL': 210
      };
      return prices[String(symbol || '').toUpperCase()] ?? null;
    },
    async fetchQuoteDetail(symbol) {
      const sym = String(symbol || '').trim().toUpperCase();
      if (sym === 'AAPL') {
        return { symbol: 'AAPL', market: '美股', price: 210, source: 'tencent' };
      }
      if (sym === '600519.SH') {
        return { symbol: '600519.SH', market: 'A股', price: 1550, source: 'sina' };
      }
      return null;
    }
  };

  return { seed, mockMarketData };
}

test('鉴权校验与 HTTP 方法约束（503 / 401 / 204 / 405）', async () => {
  const { seed, mockMarketData } = createTestFixture();
  const db = createMockFirestore(seed);

  let currentApiKey = '';
  const server = await startTestHttpServer(() => ({
    db,
    marketData: mockMarketData,
    apiKey: currentApiKey,
    allowWrite: true
  }));

  try {
    // 1. 未配置 MCP_API_KEY 返回 503
    const res503 = await postMcpRpc(server.baseUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(res503.status, 503);

    // 2. 配置密钥后，缺失或错误密钥返回 401
    currentApiKey = 'super-secret-token-123';
    const res401Missing = await postMcpRpc(server.baseUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(res401Missing.status, 401);

    const res401Wrong = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { Authorization: 'Bearer wrong-token' }
    );
    assert.equal(res401Wrong.status, 401);

    // 3. OPTIONS 预检返回 204
    const optResp = await fetch(server.baseUrl, { method: 'OPTIONS' });
    assert.equal(optResp.status, 204);

    // 4. GET 与 DELETE 返回 405 Method Not Allowed
    const getResp = await fetch(server.baseUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${currentApiKey}` }
    });
    assert.equal(getResp.status, 405);

    const delResp = await fetch(server.baseUrl, {
      method: 'DELETE',
      headers: { 'X-API-Key': currentApiKey }
    });
    assert.equal(delResp.status, 405);

    // 5. X-API-Key 鉴权也能正常初始化
    const initResp = await postMcpRpc(
      server.baseUrl,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' }
        }
      },
      { 'X-API-Key': currentApiKey }
    );
    assert.equal(initResp.status, 200);
    assert.equal(initResp.body.result.serverInfo.name, 'antig-fina2-portfolio');
  } finally {
    await server.close();
  }
});

test('MCP 全部 9 个 Tools 与 3 个 Resources 端到端验证', async () => {
  const { seed, mockMarketData } = createTestFixture();
  const db = createMockFirestore(seed);
  const apiKey = 'test-bearer-secret';
  const authHeaders = { Authorization: `Bearer ${apiKey}` };

  const server = await startTestHttpServer(() => ({
    db,
    marketData: mockMarketData,
    apiKey,
    allowWrite: true
  }));

  try {
    // 1. tools/list 检查全部 9 个工具
    const toolsListRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} },
      authHeaders
    );
    assert.equal(toolsListRes.status, 200);
    const toolNames = toolsListRes.body.result.tools.map(t => t.name).sort();
    assert.deepEqual(toolNames, [
      'delete_asset',
      'get_asset_snapshots',
      'get_broker_audit',
      'get_portfolio_summary',
      'get_stock_quote',
      'list_assets',
      'query_ledger',
      'record_today_snapshot',
      'upsert_asset'
    ]);

    // 2. resources/list 与逐个 resources/read
    const resList = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 11, method: 'resources/list', params: {} },
      authHeaders
    );
    assert.equal(resList.status, 200);
    const uris = resList.body.result.resources.map(r => r.uri).sort();
    assert.deepEqual(uris, [
      'portfolio://assets',
      'portfolio://snapshots/recent',
      'portfolio://summary'
    ]);

    for (const uri of uris) {
      const readRes = await postMcpRpc(
        server.baseUrl,
        { jsonrpc: '2.0', id: 12, method: 'resources/read', params: { uri } },
        authHeaders
      );
      assert.equal(readRes.status, 200);
      const parsed = JSON.parse(readRes.body.result.contents[0].text);
      assert.ok(parsed && typeof parsed === 'object');
    }

    // 3. get_portfolio_summary（不刷新 vs 内存刷新）
    const summaryRaw = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'get_portfolio_summary', arguments: {} } },
      authHeaders
    );
    const summaryData = JSON.parse(summaryRaw.body.result.content[0].text);
    // 100*1500 + 10*200*7 + 1000*1*7 = 150000 + 14000 + 7000 = 171000
    assert.equal(summaryData.totalCNY, 171000);
    assert.equal(summaryData.assetCount, 3);

    const summaryRefreshed = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'get_portfolio_summary', arguments: { refreshPrices: true } } },
      authHeaders
    );
    const refreshedData = JSON.parse(summaryRefreshed.body.result.content[0].text);
    // 100*1550 + 10*210*7 + 1000*1*7 = 155000 + 14700 + 7000 = 176700
    assert.equal(refreshedData.totalCNY, 176700);
    assert.equal(refreshedData.refreshedPrices, true);

    // 4. list_assets（含市场归并过滤：现金 -> 现金及等价物）
    const listCashRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'list_assets', arguments: { market: '现金' } } },
      authHeaders
    );
    const listCashData = JSON.parse(listCashRes.body.result.content[0].text);
    assert.equal(listCashData.count, 1);
    assert.equal(listCashData.assets[0].market, '现金及等价物');

    // 5. get_stock_quote（命中与未命中）
    const quoteOk = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'get_stock_quote', arguments: { symbol: 'AAPL' } } },
      authHeaders
    );
    assert.equal(JSON.parse(quoteOk.body.result.content[0].text).price, 210);

    const quoteMiss = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'get_stock_quote', arguments: { symbol: 'UNKNOWN_SYM' } } },
      authHeaders
    );
    assert.equal(quoteMiss.body.result.isError, true);

    // 6. upsert_asset（新建 + 更新）与 delete_asset（正常 + 不存在）
    const createRes = await postMcpRpc(
      server.baseUrl,
      {
        jsonrpc: '2.0',
        id: 18,
        method: 'tools/call',
        params: {
          name: 'upsert_asset',
          arguments: {
            name: '腾讯控股',
            symbol: '00700.HK',
            market: '港股',
            currency: 'HKD',
            quantity: 100,
            price: 400,
            account: 'IBKR'
          }
        }
      },
      authHeaders
    );
    const created = JSON.parse(createRes.body.result.content[0].text);
    assert.equal(created.action, 'created');
    assert.ok(created.id);

    const updateRes = await postMcpRpc(
      server.baseUrl,
      {
        jsonrpc: '2.0',
        id: 19,
        method: 'tools/call',
        params: {
          name: 'upsert_asset',
          arguments: {
            id: created.id,
            name: '腾讯控股',
            symbol: '00700.HK',
            market: '港股',
            currency: 'HKD',
            quantity: 200,
            price: 410,
            account: 'IBKR'
          }
        }
      },
      authHeaders
    );
    const updated = JSON.parse(updateRes.body.result.content[0].text);
    assert.equal(updated.action, 'updated');
    assert.equal(updated.asset.quantity, 200);

    const deleteRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'delete_asset', arguments: { id: created.id } } },
      authHeaders
    );
    assert.equal(JSON.parse(deleteRes.body.result.content[0].text).action, 'deleted');

    const deleteMissingRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'delete_asset', arguments: { id: 'non_existent' } } },
      authHeaders
    );
    assert.equal(deleteMissingRes.body.result.isError, true);

    // 7. get_asset_snapshots（含 TWR 与年化计算）
    const snapRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'get_asset_snapshots', arguments: { range: 'all' } } },
      authHeaders
    );
    const snapData = JSON.parse(snapRes.body.result.content[0].text);
    assert.equal(snapData.count, 3);
    assert.equal(snapData.stats.spanDays, 9);
    assert.equal(snapData.stats.isShortSpan, false);
    assert.equal(snapData.stats.totalProfitCNY, 6500);
    assert.ok(typeof snapData.stats.annualizedReturnPct === 'number');

    // 8. get_broker_audit（默认精简 vs includeSeries/includeTradeRecords）
    const auditCompact = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'get_broker_audit', arguments: {} } },
      authHeaders
    );
    const auditCompactData = JSON.parse(auditCompact.body.result.content[0].text);
    assert.equal(auditCompactData.statementCount, 1);
    assert.equal(auditCompactData.statements[0].tradeRecords, undefined);
    assert.equal(auditCompactData.navCurves[0].series, undefined);

    const auditFull = await postMcpRpc(
      server.baseUrl,
      {
        jsonrpc: '2.0',
        id: 24,
        method: 'tools/call',
        params: { name: 'get_broker_audit', arguments: { includeSeries: true, includeTradeRecords: true } }
      },
      authHeaders
    );
    const auditFullData = JSON.parse(auditFull.body.result.content[0].text);
    assert.equal(auditFullData.statements[0].tradeRecords.length, 1);
    assert.equal(auditFullData.navCurves[0].series.length, 2);

    // 9. query_ledger（筛选条件与排序）
    const ledgerRes = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'query_ledger', arguments: { broker: 'DONGWU' } } },
      authHeaders
    );
    const ledgerData = JSON.parse(ledgerRes.body.result.content[0].text);
    assert.equal(ledgerData.totalMatched, 1);
    assert.equal(ledgerData.entries[0].symbol, '600519.SH');

    // 10. record_today_snapshot（显式写入与保留原有 netFlowCNY）
    const todayKey = getShanghaiDateKey(new Date());
    const rec1 = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 26, method: 'tools/call', params: { name: 'record_today_snapshot', arguments: { netFlowCNY: 3200 } } },
      authHeaders
    );
    const rec1Data = JSON.parse(rec1.body.result.content[0].text);
    assert.equal(rec1Data.snapshot.date, todayKey);
    assert.equal(rec1Data.snapshot.netFlowCNY, 3200);

    const rec2 = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 27, method: 'tools/call', params: { name: 'record_today_snapshot', arguments: {} } },
      authHeaders
    );
    const rec2Data = JSON.parse(rec2.body.result.content[0].text);
    assert.equal(rec2Data.snapshot.netFlowCNY, 3200);
  } finally {
    await server.close();
  }
});

test('只读模式（allowWrite: false）拒绝全部写入操作且只读正常', async () => {
  const { seed, mockMarketData } = createTestFixture();
  const db = createMockFirestore(seed);
  const apiKey = 'readonly-secret';
  const authHeaders = { Authorization: `Bearer ${apiKey}` };

  const server = await startTestHttpServer(() => ({
    db,
    marketData: mockMarketData,
    apiKey,
    allowWrite: false
  }));

  try {
    const readSummary = await postMcpRpc(
      server.baseUrl,
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'get_portfolio_summary', arguments: {} } },
      authHeaders
    );
    assert.equal(readSummary.status, 200);
    assert.ok(!readSummary.body.result.isError);

    const writeCalls = [
      {
        name: 'upsert_asset',
        arguments: { name: '测试资产', market: 'A股', currency: 'CNY', quantity: 1, price: 10 }
      },
      {
        name: 'delete_asset',
        arguments: { id: 'asset_1' }
      },
      {
        name: 'record_today_snapshot',
        arguments: {}
      }
    ];

    for (const call of writeCalls) {
      const res = await postMcpRpc(
        server.baseUrl,
        { jsonrpc: '2.0', id: 31, method: 'tools/call', params: call },
        authHeaders
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.result.isError, true);
    }

    // 确认 asset_1 未被删除且未新增资产
    assert.equal(Object.keys(db._dump('assets')).length, 3);
  } finally {
    await server.close();
  }
});

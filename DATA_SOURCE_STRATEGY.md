# 免费数据源策略与长期保持指南

本文档固化项目在 **A股、港股、美股** 行情与 **汇率** 获取上经过实战验证的免费、免 API Key 策略及关键避坑细节，便于后续维护、排障和跨平台移植。

---

## 一、数据源总览矩阵（全免费、免 API Key）

经过对 FMP（403 / Key 受限）和 Alpha Vantage（5 次/分钟严格限流）的淘汰，项目采用 **“腾讯为主、新浪兜底、OpenER 查汇率、同源 `/api/*` 代理”** 的稳定架构：

| 业务场景 | 覆盖市场 | 主数据源 | 备用数据源 | 本地开发代理（Vite） | 线上生产代理（Firebase Functions） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **股票搜索联想** | A股 / 港股 / 美股 | **腾讯 Smartbox**<br>`http://smartbox.gtimg.cn/s3/?t=all&q=` | **新浪 Suggest**（仅中文且腾讯无结果时触发）<br>`https://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=` | `/api/tencent/suggest`<br>`/api/sina/suggest` | `/api/**` → `exports.api` |
| **实时报价** | A股 / 港股 / 美股 | **腾讯行情 Gtimg**<br>`http://qt.gtimg.cn/q=` | **新浪行情**<br>`http://hq.sinajs.cn/list=` | `/api/tencent/quote`<br>`/api/sina/quote` | `/api/**` → `exports.api` |
| **汇率换算** | USD / HKD / CNY | **Open Exchange Rates API**<br>`https://open.er-api.com/v6/latest/CNY` | 本地 DB 缓存 → 默认兜底汇率（`USD: 7.25`, `HKD: 0.93`） | 前端直连（支持 CORS） | 前端直连（支持 CORS） |

---

## 二、市场识别与代码映射规则

### 1. 标准内部代码格式（`detectMarket`）
- **A股**：6 位数字，或 6 位数字 + `.SS` / `.SZ` / `.SH` / `.SHH` / `.SHZ`（例如 `600519.SS`、`000001.SZ`）→ 币种 `CNY`
- **港股**：4–5 位数字 + `.HK`（例如 `00700.HK`、`09988.HK`）→ 币种 `HKD`
- **美股**：其余英文字母代码（例如 `AAPL`、`MSFT`）→ 币种 `USD`

### 2. 上游代码转换规则

| 市场 | 内部标准格式 | 腾讯上游格式（`buildTencentCode`） | 新浪上游格式（`buildSinaCode`） | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **A股（沪）** | `600519.SS` | `sh600519` | `sh600519` | `.SH` / `.SS` / `.SHH` 或 `6` 开头转 `sh` |
| **A股（深）** | `000001.SZ` | `sz000001` | `sz000001` | 其余 A 股转 `sz` |
| **港股** | `00700.HK` | `hk00700` | `rt_hk00700` | 去除 `.HK` 后左侧 `padStart(5, '0')` 补足 5 位 |
| **美股** | `AAPL` | `usAAPL` | `gb_aapl` | 腾讯前缀 `us` + 大写；新浪前缀 `gb_` + 小写 |

> **美股搜索联想截断规则**：腾讯 Smartbox 返回的美股代码常带交易所后缀（如 `aapl.oq`），解析时必须执行 `code.split('.')[0].toUpperCase()` 转换为标准 `AAPL`。

---

## 三、响应解析与字段索引映射（防踩坑核心）

### 1. 腾讯报价（`http://qt.gtimg.cn/q=...`）
返回格式示例：`v_hk00700="100~腾讯控股~00700~400.00~398.00~...";`

三市场（A股 / 港股 / 美股）核心字段索引**完全统一**（按 `~` 切分）：
- `values[1]`：股票名称
- `values[3]`：**当前价格**（⚠️ 切勿误取 `values[6]`，该字段为成交量）
- `values[4]`：昨日收盘价
- `values[31]`：涨跌额
- `values[32]`：涨跌幅（`%`）
- 若返回短格式（`values.length <= 32`），则使用 `price - preClose` 与 `(change / preClose) * 100` 兜底计算涨跌。

### 2. 新浪报价（`http://hq.sinajs.cn/list=...`）
返回格式示例：`var hq_str_sh600519="贵州茅台,1500.00,...";`，按 `,` 切分，**三市场索引不同**：

| 市场 | 名称 | 现价 | 昨收 | 涨跌额 | 涨跌幅（`%`） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A股** | `data[0]` | `data[3]` | `data[2]` | `price - preClose` | `(change / preClose) * 100` |
| **港股** | `data[1]`（若为空或 `'CN_Name'` 取 `data[0]`） | `data[6]` | `data[3]` | `price - preClose` | `(change / preClose) * 100` |
| **美股** | `data[0]` | `data[1]` | — | `data[4]` | `data[2]` |

### 3. 搜索结果解析
- **腾讯 Smartbox**：提取 `v_hint="..."`，按 `^` 分隔候选，再按 `~` 分隔字段：`[0]` 市场（`sh`/`sz`/`hk`/`us`）、`[1]` 代码、`[2]` 名称、`[3]` 拼音。
- **新浪 Suggest**：提取 `="..."`，按 `;` 分隔候选，再按 `,` 分隔字段：`[0]` 名称、`[1]` 类型码、`[2]` 纯代码、`[3]` 带前缀完整代码（必须取 `fields[3]` 识别市场）。

---

## 四、关键避坑清单

1. **新浪英语拼音误判**：新浪 Suggest 会把英文代码按拼音首字母匹配到 A 股（例如搜 `AAPL` 返回“安培龙”）。因此搜索**全量优先走腾讯 Smartbox**，仅在输入包含中文字符（`/[\u4e00-\u9fff]/`）且腾讯无结果时才触发新浪兜底。
2. **反爬请求头**：新浪接口必须携带 `Referer: http://finance.sina.com.cn` 与 `User-Agent`，否则直接返回 403。
3. **GBK 编码转换**：腾讯与新浪接口均返回 **GBK** 字节流，服务端代理层必须使用 `iconv-lite` 解码为 UTF-8，否则中文股票名乱码。
4. **同构 `/api/*` 代理**：浏览器无法直连 `http://qt.gtimg.cn` 和 `http://hq.sinajs.cn`（CORS + Mixed Content + Referer 限制）。本地通过 Vite 插件（`src/server/tencentApiPlugin.js`、`src/server/sinaApiPlugin.js`）拦截，线上通过 `firebase.json` 将 `/api/**` 重写到 `functions/index.js`，保证前端代码完全环境无关。

---

## 五、长期保持与迁移策略

1. **接口契约隔离（低成本跨平台迁移）**
   - 前端只依赖 4 个同源 REST 路由：`/api/tencent/suggest`、`/api/tencent/quote`、`/api/sina/suggest`、`/api/sina/quote`。
   - 未来若迁离 Firebase（如迁移至 Cloudflare Workers、Vercel Serverless、Nginx 或自建 Node/Express 服务），只需将 `functions/index.js` 中约 140 行的转发与 GBK 转码逻辑迁移至新后端即可，前端业务代码零修改。
2. **三市场冒烟校验基准**
   - 每次改动数据源、代理或解析器后，建议用以下 3 个基准标的分别验证搜索联想与实时报价（重点确认价格为合理股价而非成交量）：
     - A股：`600519.SS`（贵州茅台）
     - 港股：`00700.HK`（腾讯控股）
     - 美股：`AAPL`（苹果）
3. **三级容灾与频控保护**
   - **主备降级**：腾讯主源 → 新浪备源 → 本地持久化缓存（避免接口抖动导致页面归零）。
   - **搜索缓存**：`stockApi.js` 已内置 60 秒搜索缓存（`SEARCH_CACHE_TTL_MS`），减少输入联想触发频率限制。
   - **批量查询扩展方向**：腾讯 `qt.gtimg.cn/q=sh600519,hk00700,usAAPL` 原生支持逗号拼接批量报价，若后续持仓数量大幅增加，可将前端循环单查合并为单次批量请求。
4. **双端基线备份**
   - 稳定版本同时保留 GitHub 分支 + Tag（如 `v2.0-datasource-stable`）与 Google Drive `MyApp` 备份，确保随时可回滚至已验证基线。

# 个人跨市场财务汇总 Dashboard

一个基于 Web 的个人财务数据汇总工具，支持 A 股、美股、港股及无风险资产的统一管理与可视化展示。采用极简的 Apple 风格设计，所有数据存储在本地，安全隐私。

## ✨ 主要功能

- **多市场支持**：
  - **A 股**：支持沪深股市（如 `600519.SS`）。
  - **美股**：支持 NASDAQ/NYSE 等主流交易所（如 `AAPL`, `MSFT`）。
  - **港股**：支持港交所股票（如 `0700.HK`）。
  - **其他资产**：支持现金、国债等无风险资产记录。

- **资产管理**：
  - 手动添加/编辑/删除资产记录。
  - 支持 CSV 批量导入（提供标准模板）。
  - 自动计算持仓市值。

- **可视化仪表盘**：
  - 资产分布饼图（按市场分类）。
  - 风险资产与无风险资产比例分析。
  - 实时总资产汇总（自动折算为人民币）。

- **实时数据汇率**：
  - 集成实时股票行情 API（Alpha Vantage / FMP）。
  - 自动获取 USD/CNY 和 HKD/CNY 汇率，统一以人民币计价。

- **数据隐私**：
  - 所有数据仅存储在浏览器本地数据库 (IndexedDB) 中。
  - 不会上任何数据到外部服务器，确保隐私安全。

## 🛠️ 技术栈

- **核心框架**：Vanilla JavaScript (ES Modules)
- **构建工具**：Vite
- **样式设计**：原生 CSS Variables (Apple-style Design System)
- **数据存储**：Dexie.js (IndexedDB Wrapper)
- **图表展示**：Chart.js
- **数据处理**：Papaparse (CSV 解析)

## 🚀 快速开始

### 1. 环境准备

确保您的电脑已安装 [Node.js](https://nodejs.org/) (推荐 v16+)。

### 2. 安装依赖

在项目根目录下运行终端命令：

```bash
npm install
```

### 3. 启动项目

```bash
npm run dev
```

启动后，访问终端显示的本地地址（通常是 `http://localhost:5173`）即可使用。

## 📖 使用指南

### 添加资产
1. 点击页面右上角的 **"添加资产"** 按钮。
2. 输入股票代码或名称进行搜索（支持模糊搜索）。
3. 选择正确的市场（A股/美股/港股）。
4. 输入持仓数量和成本价。
5. 点击保存。

### 批量导入
1. 进入 **"设置"** 页面。
2. 点击 **"下载示例"** 获取 CSV 模板。
3. 按照模板格式填入资产数据。
4. 在资产列表页或导入入口上传 CSV 文件。

### 刷新汇率
1. 进入 **"设置"** 页面。
2. 查看当前美元/港币汇率。
3. 点击 **"刷新汇率"** 按钮获取最新数据。

### 清空数据
如果需要重置所有数据，可在 **"设置"** 页面点击 **"清空数据"** 按钮（请谨慎操作，不可恢复）。

## ⚙️ 配置说明

### 股票数据 API
项目默认通过 `stockApi.js` 连接外部 API 获取行情。默认配置使用的是 Alpha Vantage / Financial Modeling Prep 的免费接口。

如需修改 API Key 或切换提供商，请编辑 `src/services/stockApi.js` 文件：

```javascript
// src/services/stockApi.js

// 选择 API 提供商: 'FMP' 或 'ALPHA_VANTAGE'
const API_PROVIDER = 'ALPHA_VANTAGE';

// 修改对应的 API Key
const FMP_API_KEY = '您的_FMP_KEY';
const ALPHA_VANTAGE_API_KEY = '您的_AV_KEY';
```

---

**注意**：本项目仅供个人学习和参考使用，投资有风险，理财需谨慎。

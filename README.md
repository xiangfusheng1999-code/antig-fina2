# 个人跨市场财务汇总 Dashboard

![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)
![License](https://img.shields.io/badge/license-MIT-green.svg)
![Node](https://img.shields.io/badge/node-%3E%3D16.0.0-brightgreen.svg)

一个基于 Web 的个人财务数据汇总工具，支持 A 股、美股、港股及无风险资产的统一管理与可视化展示。采用极简的 Apple 风格设计，数据存储在云端并支持离线缓存，多端同步使用。

## 🌐 在线演示

**体验地址**: [https://antig-fina2git-22242749-2e386.web.app](https://antig-fina2git-22242749-2e386.web.app)

> [!NOTE]
> 在线版本需要登录账号，数据与账号绑定，可跨设备同步。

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

- **账号隔离与同步**：
  - 数据与账号绑定，支持多端同步与离线缓存。
  - 每个用户的数据独立隔离，默认互不可见。

## 🛠️ 技术栈

- **核心框架**：Vanilla JavaScript (ES Modules)
- **构建工具**：Vite
- **样式设计**：原生 CSS Variables (Apple-style Design System)
- **数据存储**：Firebase Firestore（含离线缓存）
- **用户认证**：Firebase Auth（邮箱/密码 + Google 登录）
- **图表展示**：Chart.js
- **数据处理**：Papaparse (CSV 解析)

## 🚀 快速开始

### 方式一：从 GitHub 克隆（推荐）

#### 1. 克隆仓库

```bash
# 使用 HTTPS（推荐）
git clone https://github.com/YOUR_USERNAME/antig-fina2.git

# 或使用 SSH
git clone git@github.com:YOUR_USERNAME/antig-fina2.git

# 进入项目目录
cd antig-fina2
```

#### 2. 安装依赖

确保您的电脑已安装 [Node.js](https://nodejs.org/) (推荐 v16+)。

```bash
npm install
```

#### 3. 启动项目

**选项 A：使用一键启动脚本（Windows）**

双击项目根目录下的脚本文件：
- **PowerShell 用户**：双击 `start.ps1`
- **命令提示符用户**：双击 `start.bat`

脚本会自动检查依赖、安装（如需要）并启动开发服务器。

**选项 B：使用 npm 命令**

```bash
# 启动开发服务器
npm run dev

# 或自动打开浏览器
npm start
```

启动后，访问终端显示的本地地址（通常是 `http://localhost:5173`）即可使用。

### 方式二：下载 ZIP 压缩包

1. 点击 GitHub 仓库页面的绿色 **"Code"** 按钮
2. 选择 **"Download ZIP"**
3. 解压到本地目录
4. 按照上述第 2、3 步操作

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

## 🔐 Firebase 配置

本项目使用 Firebase Auth + Firestore，需要在本地配置环境变量：

1. 在项目根目录创建 `.env`，填入你的 Firebase Web 配置：

```bash
VITE_FIREBASE_API_KEY=你的_apiKey
VITE_FIREBASE_AUTH_DOMAIN=你的_authDomain
VITE_FIREBASE_PROJECT_ID=你的_projectId
VITE_FIREBASE_STORAGE_BUCKET=你的_storageBucket
VITE_FIREBASE_MESSAGING_SENDER_ID=你的_messagingSenderId
VITE_FIREBASE_APP_ID=你的_appId
```

2. 在 Firebase 控制台启用登录方式：
   - 邮箱/密码
   - Google 登录

3. Firestore 安全规则（多用户隔离示例）：

```txt
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
  }
}
```

## 💡 常见问题（FAQ）

### Q1: 数据存储在哪里？
数据存储在 Firebase Firestore 中，并与用户账号绑定。支持多端同步与离线缓存。

### Q2: 数据会丢失吗？
只要账号正常可用，数据会持久保存。建议：
- 定期使用"设置"页面的导出功能备份数据
- 避免账号被误删或权限变更

### Q3: 如何配置 API 密钥？
编辑 `src/services/stockApi.js` 文件：

```javascript
// 选择 API 提供商: 'FMP' 或 'ALPHA_VANTAGE'
const API_PROVIDER = 'ALPHA_VANTAGE';

// 修改对应的 API Key
const FMP_API_KEY = '您的_FMP_KEY';
const ALPHA_VANTAGE_API_KEY = '您的_AV_KEY';
```

免费 API 密钥获取：
- **Alpha Vantage**: [alphavantage.co/support/#api-key](https://www.alphavantage.co/support/#api-key)
- **Financial Modeling Prep**: [site.financialmodelingprep.com/developer/docs](https://site.financialmodelingprep.com/developer/docs)

### Q4: 支持哪些浏览器？
推荐使用现代浏览器的最新版本：
- ✅ Chrome 90+
- ✅ Edge 90+
- ✅ Firefox 88+
- ✅ Safari 14+

### Q5: CSV 导入格式是什么？
在"设置"页面可以下载标准模板。基本格式：

```csv
名称,代码,市场,类型,数量,价格,币种
贵州茅台,600519.SS,A股,股票,100,1800,CNY
苹果公司,AAPL,美股,股票,50,150,USD
腾讯控股,0700.HK,港股,股票,200,400,HKD
```

### Q6: 如何将项目上传到 GitHub？
请参考项目根目录的 [GITHUB_SETUP.md](./GITHUB_SETUP.md) 文件，里面有详细的步骤说明。

### Q7: 汇率数据从哪里来？
汇率数据通过 Alpha Vantage API 自动获取。在"设置"页面可以手动刷新汇率，或在 `src/services/stockApi.js` 中配置其他汇率 API。

---

## 📦 项目结构

```
antig-fina2/
├── index.html              # 主 HTML 文件
├── src/
│   ├── main.js            # 应用入口
│   ├── components/        # UI 组件
│   │   ├── navbar.js     # 导航栏
│   │   ├── authPage.js   # 登录/注册
│   │   ├── assetForm.js  # 资产表单
│   │   └── ...
│   ├── services/         # 业务逻辑
│   │   ├── firebase.js  # Firebase 初始化
│   │   ├── stockApi.js  # 股票 API
│   │   └── csvParser.js # CSV 解析
│   ├── db/               # 数据层
│   │   └── database.js  # Firestore 封装
│   └── styles/          # 样式文件
├── public/              # 静态资源
├── start.bat           # Windows 启动脚本
├── start.ps1           # PowerShell 启动脚本
├── GIT_GUIDE.md        # Git 使用指南
├── GITHUB_SETUP.md     # GitHub 设置指南
└── README.md           # 项目说明文档
```

---

## 🤝 贡献指南

欢迎贡献代码、报告问题或提出建议！

### 如何贡献

1. Fork 本仓库
2. 创建新分支 (`git checkout -b feature/amazing-feature`)
3. 提交更改 (`git commit -m 'feat: 添加某个很棒的功能'`)
4. 推送到分支 (`git push origin feature/amazing-feature`)
5. 提交 Pull Request

### 提交信息规范

请遵循语义化提交信息：
- `feat:` 新功能
- `fix:` 修复 bug
- `docs:` 文档更新
- `style:` 代码格式调整
- `refactor:` 重构代码
- `test:` 测试相关
- `chore:` 构建/工具配置

---

## 📝 开发相关

### 构建生产版本

```bash
npm run build
```

生产版本会输出到 `dist/` 目录，可部署到任何静态文件服务器。

### 预览生产版本

```bash
npm run preview
```

### 部署到 Firebase Hosting

**前提条件**: 已安装并登录 Firebase CLI

```bash
# 1. 构建生产版本
npm run build

# 2. 部署到 Firebase Hosting
firebase deploy --only hosting
```

部署成功后会返回访问 URL。

**首次部署**需要初始化 Firebase 项目：
```bash
# 选择现有项目或创建新项目
firebase init hosting

# 按提示配置：
# - Public directory: dist
# - Configure as SPA: Yes
# - Set up automatic builds: No (可选)

# 然后部署
firebase deploy --only hosting
```

---

## 📄 许可证

本项目采用 MIT 许可证。详见 [LICENSE](./LICENSE) 文件。

---

## 🔗 相关链接

- **项目仓库**：[GitHub](https://github.com/YOUR_USERNAME/antig-fina2)
- **问题反馈**：[Issues](https://github.com/YOUR_USERNAME/antig-fina2/issues)
- **Git 使用指南**：[GIT_GUIDE.md](./GIT_GUIDE.md)
- **GitHub 设置指南**：[GITHUB_SETUP.md](./GITHUB_SETUP.md)

---

## ⚠️ 免责声明

**注意**：本项目仅供个人学习和参考使用，不构成任何投资建议。投资有风险，理财需谨慎。使用本工具进行财务管理时，请自行承担相关风险。


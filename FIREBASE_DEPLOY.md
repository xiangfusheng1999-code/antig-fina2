# Firebase 部署说明

本项目使用 Firebase 提供以下服务：
- **Hosting** - 静态网站托管
- **Functions** - 云函数（代理新浪股票 API）
- **Firestore** - 数据同步（可选）

---

## 1. 前置条件

- Node.js 16+
- Firebase CLI：`npm i -g firebase-tools`
- 登录：`firebase login`

---

## 2. 项目配置

项目已配置好以下文件，无需重新 `firebase init`：

| 文件 | 用途 |
|------|------|
| `.firebaserc` | 项目 ID 绑定 |
| `firebase.json` | 部署配置 |
| `firestore.rules` | 数据库规则 |
| `functions/` | 云函数代码 |

---

## 3. 环境变量

在项目根目录创建 `.env`（不要提交到 Git）：

```bash
VITE_FIREBASE_API_KEY=你的_apiKey
VITE_FIREBASE_AUTH_DOMAIN=你的_authDomain
VITE_FIREBASE_PROJECT_ID=你的_projectId
VITE_FIREBASE_STORAGE_BUCKET=你的_storageBucket
VITE_FIREBASE_MESSAGING_SENDER_ID=你的_messagingSenderId
VITE_FIREBASE_APP_ID=你的_appId
```

---

## 4. 部署步骤

### 4.1 安装依赖

```bash
# 前端依赖
npm install

# 云函数依赖（重要！）
cd functions && npm install && cd ..
```

### 4.2 构建前端

```bash
npm run build
```

### 4.3 部署

**完整部署（推荐）**：
```bash
# PowerShell 需要引号
firebase deploy --only "hosting,functions,firestore:rules"
```

**分项部署**：
```bash
# 只部署静态站点
firebase deploy --only hosting

# 只部署云函数
firebase deploy --only functions

# 只部署 Firestore 规则
firebase deploy --only firestore:rules
```

---

## 5. 云函数说明

`functions/index.js` 提供以下 API：

| 端点 | 功能 |
|------|------|
| `/api/sina/quote?symbol=XXX` | 获取股票实时价格 |
| `/api/sina/suggest?query=XXX` | 股票名称联想搜索 |
| `/api/tencent/quote?symbol=XXX` | 获取腾讯财经股票实时价格 |
| `/api/tencent/suggest?query=XXX` | 腾讯 Smartbox 股票搜索 |
| `/api/ibkr/flex` | IBKR Flex Web Service 报表代理 |
| `/api/mcp` | 远程无状态 MCP Server（需配置 `MCP_API_KEY`，详见 [MCP_GUIDE.md](MCP_GUIDE.md)） |

这些函数代理上游行情/券商接口并暴露远程 MCP 服务，解决前端直连的 CORS、403 问题以及外部 AI 客户端安全接入需求。

---

## 6. 常见问题

### Q1: PowerShell 报错 `Cannot understand what targets`
使用引号包裹：
```bash
firebase deploy --only "hosting,functions"
```

### Q2: 部署后 API 500 错误
检查云函数日志：
```bash
firebase functions:log
```

### Q3: 本地开发时 API 不工作
本地开发使用 Vite 插件代理，无需启动模拟器。运行 `npm run dev` 即可。

---

## 7. 安全提醒

- 当前 Firestore 规则为**公共读写**，适合无敏感数据场景
- 线上项目建议启用用户认证
- `.env` 不要提交到仓库

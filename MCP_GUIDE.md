# 远程 MCP Server 使用与部署指南

本项目已在 Firebase Cloud Functions v2 中集成了符合 **Stateless Streamable HTTP** 规范的远程 MCP（Model Context Protocol）服务端点：

- **线上端点**：`https://antig-fina2git-22242749-2e386.web.app/api/mcp`
- **认证方式**：`Authorization: Bearer <MCP_API_KEY>`（或 `X-API-Key: <MCP_API_KEY>`）
- **实现文件**：[functions/mcpServer.js](functions/mcpServer.js)、[functions/index.js](functions/index.js)

> [!IMPORTANT]
> 服务端采用 **Fail-Closed** 安全策略：如果未配置 `MCP_API_KEY`，`/api/mcp` 将直接返回 `503` 并拒绝任何请求。请务必先配置密钥后再部署。

---

## 1. 生成密钥与配置环境变量

### 1.1 生成随机密钥

在 PowerShell 或 Node 中执行以下命令生成 32 字节（64 位十六进制）随机密钥：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 1.2 创建 `functions/.env`

复制 [functions/.env.example](functions/.env.example) 为 `functions/.env`（根目录 `.gitignore` 已忽略 `.env`，不会提交到 Git）：

```env
MCP_API_KEY=你的高强度随机密钥
MCP_ALLOW_WRITE=true
```

- 如果你只希望 AI 查询数据、不允许修改资产或写入快照，可将 `MCP_ALLOW_WRITE=false` 切换为纯只读模式。

---

## 2. 安装依赖与部署到 Firebase

```powershell
cd functions
npm install
cd ..
firebase deploy --only functions
```

---

## 3. 冒烟测试（curl / PowerShell）

部署完成后，可执行一次 MCP `initialize` 握手请求验证连通性与鉴权（注意 Streamable HTTP 协议要求携带 `Accept: application/json, text/event-stream` 请求头）：

```powershell
$headers = @{
  "Authorization" = "Bearer 你的MCP_API_KEY"
  "Content-Type"  = "application/json"
  "Accept"        = "application/json, text/event-stream"
}
$body = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke-test","version":"1.0.0"}}}'
Invoke-RestMethod -Method Post -Uri "https://antig-fina2git-22242749-2e386.web.app/api/mcp" -Headers $headers -Body $body | ConvertTo-Json -Depth 10
```

若使用 `curl`（Linux / macOS / Git Bash）：

```bash
curl -X POST "https://antig-fina2git-22242749-2e386.web.app/api/mcp" \
  -H "Authorization: Bearer 你的MCP_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0.0"}}}'
```

---

## 4. 在 AI 客户端中接入

### 4.1 支持远程 Streamable HTTP 的客户端（Cursor / Antigravity / 兼容客户端）

```json
{
  "mcpServers": {
    "antig-fina2-portfolio": {
      "url": "https://antig-fina2git-22242749-2e386.web.app/api/mcp",
      "headers": {
        "Authorization": "Bearer 你的MCP_API_KEY"
      }
    }
  }
}
```

### 4.2 仅支持本地 Stdio 或需通过 `mcp-remote` 桥接的客户端（如部分桌面版 Claude Desktop）

```json
{
  "mcpServers": {
    "antig-fina2-portfolio": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://antig-fina2git-22242749-2e386.web.app/api/mcp",
        "--header",
        "Authorization:Bearer 你的MCP_API_KEY"
      ]
    }
  }
}
```

---

## 5. 已暴露的工具（Tools）与资源（Resources）

### Tools（9 个）

| 工具名称 | 类型 | 说明 |
| :--- | :--- | :--- |
| `get_portfolio_summary` | 只读 | 汇总总资产（CNY）、汇率、各市场/账户/币种分布及前十大持仓；支持 `refreshPrices` 内存重估 |
| `list_assets` | 只读 | 按市场、账户、币种、名称/代码关键字筛选持仓明细并计算占比 |
| `get_stock_quote` | 只读 | 复用腾讯/新浪财经行情接口查询 A 股、港股、美股实时股价 |
| `upsert_asset` | 写入 | 新增持仓或按 `id` 更新已有持仓（受 `MCP_ALLOW_WRITE` 控制） |
| `delete_asset` | 写入 | 按 `id` 删除持仓记录（受 `MCP_ALLOW_WRITE` 控制） |
| `get_asset_snapshots` | 只读 | 查询每日资产快照及区间总收益、净转入、TWR 收益率与年化收益率 |
| `get_broker_audit` | 只读 | 读取 IBKR / 东吴证券官方报表摘要及净值曲线（默认精简大数组） |
| `query_ledger` | 只读 | 按券商、账户、标的、类型、起止日期筛选券商交易与资金流水 |
| `record_today_snapshot` | 写入 | 按北京时间今日汇总当前持仓写入 `asset_snapshots`（受 `MCP_ALLOW_WRITE` 控制） |

### Resources（3 个）

| Resource URI | MIME Type | 说明 |
| :--- | :--- | :--- |
| `portfolio://summary` | `application/json` | 当前投资组合总览（不触发行情刷新） |
| `portfolio://assets` | `application/json` | 当前全部持仓资产明细及人民币估值 |
| `portfolio://snapshots/recent` | `application/json` | 最近 30 天资产快照及区间 TWR / 年化统计 |

---

## 6. 安全加固建议

- **定期轮换密钥**：若怀疑 `MCP_API_KEY` 泄露，立即更新 `functions/.env` 并重新执行 `firebase deploy --only functions`。
- **只读模式**：日常仅需 AI 做投研分析时，推荐将 `MCP_ALLOW_WRITE` 设为 `false`。
- **Firestore Rules**：当前仓库中的 `firestore.rules` 仍为公共读写规则（`allow read, write: if true`），因为前端暂未接入 Firebase Auth 登录体系。后续若增加前端用户登录认证，建议同步收紧 `firestore.rules`（Firebase Admin SDK 运行在云函数中，不受 `firestore.rules` 限制，MCP Server 可继续正常工作）。

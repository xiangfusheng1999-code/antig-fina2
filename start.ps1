# 财务汇总 Dashboard - PowerShell 启动脚本

# 设置控制台编码为 UTF-8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host ""
Write-Host "====================================" -ForegroundColor Cyan
Write-Host " 财务汇总 Dashboard - 启动中..." -ForegroundColor Cyan
Write-Host "====================================" -ForegroundColor Cyan
Write-Host ""

# 检查 node_modules 是否存在
if (-not (Test-Path "node_modules")) {
    Write-Host "[!] 首次运行，正在安装依赖..." -ForegroundColor Yellow
    npm install
}

Write-Host "[+] 启动开发服务器..." -ForegroundColor Green
Write-Host ""

# 延迟3秒后打开浏览器
Start-Job -ScriptBlock {
    Start-Sleep -Seconds 3
    Start-Process "http://localhost:5173"
} | Out-Null

# 启动开发服务器
npm run dev

# 脚本结束后暂停
Write-Host ""
Read-Host "按 Enter 键退出"

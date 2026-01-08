@echo off
chcp 65001 >nul
echo.
echo ====================================
echo  财务汇总 Dashboard - 启动中...
echo ====================================
echo.

REM 检查 node_modules 是否存在
if not exist "node_modules" (
    echo [!] 首次运行，正在安装依赖...
    call npm install
)

echo [+] 启动开发服务器...
echo.

REM 等待3秒后打开浏览器
start /B cmd /c "timeout /t 3 /nobreak >nul && start http://localhost:5173"

REM 启动开发服务器
npm run dev

pause

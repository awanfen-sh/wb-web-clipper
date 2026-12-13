@echo off
chcp 65001 >nul
echo ============================================
echo  网页剪藏助手 - 电脑端知乎抓取工具 安装脚本
echo ============================================
echo.
echo 本脚本只安装 Python 包 playwright，
echo 复用系统已安装的 Chrome/Edge，不下载浏览器。
echo.
python --version >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Python，请先安装 Python 3.10+ 并勾选 Add to PATH
    echo 下载地址：https://www.python.org/downloads/
    pause
    exit /b 1
)
echo [1/1] 安装 playwright（约 43MB，优先用阿里云镜像，实测约 10 秒）...
python -m pip install playwright -i https://mirrors.aliyun.com/pypi/simple/ --timeout 60
if errorlevel 1 (
    echo [提示] 阿里云镜像失败，尝试 pypi 官方源 ...
    python -m pip install playwright --index-url https://pypi.org/simple --timeout 60
)
if errorlevel 1 (
    echo [错误] playwright 安装失败，请检查网络后手动重试：
    echo   python -m pip install playwright -i https://mirrors.aliyun.com/pypi/simple/
    pause
    exit /b 1
)
echo.
echo [完成] 安装成功。用法示例：
echo   python tools\zhihu_clip.py "https://www.zhihu.com/question/.../answer/..."
echo.
pause

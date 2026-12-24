@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==================================================
echo   FB REPOST STUDIO - CAI DAT & KHOI PHUC MAY MOI
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] May nay chua cai Node.js!
  echo Vui long tai va cai Node.js 24 LTS tai: https://nodejs.org/
  echo Sau khi cai xong, hay chay lai file nay.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -e "const [a,b]=process.versions.node.split('.').map(Number); console.log((a>22||(a===22&&b>=13))?'OK':'OLD')"') do set NODE_CHECK=%%v
if not "%NODE_CHECK%"=="OK" (
  echo [LOI] Phien ban Node.js qua cu. Can Node.js ^>= 22.13.0 ^(khuyen nghi Node 24 LTS^).
  echo Tai tai: https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Dang cai dat thu vien node_modules...
  call npm install
  if errorlevel 1 (
    echo [LOI] npm install that bai.
    pause
    exit /b 1
  )
)

set CHROME_FOUND=0
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set CHROME_FOUND=1
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set CHROME_FOUND=1
if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set CHROME_FOUND=1

if "%CHROME_FOUND%"=="0" (
  echo [CANH BAO] Khong tim thay Google Chrome he thong.
  echo Dang tai Chromium du phong cua Playwright...
  call npx playwright install chromium
)

echo.
echo [2/3] Dang chuan hoa duong dan va khoi phuc phien dang nhap Facebook...
node src/migrate.js restore
if errorlevel 1 (
  echo [LOI] Khoi phuc that bai. Vui long kiem tra lai thong bao o tren.
  pause
  exit /b 1
)

if exist "migration\cookies_backup.json" (
  echo.
  choice /C YN /M "Ban co muon xoa file migration\cookies_backup.json de bao mat khong"
  if not errorlevel 2 (
    del /f /q "migration\cookies_backup.json"
    echo Da xoa file backup cookie.
  )
)

echo.
echo [3/3] HOAN TAT!
echo Hay bam dup vao file Mo_Tool.vbs de khoi dong tool (http://localhost:3456).
echo.
pause

#!/bin/bash
cd "$(dirname "$0")" || exit 1

xattr -dr com.apple.quarantine . 2>/dev/null || true
chmod +x ./*.command 2>/dev/null || true

echo "=================================================="
echo "  FB REPOST STUDIO - CAI DAT & KHOI PHUC TREN MAC"
echo "=================================================="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "[LOI] May Mac nay chua cai Node.js!"
  echo "Vui long tai Node.js 24 LTS tai: https://nodejs.org/"
  echo "Hoac cai qua Homebrew: brew install node"
  read -r -p "Nhan Enter de dong..."
  exit 1
fi

NODE_OK=$(node -e "const [a,b]=process.versions.node.split('.').map(Number); console.log((a>22||(a===22&&b>=13))?'OK':'OLD')")
if [ "$NODE_OK" != "OK" ]; then
  echo "[LOI] Phien ban Node.js qua cu ($(node -v)). Can Node.js >= 22.13.0 (khuyen nghi Node 24 LTS)."
  echo "Tai tai: https://nodejs.org/"
  read -r -p "Nhan Enter de dong..."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[1/4] Dang cai dat thu vien node_modules..."
  npm install || { echo "[LOI] npm install that bai."; read -r -p "Nhan Enter de dong..."; exit 1; }
fi

CHROME_BIN=""
if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
elif [ -x "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  CHROME_BIN="$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
fi

if [ -z "$CHROME_BIN" ]; then
  echo "[CANH BAO] Khong tim thay Google Chrome trong /Applications."
  echo "Dang tai Chromium du phong cua Playwright..."
  npx playwright install chromium
fi

if command -v swiftc >/dev/null 2>&1 && [ -f "src/ocr_batch_mac.swift" ]; then
  echo "[2/4] Dang bien dich bo quet logo Apple Vision OCR..."
  swiftc -O src/ocr_batch_mac.swift -o src/ocr_batch_mac 2>/dev/null || true
fi

echo ""
echo "[3/4] Dang chuan hoa duong dan va khoi phuc phien dang nhap Facebook..."
node src/migrate.js restore || {
  echo "[LOI] Khoi phuc that bai. Vui long kiem tra lai thong bao o tren."
  read -r -p "Nhan Enter de dong..."
  exit 1
}

if [ -f "migration/cookies_backup.json" ]; then
  echo ""
  read -r -p "Ban co muon xoa file migration/cookies_backup.json de bao mat khong? [y/N]: " DEL_ANS
  if [ "$DEL_ANS" = "y" ] || [ "$DEL_ANS" = "Y" ]; then
    rm -f "migration/cookies_backup.json"
    echo "Da xoa file backup cookie."
  fi
fi

echo ""
echo "[4/4] HOAN TAT!"
echo "Hay bam dup vao file Mo_Tool_Mac.command de khoi dong tool (http://localhost:3456)."
read -r -p "Nhan Enter de dong..."

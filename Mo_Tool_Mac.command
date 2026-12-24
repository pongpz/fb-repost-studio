#!/bin/bash
cd "$(dirname "$0")" || exit 1

URL="http://localhost:3456"
STATUS_URL="http://127.0.0.1:3456/api/status"

if curl -sf "$STATUS_URL" >/dev/null 2>&1; then
  open "$URL"
  exit 0
fi

mkdir -p data
nohup node src/server.js > data/server.log 2>&1 &
SERVER_PID=$!
echo "$SERVER_PID" > data/server.pid

for _ in $(seq 1 20); do
  sleep 0.4
  if curl -sf "$STATUS_URL" >/dev/null 2>&1; then
    break
  fi
done

open "$URL"

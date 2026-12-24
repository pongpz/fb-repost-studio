#!/bin/bash
cd "$(dirname "$0")" || exit 1

curl -s -X POST "http://127.0.0.1:3456/api/server/shutdown" >/dev/null 2>&1 || true
sleep 0.5

if [ -f "data/server.pid" ]; then
  PID=$(cat data/server.pid 2>/dev/null)
  if [ -n "$PID" ]; then
    kill "$PID" 2>/dev/null || true
  fi
  rm -f data/server.pid
fi

pkill -f "node src/server.js" 2>/dev/null || true
echo "Da tat FB Repost Studio."

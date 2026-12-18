#!/usr/bin/env sh
set -eu

BASE_URL=${1:-http://localhost:8081}
i=0
echo "Sending requests to $BASE_URL"
for path in /api/status /api/items / /missing /api/status; do
  i=$((i + 1))
  curl -sS "$BASE_URL$path" >/dev/null || true
  sleep 0.25
done

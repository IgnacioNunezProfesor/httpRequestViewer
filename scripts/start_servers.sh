#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
python3 "$SCRIPT_DIR/noc_server.py" &
NOC_PID=$!
python3 "$SCRIPT_DIR/http_server.py" &
HTTP_PID=$!

cleanup() {
  kill "$NOC_PID" "$HTTP_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "NOC: ws://localhost:8765/traffic"
echo "HTTP: http://localhost:8081"
wait

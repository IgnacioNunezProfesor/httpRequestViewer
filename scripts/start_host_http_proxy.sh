#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
echo "Starting host HTTP proxy on 0.0.0.0:8081 (Docker upstream 127.0.0.1:8082)..."
python3 "$SCRIPT_DIR/host_http_proxy.py"

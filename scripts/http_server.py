import json
import os
import ipaddress
import sys
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


PORT = int(os.getenv("HTTP_SERVER_PORT", "8081"))
HOST = os.getenv("HTTP_HOST", "0.0.0.0")
NOC_BRIDGE_URL = os.getenv("NOC_BRIDGE_URL", "http://127.0.0.1:8766/events")
LOG_FILE = os.getenv("HTTP_LOG_FILE")
TRUST_FORWARDED_IP = os.getenv("TRUST_FORWARDED_IP", "true").lower() in ("1", "true", "yes")
IGNORED_PEER_IPS = {
    value.strip()
    for value in os.getenv("IGNORED_PEER_IPS", "").split(",")
    if value.strip()
}


def normalize_ip(value):
    value = value.strip().strip('"')
    if value.startswith("[") and "]" in value:
        value = value[1:value.index("]")]
    elif value.count(":") == 1 and value.rsplit(":", 1)[1].isdigit():
        value = value.rsplit(":", 1)[0]
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        return None


def resolve_client_ip(handler):
    if TRUST_FORWARDED_IP:
        forwarded = handler.headers.get("X-Forwarded-For")
        if forwarded:
            for candidate in forwarded.split(","):
                ip = normalize_ip(candidate)
                if ip:
                    return ip

        real_ip = handler.headers.get("X-Real-IP")
        if real_ip:
            ip = normalize_ip(real_ip)
            if ip:
                return ip

    peer_ip = normalize_ip(handler.client_address[0]) or handler.client_address[0]
    if peer_ip in IGNORED_PEER_IPS:
        return None
    return peer_ip


def write_log(message):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} [HTTP] {message}"
    print(line, file=sys.stdout, flush=True)
    if LOG_FILE:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as log:
            log.write(line + "\n")


class Handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def emit(self):
        client_ip = resolve_client_ip(self)
        event = {
            "type": "request",
            "ip": client_ip,
            "protocol": "HTTP",
            "method": self.command,
            "path": self.path,
            "status": 200,
            "timestamp": int(time.time() * 1000),
            "userAgent": self.headers.get("User-Agent", "Unknown"),
        }
        try:
            request = urllib.request.Request(
                NOC_BRIDGE_URL,
                data=json.dumps(event).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            urllib.request.urlopen(request, timeout=2).read()
        except OSError as error:
            write_log(f"Could not reach NOC bridge: {error}")
        write_log(
            f"peer={self.client_address[0]} client_ip={client_ip} "
            f"{self.command} {self.path}"
        )

    def do_GET(self):
        self.emit()
        if self.path == "/api/status":
            self.send_json(200, {"status": "ok", "server": "http-data-server"})
        elif self.path == "/api/items":
            self.send_json(200, {"items": ["alpha", "beta", "gamma"]})
        else:
            self.send_json(200, {"message": "HTTP request server", "path": self.path})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self.emit()
        try:
            payload = json.loads(body) if body else {}
        except json.JSONDecodeError:
            payload = {"raw": body.decode("utf-8", "replace")}
        self.send_json(201, {"received": payload})

    def log_message(self, fmt, *args):
        write_log(fmt % args)


if __name__ == "__main__":
    write_log(f"HTTP data server listening on http://{HOST}:{PORT}")
    if LOG_FILE:
        write_log(f"Writing logs to {LOG_FILE}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()

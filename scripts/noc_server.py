import base64
import hashlib
import json
import os
import socketserver
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


WS_HOST = "0.0.0.0"
WS_PORT = int(os.getenv("NOC_WS_PORT", "8765"))
EVENT_PORT = int(os.getenv("NOC_EVENT_PORT", "8766"))
LOG_FILE = os.getenv("NOC_LOG_FILE")
clients = set()
clients_lock = threading.Lock()


def write_log(message):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} [NOC] {message}"
    print(line, file=sys.stdout, flush=True)
    if LOG_FILE:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as log:
            log.write(line + "\n")


def send_ws_text(sock, payload):
    data = payload.encode("utf-8")
    frame = bytearray([0x81])
    length = len(data)
    if length < 126:
        frame.append(length)
    elif length < 65536:
        frame.append(126)
        frame += struct.pack(">H", length)
    else:
        frame.append(127)
        frame += struct.pack(">Q", length)
    frame += data
    sock.sendall(frame)


def broadcast(payload):
    encoded = payload if isinstance(payload, str) else json.dumps(payload)
    with clients_lock:
        dead = []
        for sock in list(clients):
            try:
                send_ws_text(sock, encoded)
            except OSError:
                dead.append(sock)
        for sock in dead:
            clients.discard(sock)


def recv_exact(sock, length):
    chunks = bytearray()
    while len(chunks) < length:
        chunk = sock.recv(length - len(chunks))
        if not chunk:
            return None
        chunks += chunk
    return bytes(chunks)


class WebSocketHandler(socketserver.StreamRequestHandler):
    def handle(self):
        request_line = self.rfile.readline().decode("iso-8859-1").strip()
        if not request_line:
            return
        write_log(f"WebSocket handshake request: {request_line} from {self.client_address[0]}")
        headers = {}
        for line in self.rfile:
            if line in (b"\r\n", b"\n"):
                break
            name, value = line.decode("iso-8859-1").split(":", 1)
            headers[name.lower()] = value.strip()

        if "upgrade" not in headers.get("connection", "").lower():
            write_log("WebSocket handshake rejected: missing Upgrade connection")
            return
        if "sec-websocket-key" not in headers:
            write_log("WebSocket handshake rejected: missing Sec-WebSocket-Key")
            return
        request_path = request_line.split(" ")[1] if len(request_line.split(" ")) > 1 else ""
        if request_path != "/traffic":
            write_log(f"WebSocket handshake rejected: unsupported path {request_path}")
            self.wfile.write(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
            return
        accept = base64.b64encode(hashlib.sha1(
            (headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
        ).digest()).decode()
        self.wfile.write(
            ("HTTP/1.1 101 Switching Protocols\r\n"
             "Upgrade: websocket\r\n"
             "Connection: Upgrade\r\n"
             f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode()
        )
        self.wfile.flush()
        write_log(f"WebSocket connected: {self.client_address[0]} {request_path}")
        sock = self.request
        with clients_lock:
            clients.add(sock)
        try:
            while True:
                first = recv_exact(sock, 2)
                if not first:
                    break
                opcode = first[0] & 0x0F
                masked = first[1] & 0x80
                length = first[1] & 0x7F
                if length == 126:
                    length = struct.unpack(">H", recv_exact(sock, 2))[0]
                elif length == 127:
                    length = struct.unpack(">Q", recv_exact(sock, 8))[0]
                mask = recv_exact(sock, 4) if masked else None
                payload = recv_exact(sock, length)
                if payload is None:
                    break
                if mask:
                    payload = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
                if opcode == 0x8:
                    break
                if opcode == 0x9:
                    send_ws_text(sock, payload.decode("utf-8", "replace"))
        except (OSError, ConnectionError):
            pass
        finally:
            with clients_lock:
                clients.discard(sock)
            write_log(f"WebSocket disconnected: {self.client_address[0]} {request_path}")


class EventHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/events":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            payload = json.loads(body)
            write_log(
                "Event received"
                + (f": ip={payload.get('ip', '?')} "
                   f"{payload.get('method', '?')} {payload.get('path', '?')}"
                   if isinstance(payload, dict) else "")
            )
            broadcast(payload)
            self.send_response(202)
        except (json.JSONDecodeError, ValueError):
            self.send_error(400)
            return
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(b'{"accepted":true}')

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def log_message(self, fmt, *args):
        write_log(fmt % args)


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    ws_server = ReusableTCPServer((WS_HOST, WS_PORT), WebSocketHandler)
    event_server = ThreadingHTTPServer(("0.0.0.0", EVENT_PORT), EventHandler)
    threading.Thread(target=ws_server.serve_forever, daemon=True).start()
    write_log(f"NOC WebSocket listening on ws://0.0.0.0:{WS_PORT}/traffic")
    write_log(f"NOC event bridge listening on http://0.0.0.0:{EVENT_PORT}/events")
    if LOG_FILE:
        write_log(f"Writing logs to {LOG_FILE}")
    event_server.serve_forever()


if __name__ == "__main__":
    main()

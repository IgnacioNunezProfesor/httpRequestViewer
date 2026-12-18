import http.client
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


LISTEN_HOST = os.getenv("HOST_PROXY_LISTEN_HOST", "0.0.0.0")
LISTEN_PORT = int(os.getenv("HOST_PROXY_LISTEN_PORT", "8081"))
UPSTREAM_HOST = os.getenv("HOST_PROXY_UPSTREAM_HOST", "127.0.0.1")
UPSTREAM_PORT = int(os.getenv("HOST_PROXY_UPSTREAM_PORT", "8082"))


class ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def forward(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else None
        headers = {key: value for key, value in self.headers.items()}

        client_ip = self.client_address[0]
        forwarded = headers.get("X-Forwarded-For")
        if forwarded:
            headers["X-Forwarded-For"] = f"{forwarded}, {client_ip}"
        else:
            headers["X-Forwarded-For"] = client_ip
        headers["X-Real-IP"] = client_ip

        hop_by_hop = {
            "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
            "te", "trailer", "transfer-encoding", "upgrade", "host",
        }
        headers = {key: value for key, value in headers.items() if key.lower() not in hop_by_hop}

        try:
            connection = http.client.HTTPConnection(UPSTREAM_HOST, UPSTREAM_PORT, timeout=10)
            connection.request(self.command, self.path, body=body, headers=headers)
            response = connection.getresponse()
            response_body = response.read()

            self.send_response(response.status, response.reason)
            for key, value in response.getheaders():
                if key.lower() not in {"content-length", "transfer-encoding", "connection"}:
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(response_body)))
            self.end_headers()
            self.wfile.write(response_body)
            connection.close()
        except OSError as error:
            self.send_error(502, f"HTTP upstream unavailable: {error}")

    do_GET = forward
    do_POST = forward
    do_PUT = forward
    do_PATCH = forward
    do_DELETE = forward
    do_HEAD = forward
    do_OPTIONS = forward

    def log_message(self, fmt, *args):
        print(f"[HOST-PROXY] {self.client_address[0]} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(
        f"[HOST-PROXY] listening on http://{LISTEN_HOST}:{LISTEN_PORT} "
        f"-> http://{UPSTREAM_HOST}:{UPSTREAM_PORT}"
    )
    ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), ProxyHandler).serve_forever()

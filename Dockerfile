FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# 1. Instalar Apache2, OpenSSL (para HTTPS) y Python3 con soporte WebSocket
RUN apt-get update && apt-get install -y --no-install-recommends \
    apache2 \
    openssl \
    python3 \
    python3-websockets \
    curl \
    && rm -rf /var/lib/apt/lists/*

# 2. Habilitar módulos necesarios en Apache (SSL, Proxy WebSocket, Headers, Rewrite)
RUN a2enmod ssl headers rewrite proxy proxy_http proxy_wstunnel

# 3. Generar certificado SSL autofirmado para pruebas HTTPS reales
RUN mkdir -p /etc/apache2/ssl && \
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout /etc/apache2/ssl/apache-noc.key \
    -out /etc/apache2/ssl/apache-noc.crt \
    -subj "/C=ES/ST=Andalucia/L=Malaga/O=http requests viewer/CN=httprequestviewer"

# 4. Configurar formato de log personalizado y VirtualHosts HTTP (80) + HTTPS (443)
RUN cat <<'EOF' > /etc/apache2/conf-available/noc-logging.conf
ServerName httprequestviewer

# Formato extendido: IP, fecha, petición, estado, bytes, User-Agent, esquema (http/https) y latencia (us)
LogFormat "%h %l %u %t \"%r\" %>s %b \"%{Referer}i\" \"%{User-Agent}i\" %{REQUEST_SCHEME}e %D" noc_combined

# Evitar que el propio panel /noc o el túnel /ws contaminen la visualización
SetEnvIf Request_URI "^/(noc|ws)" dontlog
EOF

RUN a2enconf noc-logging

RUN cat <<'EOF' > /etc/apache2/sites-available/000-default.conf
<VirtualHost *:80>
    ServerName httprequestviewer
    ServerAlias httprequestviewer
    ServerAdmin webmaster@httprequestviewer
    DocumentRoot /var/www/html

    # Log en archivo físico real para que el agente puente pueda leerlo
    CustomLog /var/log/apache2/noc_access.log noc_combined env=!dontlog
    ErrorLog /var/log/apache2/noc_error.log

    # Proxy inverso opcional para WebSocket en ws://host:8080/ws
    ProxyPreserveHost On
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule ^/ws/?$ ws://127.0.0.1:8765/ [P,L]

    Header always set Access-Control-Allow-Origin "*"
</VirtualHost>
EOF

RUN cat <<'EOF' > /etc/apache2/sites-available/default-ssl.conf
<VirtualHost *:443>
    ServerName httprequestviewer
    ServerAlias httprequestviewer
    ServerAdmin webmaster@httprequestviewer
    DocumentRoot /var/www/html

    SSLEngine on
    SSLCertificateFile /etc/apache2/ssl/apache-noc.crt
    SSLCertificateKeyFile /etc/apache2/ssl/apache-noc.key

    CustomLog /var/log/apache2/noc_access.log noc_combined env=!dontlog
    ErrorLog /var/log/apache2/noc_error.log

    # Proxy inverso para WebSocket seguro en wss://host:8443/ws
    ProxyPreserveHost On
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule ^/ws/?$ ws://127.0.0.1:8765/ [P,L]

    Header always set Access-Control-Allow-Origin "*"
</VirtualHost>
EOF

RUN a2ensite default-ssl

# 5. Crear rutas de prueba en Apache y directorio para el visualizador
RUN mkdir -p /var/www/html/api /var/www/html/noc /opt/noc-bridge && \
    echo '{"status":"ok","server":"httprequestviewer","service":"http requests viewer"}' > /var/www/html/api/status.json && \
    echo '<h1>Servidor Apache Real Activo</h1><p>Genera peticiones HTTP/HTTPS contra esta instancia.</p>' > /var/www/html/index.html && \
    echo '<p>Monta aquí tu archivo http-noc-visualizer.html mediante volumen Docker.</p>' > /var/www/html/noc/index.html

# 6. Agente puente en Python: lee noc_access.log en tiempo real y emite eventos JSON por WebSocket
RUN cat <<'EOF' > /opt/noc-bridge/bridge.py
import asyncio
import json
import os
import re
import time
import websockets

LOG_FILE = "/var/log/apache2/noc_access.log"
WS_HOST = "0.0.0.0"
WS_PORT = 8765

# Regex compatible con el formato noc_combined de Apache
LOG_PATTERN = re.compile(
    r'^(?P<ip>\S+)\s+\S+\s+\S+\s+\[(?P<time>[^\]]+)\]\s+'
    r'"(?P<method>[A-Z]+)\s+(?P<path>\S+)\s+[^"]+"\s+'
    r'(?P<status>\d{3})\s+(?P<bytes>\S+)\s+'
    r'"[^"]*"\s+"(?P<ua>[^"]*)"\s+'
    r'(?P<scheme>https?)\s+(?P<duration>\d+)'
)

CLIENTS = set()

def detect_client_type(ua: str) -> str:
    ua_l = ua.lower()
    if any(k in ua_l for k in ("bot", "crawler", "spider", "googlebot", "bingbot")):
        return "bot"
    if any(k in ua_l for k in ("mobile", "android", "iphone", "ipad")):
        return "mobile"
    if any(k in ua_l for k in ("curl", "python", "wget", "postman", "axios", "go-http", "node")):
        return "api"
    return "browser"

def parse_line(line: str):
    match = LOG_PATTERN.match(line.strip())
    if not match:
        return None
    data = match.groupdict()
    ua = data["ua"] or "Unknown"
    return {
        "type": "request",
        "ip": data["ip"],
        "method": data["method"],
        "path": data["path"],
        "status": int(data["status"]),
        "protocol": data["scheme"].upper(),
        "bytes": 0 if data["bytes"] == "-" else int(data["bytes"]),
        "userAgent": ua,
        "clientType": detect_client_type(ua),
        "latencyMs": round(int(data["duration"]) / 1000, 2),
        "timestamp": int(time.time() * 1000),
        "raw": line.strip()
    }

async def ws_handler(websocket, *args):
    CLIENTS.add(websocket)
    try:
        await websocket.send(json.dumps({
            "type": "welcome",
            "server": "httprequestviewer",
            "message": "Conectado al flujo real de Apache http requests viewer"
        }))
        async for _ in websocket:
            pass
    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        CLIENTS.discard(websocket)

async def broadcast(payload: str):
    if not CLIENTS:
        return
    await asyncio.gather(
        *(client.send(payload) for client in list(CLIENTS)),
        return_exceptions=True
    )

async def tail_apache_log():
    while not os.path.exists(LOG_FILE):
        await asyncio.sleep(0.5)

    f = open(LOG_FILE, "r", encoding="utf-8", errors="replace")
    f.seek(0, os.SEEK_END)
    current_inode = os.fstat(f.fileno()).st_ino

    while True:
        line = f.readline()
        if line:
            event = parse_line(line)
            if event:
                await broadcast(json.dumps(event))
        else:
            try:
                if os.stat(LOG_FILE).st_ino != current_inode:
                    f.close()
                    f = open(LOG_FILE, "r", encoding="utf-8", errors="replace")
                    current_inode = os.fstat(f.fileno()).st_ino
            except FileNotFoundError:
                pass
            await asyncio.sleep(0.05)

async def main():
    print(f"[HTTP-REQUESTS-VIEWER-BRIDGE] Escuchando WebSocket en ws://{WS_HOST}:{WS_PORT} -> {LOG_FILE}", flush=True)
    async with websockets.serve(ws_handler, WS_HOST, WS_PORT):
        await tail_apache_log()

if __name__ == "__main__":
    asyncio.run(main())
EOF

# 7. Script de arranque que levanta Apache + Agente Puente WebSocket
RUN cat <<'EOF' > /entrypoint.sh
#!/bin/bash
set -e

mkdir -p /var/log/apache2 /var/run/apache2
touch /var/log/apache2/noc_access.log /var/log/apache2/noc_error.log
chown -R www-data:www-data /var/log/apache2

# Iniciar puente WebSocket en segundo plano
python3 /opt/noc-bridge/bridge.py &
BRIDGE_PID=$!

# Capturar señales de parada limpia
trap "kill $BRIDGE_PID 2>/dev/null || true; apachectl stop; exit 0" SIGTERM SIGINT

# Iniciar Apache en primer plano
exec apachectl -D FOREGROUND
EOF

RUN chmod +x /entrypoint.sh

EXPOSE 80 443 8765

ENTRYPOINT ["/entrypoint.sh"]

# Guía de Despliegue: Conexión de http requests viewer a un Servidor Real (Apache / Nginx)

Este manual explica cómo conectar el visualizador gráfico **http requests viewer** (`http-noc-visualizer.html`) a un servidor web real en Linux para observar en tiempo real las peticiones HTTP y HTTPS de tus usuarios.

---

## 1. Arquitectura del Sistema

Por motivos de seguridad, un navegador web no puede leer directamente archivos locales del sistema operativo como `/var/log/nginx/access.log`. Para resolverlo sin afectar al rendimiento del servidor web, utilizamos un **Agente Puente (Log-to-WebSocket Bridge)** extremadamente ligero:

```text
+------------------+       HTTP / HTTPS       +-----------------------+
| Clientes Reales  | -----------------------> |   Apache / Nginx      |
| (Móvil, PC, API) |                          | (Servidor Producción) |
+------------------+                          +-----------+-----------+
                                                          | escribe en tiempo real
                                                          v
                                              +-----------------------+
                                              |      access.log       |
                                              +-----------+-----------+
                                                          | tail -F (sin bloqueo)
                                                          v
+------------------+     WebSocket (JSON)     +-----------------------+
| http requests viewer | <----------------------- | Agente Puente (Bridge)|
|  (Tu Navegador)  |    ws://httprequestviewer:8765 |   Node.js o Python    |
+------------------+                          +-----------------------+
```

---

## 2. Paso 1: Configurar el Formato de Log en el Servidor Web

El formato de log combinado estándar (`combined`) registra la IP, fecha, método, ruta, código de estado y `User-Agent`, pero **no indica si la conexión entró por HTTP (puerto 80) o HTTPS (puerto 443)**. Añadiremos esa variable al final de cada línea.

### Opción A: Configuración en Nginx

1. Edita el archivo principal de Nginx (`/etc/nginx/nginx.conf`):
   ```bash
   sudo nano /etc/nginx/nginx.conf
   ```
2. Dentro del bloque `http { ... }`, define el formato personalizado `noc_format` incluyendo `$scheme` al final:
   ```nginx
   http {
       # Formato enriquecido con protocolo ($scheme: http o https)
       log_format noc_format '$remote_addr - $remote_user [$time_local] '
                             '"$request" $status $body_bytes_sent '
                             '"$http_referer" "$http_user_agent" $scheme';

       access_log /var/log/nginx/access.log noc_format;
       
       # ... resto de tu configuración ...
   }
   ```
   > **Nota:** Si tienes bloques `server { ... }` con su propia directiva `access_log`, asegúrate de actualizarlos también a `access_log /var/log/nginx/access.log noc_format;`.

3. Verifica la sintaxis y recarga Nginx sin cortar conexiones activas:
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

### Opción B: Configuración en Apache HTTP Server

1. Edita la configuración principal de Apache (`/etc/apache2/apache2.conf` en Debian/Ubuntu o `/etc/httpd/conf/httpd.conf` en RHEL/Rocky/AlmaLinux):
   ```bash
   sudo nano /etc/apache2/apache2.conf
   ```
2. Añade el formato `noc_format` incluyendo `%{REQUEST_SCHEME}x` al final:
   ```apache
   LogFormat "%h %l %u %t \"%r\" %>s %b \"%{Referer}i\" \"%{User-Agent}i\" %{REQUEST_SCHEME}x" noc_format
   ```
3. En tu VirtualHost (por ejemplo `/etc/apache2/sites-enabled/000-default.conf`), cambia el `CustomLog` para usar el nuevo formato:
   ```apache
   CustomLog ${APACHE_LOG_DIR}/access.log noc_format
   ```
4. Verifica la configuración y recarga Apache:
   ```bash
   sudo apachectl configtest && sudo systemctl reload apache2
   ```

---

## 3. Paso 2: Instalar el Agente Puente (Log-to-WebSocket)

Crea un directorio dedicado en el servidor para el agente:

```bash
sudo mkdir -p /opt/http-requests-viewer-bridge
cd /opt/http-requests-viewer-bridge
```

Elige **una** de las dos implementaciones siguientes según el entorno que prefieras tener instalado en tu servidor. Ambas utilizan `tail -F`, lo que garantiza que el agente siga funcionando automáticamente incluso cuando `logrotate` rote y comprima los logs diarios.

### Alternativa 1: Agente en Node.js (Recomendado)

1. Inicializa el proyecto e instala únicamente la librería `ws`:
   ```bash
   npm init -y
   npm install ws
   ```
2. Crea el archivo `/opt/http-requests-viewer-bridge/bridge.js`:
   ```javascript
   const { WebSocketServer } = require('ws');
   const { spawn } = require('child_process');
   const readline = require('readline');

   // Configuración: ajusta la ruta si usas Apache (/var/log/apache2/access.log)
   const LOG_FILE = process.env.LOG_FILE || '/var/log/nginx/access.log';
   const PORT = parseInt(process.env.PORT || '8765', 10);
   const HOST = process.env.HOST || '127.0.0.1'; // Escucha solo en local por seguridad

   const wss = new WebSocketServer({ host: HOST, port: PORT, path: '/traffic' });

   // Expresión regular compatible con Combined Log Format + esquema opcional al final
   const LOG_REGEX = /^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+([^"]+)"\s+(\d{3})\s+\S+(?:\s+"([^"]*)"\s+"([^"]*)")?(?:\s+(https?))?/i;

   function parseLogLine(line) {
     const match = line.match(LOG_REGEX);
     if (!match) return null;

     const [, ip, , method, path, protoRaw, statusStr, referer = '', userAgent = '', scheme = ''] = match;

     // Detectar si es HTTPS por la variable $scheme, por el Referer o por HTTP/2-3
     const isHttps =
       scheme.toLowerCase() === 'https' ||
       /^https:\/\//i.test(referer) ||
       /HTTP\/[23]/i.test(protoRaw);

     return {
       ip,
       protocol: isHttps ? 'HTTPS' : 'HTTP',
       method,
       path,
       status: parseInt(statusStr, 10),
       userAgent: userAgent || 'Unknown'
     };
   }

   // Seguir el archivo en tiempo real tolerando rotaciones de log (logrotate)
   const tail = spawn('tail', ['-F', '-n', '0', LOG_FILE]);
   const rl = readline.createInterface({ input: tail.stdout });

   rl.on('line', (line) => {
     const event = parseLogLine(line);
     if (!event) return;

     const payload = JSON.stringify(event);
     wss.clients.forEach((client) => {
       if (client.readyState === 1) {
         client.send(payload);
       }
     });
   });

   tail.stderr.on('data', (err) => {
     console.error(`[tail] ${err.toString().trim()}`);
   });

   wss.on('connection', (ws, req) => {
     console.log(`[+] http requests viewer conectado desde ${req.socket.remoteAddress}`);
   });

   console.log(`http requests viewer Bridge escuchando en ws://${HOST}:${PORT}/traffic`);
   console.log(`Monitorizando archivo: ${LOG_FILE}`);
   ```

### Alternativa 2: Agente en Python 3

1. Instala la librería `websockets`:
   ```bash
   pip3 install websockets
   ```
2. Crea el archivo `/opt/http-requests-viewer-bridge/bridge.py`:
   ```python
   import asyncio
   import json
   import os
   import re
   import websockets

   LOG_FILE = os.getenv("LOG_FILE", "/var/log/nginx/access.log")
   PORT = int(os.getenv("PORT", "8765"))
   HOST = os.getenv("HOST", "127.0.0.1")

   LOG_REGEX = re.compile(
       r'^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+([^"]+)"\s+(\d{3})\s+\S+(?:\s+"([^"]*)"\s+"([^"]*)")?(?:\s+(https?))?',
       re.IGNORECASE
   )

   CONNECTED_CLIENTS = set()

   def parse_log_line(line: str):
       match = LOG_REGEX.match(line.strip())
       if not match:
           return None
       ip, _, method, path, proto_raw, status_str, referer, user_agent, scheme = match.groups()
       referer = referer or ""
       scheme = (scheme or "").lower()

       is_https = (
           scheme == "https"
           or referer.lower().startswith("https://")
           or bool(re.search(r"HTTP/[23]", proto_raw, re.IGNORECASE))
       )

       return {
           "ip": ip,
           "protocol": "HTTPS" if is_https else "HTTP",
           "method": method,
           "path": path,
           "status": int(status_str),
           "userAgent": user_agent or "Unknown",
       }

   async def ws_handler(websocket):
       if websocket.request.path != "/traffic":
           await websocket.close(1008, "Ruta inválida. Usa /traffic")
           return
       CONNECTED_CLIENTS.add(websocket)
       print(f"[+] http requests viewer conectado ({len(CONNECTED_CLIENTS)} activos)")
       try:
           await websocket.wait_closed()
       finally:
           CONNECTED_CLIENTS.discard(websocket)

   async def tail_logs():
       proc = await asyncio.create_subprocess_exec(
           "tail", "-F", "-n", "0", LOG_FILE,
           stdout=asyncio.subprocess.PIPE,
           stderr=asyncio.subprocess.PIPE,
       )
       while True:
           line = await proc.stdout.readline()
           if not line:
               break
           event = parse_log_line(line.decode("utf-8", errors="replace"))
           if event and CONNECTED_CLIENTS:
               payload = json.dumps(event)
               await asyncio.gather(
                   *(client.send(payload) for client in CONNECTED_CLIENTS),
                   return_exceptions=True
               )

   async def main():
       print(f"http requests viewer Bridge escuchando en ws://{HOST}:{PORT}/traffic")
       print(f"Monitorizando archivo: {LOG_FILE}")
       async with websockets.serve(ws_handler, HOST, PORT):
           await tail_logs()

   if __name__ == "__main__":
       asyncio.run(main())
   ```

---

## 4. Paso 3: Configurar como Servicio Permanente (`systemd`)

Para que el agente arranque automáticamente con el servidor y se reinicie ante cualquier fallo, crea un servicio `systemd`:

```bash
sudo nano /etc/systemd/system/http-requests-viewer.service
```

Pega el siguiente contenido (ajusta `ExecStart` según hayas elegido Node.js o Python, y `LOG_FILE` si usas Apache):

```ini
[Unit]
Description=http requests viewer Log-to-WebSocket Bridge
After=network.target nginx.service

[Service]
Type=simple
User=root
WorkingDirectory=/opt/http-requests-viewer-bridge
Environment=LOG_FILE=/var/log/nginx/access.log
Environment=HOST=127.0.0.1
Environment=PORT=8765
# Si usas Node.js:
ExecStart=/usr/bin/node /opt/http-requests-viewer-bridge/bridge.js
# Si usas Python 3, comenta la línea anterior y descomenta la siguiente:
# ExecStart=/usr/bin/python3 /opt/http-requests-viewer-bridge/bridge.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Activa e inicia el servicio:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now http-requests-viewer
sudo systemctl status http-requests-viewer
```

---

## 5. Paso 4: Conexión Segura desde tu Equipo

Por seguridad, el agente escucha únicamente en `127.0.0.1:8765` (`httprequestviewer` internamente) para evitar que terceros puedan leer tus logs de acceso por Internet. Existen dos formas de conectarte desde tu navegador:

### Método A: Túnel SSH (Recomendado — Sin abrir puertos en el Firewall)

Desde tu ordenador local (donde vas a abrir el archivo `http-noc-visualizer.html`), abre una terminal y ejecuta:

```bash
ssh -N -L 8765:127.0.0.1:8765 usuario@ip-de-tu-servidor
```

Este comando crea un túnel cifrado que redirige el puerto `8765` de tu ordenador directamente al puerto `8765` de tu servidor remoto.

### Método B: Proxy Inverso HTTPS/WSS en Nginx (Para paneles web alojados)

Si deseas alojar `http-noc-visualizer.html` bajo un dominio con certificado SSL (`https://`), los navegadores exigirán que el WebSocket sea seguro (`wss://`). Añade este bloque dentro de tu `server { ... }` con SSL en Nginx:

```nginx
location /traffic {
    # Opcional: restringir acceso solo a tu IP de oficina/casa
    allow 203.0.113.50;
    deny all;

    proxy_pass http://127.0.0.1:8765/traffic;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "Upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 86400s;
}
```
Con esta configuración podrás conectarte usando `wss://httprequestviewer/traffic`.

---

## 6. Paso 5: Vincular http requests viewer

1. Abre el archivo **`http-noc-visualizer.html`** en tu navegador.
2. En la barra superior, selecciona **Nginx 1.27** o **Apache HTTP 2.4** según corresponda.
3. En el panel derecho, haz clic en **Pausar Simulación** para detener la generación de tráfico ficticio y dejar el mapa limpio únicamente para el tráfico real.
4. Cambia a la pestaña **Importar Logs / WS**.
5. Verifica que la URL sea `ws://httprequestviewer:8765/traffic` (o tu ruta `wss://httprequestviewer/traffic`) y haz clic en **Conectar**.
6. **Prueba en vivo:** Desde otra terminal, lanza varias peticiones reales contra tu servidor:
   ```bash
   curl -I https://tudominio.com/
   curl -I https://tudominio.com/ruta-inexistente-404
   ```
   Verás aparecer el icono de tu cliente (`curl` se detectará automáticamente como icono de **Servidor / API**), el paquete viajará animado hacia el servidor y la respuesta (`200` o `404`) regresará iluminando el panel y la consola inferior.

---

## 7. Solución de Problemas Frecuentes

| Síntoma | Causa Probable | Solución |
| :--- | :--- | :--- |
| **Error al conectar WebSocket** | El túnel SSH no está activo o el servicio `http-requests-viewer` está detenido. | Ejecuta `sudo systemctl status http-requests-viewer` en el servidor y verifica que el comando `ssh -L` sigue abierto. |
| **Conecta pero no aparecen paquetes** | La ruta de `LOG_FILE` no coincide con el archivo donde escribe tu VirtualHost. | Revisa la directiva `access_log` / `CustomLog` de tu sitio web y actualiza `Environment=LOG_FILE=...` en el servicio `systemd`. |
| **Todas las peticiones salen como HTTP** | Falta la variable `$scheme` (Nginx) o `%{REQUEST_SCHEME}x` (Apache) al final del log. | Asegúrate de haber aplicado el `noc_format` del Paso 1 y haber recargado el servidor web. |
| **El navegador bloquea `ws://`** | Has abierto el HTML mediante `https://` y el navegador bloquea WebSockets sin cifrar (*Mixed Content*). | Abre el archivo HTML localmente (`file:///...`) usando el túnel SSH, o configura el bloque `wss://` del Método B. |
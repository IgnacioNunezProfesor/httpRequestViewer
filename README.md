# HTTP Request Viewer

HTTP Request Viewer es un laboratorio local formado por una interfaz visual y dos servicios pequeños. Permite observar peticiones HTTP como eventos visuales:

1. Un cliente llama al servidor HTTP de datos.
2. Ese servidor genera un evento descriptivo de la petición.
3. El servidor NOC recibe el evento por HTTP.
4. El servidor NOC lo retransmite por WebSocket.
5. El visualizador, abierto en el navegador, representa el paquete y actualiza sus métricas.

El proyecto no necesita CDNs ni servicios externos para cargar la interfaz: los recursos CSS están preparados de forma local y el JavaScript de la visualización se organiza en `httpnocvisualizer-src/js/`.

## Arquitectura

El diagrama siguiente resume los componentes y las conexiones principales:

![Diagrama SVG del sistema](docs/architecture.svg)

### Ideas clave

- **Nginx** entrega los archivos estáticos de la interfaz.
- **El servidor HTTP** responde a las peticiones de prueba y transforma cada petición recibida en un evento.
- **El servidor NOC** actúa como puente: recibe eventos HTTP y los difunde a los navegadores mediante WebSocket.
- **Docker Compose** crea una red privada donde los contenedores se encuentran por nombre de servicio (`noc-server` y `http-server`).
- El navegador accede a puertos publicados de Docker desde `localhost`:
  - `8080` para la interfaz;
  - `8081` para el servidor HTTP;
  - `8765` para WebSocket;
  - `8766` para el puente de eventos.

## Estructura del proyecto

```text
httpRequestViewer/
├── docker/
│   ├── docker-compose.yml
│   ├── http.Dockerfile
│   ├── noc.Dockerfile
│   └── nginx.conf
├── docs/
│   └── architecture.svg
├── httpnocvisualizer-src/
│   ├── http-noc-visualizer.html
│   ├── assets/
│   │   ├── css/app.css
│   │   └── vendor/tailwind-local.css
│   └── js/
│       └── app.js
├── log/
│   ├── docker-httprequestviewer/
│   ├── docker-http-server/
│   └── docker-noc-server/
└── scripts/
    ├── http_server.py
    ├── noc_server.py
    ├── start_servers.ps1
    ├── start_servers.sh
    ├── send_requests.ps1
    └── send_requests.sh
```

- **`httpnocvisualizer-src/`** contiene el código que monta el visualizador.
- Dentro de `httpnocvisualizer-src/`, `js/app.js` contiene el JavaScript de la visualización y `assets/` contiene los recursos CSS locales.
- **`docker/`** contiene la infraestructura de contenedores.
- **`scripts/`** contiene los programas Python y los lanzadores de pruebas.
- **`docs/`** contiene documentación visual; [architecture.svg](docs/architecture.svg) es el diagrama de la arquitectura.

## Puertos y responsabilidades

| Componente | Puerto interno | Puerto publicado | Protocolo | Responsabilidad |
|---|---:|---:|---|---|
| `httprequestviewer` | 80 | 8080 | HTTP | Servir la interfaz con Nginx |
| `http-server` | 8081 | 8081 | HTTP | Responder a endpoints de prueba y publicar eventos |
| `noc-server` | 8765 | 8765 | WebSocket | Difundir eventos al visualizador |
| `noc-server` | 8766 | 8766 | HTTP | Recibir eventos de `http-server` |

> Los puertos publicados permiten que el equipo anfitrión llegue a los contenedores. Dentro de la red Docker, los contenedores usan los nombres de Compose y los puertos internos.

## Logs persistentes en el proyecto

Los servicios HTTP montan directorios de logs bajo la raíz del proyecto:

```text
log/
├── docker-httprequestviewer/
├── docker-http-server/
└── docker-noc-server/
```

Los archivos se crean dentro de estos directorios y pueden consultarse en tiempo real desde Windows:

```powershell
Get-Content .\log\docker-http-server\http-server.log -Wait
Get-Content .\log\docker-noc-server\noc-server.log -Wait
Get-Content .\log\docker-httprequestviewer\access.log -Wait
Get-Content .\log\docker-httprequestviewer\error.log -Wait
```

Los nombres se corresponden con los contenedores:

- `docker-httprequestviewer` monta `/var/log/nginx` y guarda los logs de acceso y error de Nginx.
- `docker-http-server` monta `/var/log/http-server` y guarda `http-server.log`.
- `docker-noc-server` monta `/var/log/noc-server` y guarda `noc-server.log`, incluyendo las peticiones al puente HTTP `/events`.

Los volúmenes son bind mounts respecto a `docker/docker-compose.yml`: `../log/...` llega a la carpeta `log/` situada en la raíz del proyecto.

## IP del cliente en los eventos

`http-server` resuelve la dirección que envía en cada evento WebSocket en el siguiente orden:

1. la primera dirección válida de `X-Forwarded-For`;
2. `X-Real-IP`;
3. la dirección peer visible por la conexión TCP.

Esta configuración permite que un proxy/reverse proxy autorizado añada la IP real del cliente. Los logs HTTP muestran tanto `peer` como `client_ip`, y el log NOC incluye la IP del evento:

```text
[HTTP] peer=172.18.0.1 client_ip=192.0.2.44 GET /api/status
[NOC] Event received: ip=192.0.2.44 GET /api/status
```

La confianza en cabeceras encaminadas se controla con `TRUST_FORWARDED_IP`. Solo debe mantenerse activada si el acceso pasa por proxies que eliminan y vuelven a crear estas cabeceras; si `http-server` es directamente público, un cliente puede falsear `X-Forwarded-For`.

Docker/WSL puede aplicar NAT a las conexiones publicadas. En esos entornos el valor peer observado puede ser una IP del gateway o de Docker Desktop en vez de la IP LAN del equipo remoto. Para conservar la IP real extremo a extremo normalmente se necesita un proxy/reverse proxy ejecutado en el host o en la red que pueda establecer `X-Forwarded-For` a partir del socket remoto.

## Cómo funciona una petición, paso a paso

Consideremos una llamada a `http://localhost:8081/api/status`.

### 1. El cliente realiza la petición

El script de envío o un navegador solicita `/api/status` al puerto publicado `8081`. Docker enruta esa petición al puerto `8081` del contenedor `http-server`.

### 2. `http_server.py` recibe y clasifica la petición

El método `do_GET` de `http_server.py` responde a rutas conocidas:

- `/api/status` devuelve el estado del servicio.
- `/api/items` devuelve una lista de ejemplo.
- Cualquier otra ruta devuelve un mensaje con la ruta solicitada.

Antes de generar la respuesta, `emit()` construye un evento JSON con:

- dirección IP del cliente;
- método HTTP;
- ruta;
- protocolo;
- estado;
- marca de tiempo;
- User-Agent.

### 3. `http_server.py` entrega el evento al puente NOC

En Docker, `NOC_BRIDGE_URL` vale:

```text
http://noc-server:8766/events
```

`noc-server` es resoluble por DNS dentro de la red Docker, por lo que el contenedor no necesita conocer la IP dinámica. El evento se envía como una petición `POST` JSON.

En ejecución local, el valor predeterminado es `http://127.0.0.1:8766/events`.

### 4. `noc_server.py` recibe el evento

El endpoint `/events` del puerto `8766` comprueba que el cuerpo sea JSON válido y difunde su contenido a los clientes WebSocket conectados.

Si el JSON no es válido o falta el cuerpo correcto, el servidor responde con un error HTTP. Esta separación permite que el puente de eventos rechace datos que no pueda retransmitir.

### 5. Los navegadores reciben el evento por WebSocket

El puerto `8765` ofrece la conexión WebSocket utilizada por el visualizador. Por defecto, la dirección configurada en la interfaz es:

```text
ws://localhost:8765/traffic
```

`noc_server.py` mantiene una colección de sockets conectados y envía a cada uno una trama WebSocket con el evento. El servidor no busca una ruta específica para esta implementación; acepta la actualización HTTP con cabecera de WebSocket y mantiene la conexión.

### 6. El visualizador representa el evento

La página recibe el JSON, procesa sus campos y genera la animación y las métricas NOC. También puede usar su modo de simulación si no hay tráfico real.

## Funcionamiento de cada servicio

### `httprequestviewer`

Usa [http.Dockerfile](docker/http.Dockerfile), basado en `nginx:1.27-alpine`, y monta:

```text
httpnocvisualizer-src  ->  /usr/share/nginx/html
```

La opción `:ro` indica montaje de solo lectura. Por ello, el contenedor puede entregar los archivos, pero no modificarlos.

[nginx.conf](docker/nginx.conf) publica el directorio como sitio web y usa `http-noc-visualizer.html` como página principal. Para detener o modificar el servidor se puede usar:

```powershell
docker compose stop httprequestviewer
docker compose start httprequestviewer
```

### `noc-server`

Usa [noc.Dockerfile](docker/noc.Dockerfile) y ejecuta `python /app/noc_server.py`. Expone:

- `8765`: comunicación WebSocket bidireccional con el visualizador;
- `8766`: recepción HTTP de eventos.

Internamente tiene dos bucles:

1. un servidor WebSocket mínimo implementado con sockets estándar de Python;
2. un servidor HTTP basado en `ThreadingHTTPServer` para `/events`.

El método `broadcast()` recorre los clientes WebSocket activos y envía el JSON a cada uno.

### `http-server`

Usa el mismo `noc.Dockerfile` y ejecuta `python /app/http_server.py`. Sus responsabilidades son:

1. escuchar peticiones HTTP;
2. construir una respuesta;
3. crear un evento;
4. enviarlo a `noc-server`.

Está configurado con `NOC_BRIDGE_URL=http://noc-server:8766/events` dentro de Compose. Esa variable permite cambiar el destino sin modificar el código.

### Scripts de lanzamiento

En Docker se puede levantar toda la solución con Compose. Los scripts locales sirven para ejecutar los dos servidores Python fuera de contenedores:

- `start_servers.ps1`: inicia ambos procesos en Windows.
- `start_servers.sh`: inicia ambos procesos y los detiene al recibir una señal.
- `send_requests.ps1`: envía peticiones desde PowerShell.
- `send_requests.sh`: envía peticiones desde Bash/curl.

Los scripts locales requieren Python 3 y, para las peticiones Bash, `curl`.

## Inicio rápido con Docker

Desde PowerShell:

```powershell
cd C:\Users\inunrod820\httpRequestViewer\docker
docker compose up --build
```

Después:

1. Abre `http://localhost:8080`.
2. En el panel de integración WebSocket, comprueba `ws://localhost:8765/traffic`.
3. Conecta el visualizador.
4. Envía peticiones desde otra terminal:

```powershell
Invoke-RestMethod http://localhost:8081/api/status
Invoke-RestMethod http://localhost:8081/api/items
```

También se puede ejecutar el generador incluido:

```powershell
cd C:\Users\inunrod820\httpRequestViewer
.\scripts\send_requests.ps1
```

El script acepta una URL alternativa:

```powershell
.\scripts\send_requests.ps1 "http://localhost:8081"
```

La interfaz no genera tráfico ficticio ni incluye controles de simulación. Los paquetes y las métricas representan únicamente eventos recibidos por WebSocket o logs importados.

El diseño ocupa el viewport disponible y evita el desplazamiento de la página. Usa una cuadrícula CSS estable: cabecera fija, área principal con lienzo y consola, y panel lateral de ancho consistente. El lienzo se dimensiona a partir de su contenedor real y se adapta a pantallas grandes y medianas sin depender de clases responsive incompletas.

Para detener y eliminar los contenedores:

```powershell
docker compose down
```

### Acceso desde otros equipos de la red local

Docker publica `http-server` únicamente en `127.0.0.1:8082`. Este puerto interno no debe usarse directamente desde otros equipos: Docker NAT ocultaría la IP LAN del cliente.

Para conservar la IP real, inicia el proxy del host:

```powershell
.\scripts\start_host_http_proxy.ps1
```

El proxy escucha en `0.0.0.0:8081`, recibe la IP remota del socket y la reenvía a Docker como `X-Forwarded-For`. Mantén este proceso activo mientras el servidor HTTP se usa desde la LAN.

Desde otro equipo de la misma red:

```text
http://IP_DEL_HOST:8081/api/status
```

Sustituye `IP_DEL_HOST` por la dirección IPv4 del ordenador donde se ejecutan los contenedores. Puede consultarse en Windows con:

```powershell
ipconfig
```

El visualizador sigue publicándose desde Docker y puede probarse desde la LAN:

```text
http://IP_DEL_HOST:8080
http://IP_DEL_HOST:8081/api/status
```

Si otro equipo no puede conectar, revise primero el Firewall de Windows y permita las conexiones entrantes al puerto TCP `8081` para el proceso Python del proxy. En redes públicas conviene limitarlo a redes privadas autorizadas.

## Ejecución sin Docker

Necesitas Python 3 disponible en `PATH`.

### Windows/PowerShell

```powershell
cd C:\Users\inunrod820\httpRequestViewer
.\scripts\start_servers.ps1
```

En otra terminal:

```powershell
cd C:\Users\inunrod820\httpRequestViewer
.\scripts\send_requests.ps1
```

La interfaz no se sirve automáticamente en este modo: abre [httpnocvisualizer-src/http-noc-visualizer.html](httpnocvisualizer-src/http-noc-visualizer.html) en un navegador o sirve esa carpeta con otro servidor estático.

### Linux/macOS/Bash

```sh
cd /ruta/httpRequestViewer
./scripts/start_servers.sh
```

En otra terminal:

```sh
cd /ruta/httpRequestViewer
./scripts/send_requests.sh
```

Si el sistema no reconoce los scripts como ejecutables:

```sh
chmod +x scripts/start_servers.sh scripts/send_requests.sh
```

## Recursos web locales

La interfaz enlaza únicamente recursos relativos:

- [tailwind-local.css](httpnocvisualizer-src/assets/vendor/tailwind-local.css);
- [app.css](httpnocvisualizer-src/assets/css/app.css);
- [app.js](httpnocvisualizer-src/js/app.js).

No hay enlaces de CDN ni hojas de fuentes externas. La estructura HTML está en [http-noc-visualizer.html](httpnocvisualizer-src/http-noc-visualizer.html), y la visualización y la interacción JavaScript están en [app.js](httpnocvisualizer-src/js/app.js).

La organización sigue responsabilidad única por archivo:

- Los archivos HTML contienen estructura y marcado; no incluyen bloques `<style>` ni atributos `style`.
- Los archivos CSS contienen presentación y responsive design.
- Los archivos JavaScript contienen comportamiento, eventos y lógica de aplicación; no contienen CSS inline ni manejadores JavaScript en atributos HTML.

## Comprobación rápida

| Objetivo | Comprobación |
|---|---|
| ¿Está Compose definido? | `docker compose config` |
| ¿Está el visualizador disponible? | `Invoke-WebRequest http://localhost:8080` |
| ¿Responde el servidor HTTP? | `Invoke-RestMethod http://localhost:8081/api/status` |
| ¿Está activo el puente NOC? | Revisar `docker compose logs noc-server` |
| ¿Qué está haciendo un contenedor? | `docker compose logs -f http-server` |
| ¿Qué contenedores están activos? | `docker compose ps` |

## Resolución de problemas

### El visualizador no carga

Comprueba que `httprequestviewer` está ejecutándose:

```powershell
docker compose ps
docker compose logs httprequestviewer
```

Recuerda que el volumen apunta a `../httpnocvisualizer-src` desde la carpeta `docker`, por lo que Compose debe ejecutarse desde `docker/` o con `-f docker/docker-compose.yml` desde la raíz.

### El visualizador conecta pero no aparecen eventos

Comprueba primero que `noc-server` esté en ejecución y que el navegador pueda llegar a `ws://localhost:8765/traffic`. Después genera tráfico contra `8081` y revisa:

```powershell
docker compose logs http-server
docker compose logs noc-server
```

### El servidor HTTP no envía eventos

Dentro de `http-server`, `NOC_BRIDGE_URL` debe apuntar a `http://noc-server:8766/events`. Si ejecutas el Python fuera de Docker, el destino predeterminado es `http://127.0.0.1:8766/events`.

### El puerto está ocupado

Localiza el conflicto o cambia el puerto publicado en `docker-compose.yml`. Por ejemplo, para publicar el visualizador en `8088`:

```yaml
ports:
  - "8088:80"
```

## Nota didáctica sobre los protocolos

- **HTTP** describe una solicitud con respuesta y se usa aquí para las peticiones de datos y el puente de eventos.
- **WebSocket** mantiene una conexión abierta para enviar datos desde el servidor al navegador sin que este tenga que crear una petición HTTP por cada evento.
- **DNS interno de Docker** permite usar `noc-server` como nombre de servicio, en vez de una IP fija.
- **Volumen** hace visibles los archivos locales dentro del contenedor Nginx y permite editar el código web sin reconstruir la imagen.
- **Puerto publicado** conecta un puerto del equipo anfitrión con un puerto interno de un contenedor.

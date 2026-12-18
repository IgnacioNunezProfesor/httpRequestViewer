    /**
     * ============================================================================
     * CONFIGURACIÓN Y ESTADO GLOBAL DE LA APLICACIÓN NOC
     * ============================================================================
     */
    const state = {
      serverType: 'nginx', // 'nginx' | 'apache'
      maxClients: 12,

      // Entidades visuales en el canvas
      clients: new Map(),  // ip -> ClientNode
      packets: [],         // PacketAnimation[]
      ripples: [],         // Ondas expansivas en servidor o clientes

      // Métricas y telemetría
      totalRequests: 0,
      httpCount: 0,
      httpsCount: 0,
      statusCounts: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
      requestTimestamps: [], // Timestamps (ms) de los últimos 3 segundos para cálculo RPS
      rpsHistory: new Array(30).fill(0),
      currentRps: 0,

      // Efectos visuales del servidor central
      serverFlash: 0,
      radarAngle: 0,

      // Interacción del ratón
      hoveredNode: null,
      mousePos: { x: 0, y: 0 },

      // WebSocket opcional
      ws: null,
      wsConnected: false
    };

    // Catálogo usado cuando un evento externo no incluye ruta o método
    const SAMPLE_ENDPOINTS = [
      { method: 'GET', path: '/index.html' },
      { method: 'GET', path: '/api/v1/users' },
      { method: 'POST', path: '/api/v1/login' },
      { method: 'GET', path: '/assets/app.bundle.js' },
      { method: 'PUT', path: '/api/v1/profile' },
      { method: 'GET', path: '/api/v2/metrics' },
      { method: 'DELETE', path: '/api/v1/session' },
      { method: 'GET', path: '/static/logo.svg' },
      { method: 'POST', path: '/api/v1/orders' },
      { method: 'GET', path: '/healthz' }
    ];

    const DEVICE_PROFILES = [
      {
        type: 'desktop',
        label: 'Desktop / Navegador',
        color: '#38bdf8',
        userAgents: [
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0',
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Safari/605.1',
          'Mozilla/5.0 (X11; Ubuntu; Linux x86_64) Firefox/132.0'
        ]
      },
      {
        type: 'mobile',
        label: 'Smartphone / Móvil',
        color: '#a78bfa',
        userAgents: [
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile',
          'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile'
        ]
      },
      {
        type: 'server',
        label: 'Servidor / API Client',
        color: '#fbbf24',
        userAgents: [
          'curl/8.7.1',
          'python-requests/2.32.3',
          'Go-http-client/2.0'
        ]
      },
      {
        type: 'bot',
        label: 'Bot / Rastreador',
        color: '#fb7185',
        userAgents: [
          'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
          'Mozilla/5.0 (compatible; Bingbot/2.0; +http://www.bing.com/bingbot.htm)'
        ]
      }
    ];

    // Referencias DOM
    const canvas = document.getElementById('trafficCanvas');
    const ctx = canvas.getContext('2d');
    const canvasWrapper = document.getElementById('canvasWrapper');
    const sparkCanvas = document.getElementById('rpsSparkline');
    const sparkCtx = sparkCanvas.getContext('2d');

    let canvasWidth = 800;
    let canvasHeight = 500;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    /**
     * ============================================================================
     * INICIALIZACIÓN Y GESTIÓN RESPONSIVA DEL LIENZO (CANVAS)
     * ============================================================================
     */
    function resizeCanvas() {
      const rect = canvasWrapper.getBoundingClientRect();
      canvasWidth = Math.max(1, rect.width);
      canvasHeight = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(canvasWidth * dpr);
      canvas.height = Math.floor(canvasHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Ajustar también el mini canvas sparkline
      const sRect = sparkCanvas.getBoundingClientRect();
      if (sRect.width > 0 && sRect.height > 0) {
        sparkCanvas.width = Math.floor(sRect.width * dpr);
        sparkCanvas.height = Math.floor(sRect.height * dpr);
        sparkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    const resizeObserver = new ResizeObserver(() => resizeCanvas());
    resizeObserver.observe(canvasWrapper);

    /**
     * ============================================================================
     * UTILIDADES DE RED, IPS Y DETECCIÓN DE USER-AGENT
     * ============================================================================
     */
    function generateRealisticIP() {
      const subnets = [
        () => `192.168.${randInt(1, 254)}.${randInt(2, 254)}`,
        () => `10.${randInt(0, 64)}.${randInt(1, 254)}.${randInt(2, 254)}`,
        () => `172.${randInt(16, 31)}.${randInt(1, 254)}.${randInt(2, 254)}`,
        () => `${randInt(45, 212)}.${randInt(12, 240)}.${randInt(1, 254)}.${randInt(2, 254)}`
      ];
      let ip;
      let attempts = 0;
      do {
        ip = subnets[randInt(0, subnets.length - 1)]();
        attempts++;
      } while (state.clients.has(ip) && attempts < 20);
      return ip;
    }

    function detectDeviceFromUserAgent(ua = '') {
      const lower = ua.toLowerCase();
      if (/bot|crawler|spider|slurp|googlebot|bingbot|yandex/.test(lower)) {
        return DEVICE_PROFILES[3]; // bot
      }
      if (/iphone|ipad|android|mobile|windows phone/.test(lower)) {
        return DEVICE_PROFILES[1]; // mobile
      }
      if (/curl|python|postman|go-http|axios|node-fetch|java|okhttp|wget/.test(lower)) {
        return DEVICE_PROFILES[2]; // server/API
      }
      return DEVICE_PROFILES[0]; // desktop
    }

    function randInt(min, max) {
      return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    function showToast(message, type = 'info') {
      const container = document.getElementById('toastContainer');
      const colors = {
        info: 'border-cyan-500/40 bg-noc-panel/95 text-cyan-200',
        success: 'border-emerald-500/40 bg-noc-panel/95 text-emerald-200',
        warn: 'border-amber-500/40 bg-noc-panel/95 text-amber-200'
      };
      const toast = document.createElement('div');
      toast.className = `px-3.5 py-2.5 rounded-xl border backdrop-blur-md shadow-xl text-xs font-medium transition-all duration-300 transform translate-x-4 opacity-0 ${colors[type] || colors.info}`;
      toast.textContent = message;
      container.appendChild(toast);

      requestAnimationFrame(() => {
        toast.classList.remove('translate-x-4', 'opacity-0');
      });

      setTimeout(() => {
        toast.classList.add('translate-x-4', 'opacity-0');
        setTimeout(() => toast.remove(), 300);
      }, 3200);
    }

    /**
     * ============================================================================
     * GESTIÓN DE CLIENTES EN ÓRBITA Y PETICIONES
     * ============================================================================
     */
    function getOrCreateClient(ip, userAgent = null) {
      const now = performance.now();
      if (state.clients.has(ip)) {
        const existing = state.clients.get(ip);
        existing.lastActivity = now;
        existing.fadingOut = false;
        if (userAgent && !existing.customUA) {
          existing.userAgent = userAgent;
          existing.device = detectDeviceFromUserAgent(userAgent);
        }
        return existing;
      }

      // Si alcanzamos el máximo de clientes, reutilizar uno existente si no es forzado
      if (state.clients.size >= state.maxClients) {
        const keys = Array.from(state.clients.keys());
        const randomExisting = state.clients.get(keys[randInt(0, keys.length - 1)]);
        randomExisting.lastActivity = now;
        randomExisting.fadingOut = false;
        return randomExisting;
      }

      // Seleccionar perfil de dispositivo
      const device = userAgent
        ? detectDeviceFromUserAgent(userAgent)
        : DEVICE_PROFILES[randInt(0, DEVICE_PROFILES.length - 1)];
      const chosenUA = userAgent || device.userAgents[randInt(0, device.userAgents.length - 1)];

      const cx = canvasWidth / 2;
      const cy = canvasHeight / 2;
      const initialAngle = Math.random() * Math.PI * 2;

      const client = {
        ip,
        device,
        userAgent: chosenUA,
        customUA: Boolean(userAgent),
        x: cx + Math.cos(initialAngle) * 40,
        y: cy + Math.sin(initialAngle) * 40,
        targetX: cx,
        targetY: cy,
        scale: 0.01,        // Animación de entrada (0 -> 1)
        alpha: 1.0,         // Atenuación por inactividad
        fadingOut: false,
        lastActivity: now,
        requestCount: 0,
        lastStatus: null,
        pulse: 1.0
      };

      state.clients.set(ip, client);

      // Onda de aparición en el mapa
      state.ripples.push({
        x: client.x,
        y: client.y,
        radius: 6,
        maxRadius: 34,
        alpha: 0.7,
        color: device.color
      });

      return client;
    }

    /**
     * Dispara una petición HTTP/HTTPS desde un cliente hacia el servidor central
     */
    function dispatchRequest(options = {}) {
      const ip = options.ip || generateRealisticIP();
      const client = getOrCreateClient(ip, options.userAgent || null);

      const isHttps = (options.protocol || 'HTTPS').toUpperCase() === 'HTTPS';

      const protocol = isHttps ? 'HTTPS' : 'HTTP';
      const endpoint = SAMPLE_ENDPOINTS[randInt(0, SAMPLE_ENDPOINTS.length - 1)];
      const method = options.method || endpoint.method;
      const path = options.path || endpoint.path;

      // Determinar código de estado de respuesta
      const status = options.status || 200;

      const latencyMs = options.latency || randInt(14, 165);

      client.requestCount++;
      client.lastActivity = performance.now();
      client.pulse = 1.0;

      // Registrar estadísticas globales
      state.totalRequests++;
      if (isHttps) state.httpsCount++;
      else state.httpCount++;
      state.requestTimestamps.push(performance.now());

      // Crear partícula de petición (Cliente -> Servidor)
      state.packets.push({
        direction: 'request', // 'request' | 'response'
        clientIp: client.ip,
        protocol,
        method,
        path,
        status,
        latencyMs,
        progress: 0,
        speed: 0.016 + Math.random() * 0.008, // Velocidad de viaje
        curveOffset: (Math.random() - 0.5) * 44
      });
    }

    /**
     * ============================================================================
     * CONTROLES DE INTERFAZ Y ACCIONES DEL USUARIO
     * ============================================================================
     */
    function setServerType(type) {
      state.serverType = type;
      const btnNginx = document.getElementById('btnSelectNginx');
      const btnApache = document.getElementById('btnSelectApache');

      if (type === 'nginx') {
        btnNginx.className = 'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm';
        btnApache.className = 'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 border border-transparent';
        showToast('Servidor cambiado a Nginx 1.27 (Event-Driven)', 'success');
      } else {
        btnApache.className = 'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm';
        btnNginx.className = 'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 border border-transparent';
        showToast('Servidor cambiado a Apache HTTP Server 2.4', 'info');
      }
    }

    function clearCanvasTraffic() {
      state.clients.clear();
      state.packets = [];
      state.ripples = [];
      showToast('Mapa de nodos reiniciado', 'info');
    }

    /**
     * ============================================================================
     * IMPORTACIÓN DE ACCESS.LOG (APACHE / NGINX) Y WEBSOCKET
     * ============================================================================
     */
    function loadSampleAccessLogs() {
      const sample = [
        '192.168.1.24 - - [24/Nov/2026:08:05:01 +0100] "GET / HTTP/2.0" 200 6420 "https://portal.empresa.es/" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0"',
        '192.168.1.24 - - [24/Nov/2026:08:05:02 +0100] "GET /assets/main.css HTTP/2.0" 304 0 "https://portal.empresa.es/" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0"',
        '10.0.14.88 - - [24/Nov/2026:08:05:03 +0100] "POST /api/v1/checkout HTTP/1.1" 200 512 "-" "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile"',
        '172.16.40.12 - - [24/Nov/2026:08:05:04 +0100] "GET /api/v2/inventory HTTP/1.1" 200 18420 "-" "python-requests/2.32.3"',
        '66.249.66.1 - - [24/Nov/2026:08:05:05 +0100] "GET /robots.txt HTTP/1.1" 200 148 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"',
        '84.120.45.19 - - [24/Nov/2026:08:05:06 +0100] "GET /admin/config.php HTTP/1.1" 404 162 "-" "curl/8.7.1"',
        '10.0.14.88 - - [24/Nov/2026:08:05:07 +0100] "PUT /api/v1/cart/items HTTPS/1.1" 200 890 "-" "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile"',
        '203.0.113.77 - - [24/Nov/2026:08:05:08 +0100] "POST /api/v1/webhook HTTPS/2.0" 500 320 "-" "Go-http-client/2.0"',
        '192.168.1.105 - - [24/Nov/2026:08:05:09 +0100] "DELETE /api/v1/cache HTTP/2.0" 200 64 "-" "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Safari/605.1"'
      ].join('\n');

      document.getElementById('logInputArea').value = sample;
      showToast('Ejemplo de access.log cargado (9 peticiones)', 'success');
    }

    function replayAccessLogs() {
      const raw = document.getElementById('logInputArea').value.trim();
      if (!raw) {
        showToast('Pega primero líneas de access.log o carga el ejemplo', 'warn');
        return;
      }

      const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
      // Regex estándar Combined Log Format de Apache / Nginx
      const logRegex = /^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+([^"]+)"\s+(\d{3})\s+(\S+)(?:\s+"([^"]*)"\s+"([^"]*)")?/;

      const parsedEvents = [];
      for (const line of lines) {
        const match = line.match(logRegex);
        if (match) {
          const [, ip, , method, path, protoRaw, statusStr, , referer = '', userAgent = ''] = match;
          const isHttps = /https|http\/2|http\/3/i.test(protoRaw) || /https:\/\//i.test(referer);
          parsedEvents.push({
            ip,
            method,
            path,
            protocol: isHttps ? 'HTTPS' : 'HTTP',
            status: parseInt(statusStr, 10),
            userAgent: userAgent || 'Mozilla/5.0'
          });
        }
      }

      if (parsedEvents.length === 0) {
        showToast('No se reconocieron líneas válidas en formato Combined Log', 'warn');
        return;
      }

      showToast(`Reproduciendo ${parsedEvents.length} peticiones del log...`, 'success');

      // Reproducir secuencialmente con intervalo visual agradable
      parsedEvents.forEach((ev, idx) => {
        setTimeout(() => {
          dispatchRequest(ev);
        }, idx * 280);
      });
    }

    function copyWebSocketSchema() {
      const text = document.getElementById('wsSchemaBlock').textContent;
      const tempArea = document.createElement('textarea');
      tempArea.value = text;
      tempArea.className = 'clipboard-temp';
      document.body.appendChild(tempArea);
      tempArea.select();
      try {
        document.execCommand('copy');
        showToast('Esquema JSON copiado al portapapeles', 'success');
      } catch (err) {
        showToast('No se pudo copiar automáticamente', 'warn');
      }
      document.body.removeChild(tempArea);
    }

    function toggleWebSocketConnection() {
      const btn = document.getElementById('btnWsConnect');
      const url = document.getElementById('wsUrlInput').value.trim();

      if (state.wsConnected && state.ws) {
        state.ws.close();
        state.wsConnected = false;
        btn.textContent = 'Conectar';
        showToast('WebSocket desconectado', 'info');
        return;
      }

      if (!url) return;

      try {
        const ws = new WebSocket(url);
        btn.textContent = 'Conectando...';

        ws.onopen = () => {
          state.ws = ws;
          state.wsConnected = true;
          btn.textContent = 'Desconectar';
          showToast(`Conectado a ${url}`, 'success');
        };

        ws.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (payload && payload.ip) {
              dispatchRequest({
                ip: payload.ip,
                protocol: payload.protocol || 'HTTPS',
                method: payload.method || 'GET',
                path: payload.path || '/',
                status: payload.status || 200,
                userAgent: payload.userAgent || ''
              });
            }
          } catch (e) {
            // Ignorar mensajes malformados
          }
        };

        ws.onerror = () => {
          btn.textContent = 'Conectar';
          state.wsConnected = false;
          showToast('No se pudo conectar al servidor WebSocket local', 'warn');
        };

        ws.onclose = () => {
          btn.textContent = 'Conectar';
          state.wsConnected = false;
        };
      } catch (e) {
        btn.textContent = 'Conectar';
        showToast('URL de WebSocket inválida', 'warn');
      }
    }

    /**
     * ============================================================================
     * CONSOLA EN VIVO Y ACTUALIZACIÓN DE MÉTRICAS DOM
     * ============================================================================
     */
    let logCount = 0;
    const liveConsoleEl = document.getElementById('liveConsole');

    function appendConsoleLog(packet) {
      logCount++;
      document.getElementById('logCounterBadge').textContent = `${logCount} eventos`;

      const onlyErrors = document.getElementById('filterErrorsOnly').checked;
      if (onlyErrors && packet.status < 400) return;

      if (logCount === 1) {
        liveConsoleEl.innerHTML = '';
      }

      const now = new Date();
      const timeStr = now.toTimeString().split(' ')[0];

      const protoBadge = packet.protocol === 'HTTPS'
        ? '<span class="text-emerald-400 font-semibold">HTTPS</span>'
        : '<span class="text-cyan-400 font-semibold">HTTP </span>';

      let statusColor = 'text-emerald-400';
      if (packet.status >= 500) statusColor = 'text-rose-400 font-bold';
      else if (packet.status >= 400) statusColor = 'text-amber-400 font-semibold';
      else if (packet.status >= 300) statusColor = 'text-sky-400';

      const row = document.createElement('div');
      row.className = 'flex items-center gap-2 text-slate-300 hover:bg-white/[0.03] px-1.5 py-0.5 rounded transition-colors whitespace-nowrap';
      row.innerHTML = `
        <span class="text-slate-500">[${timeStr}]</span>
        <span class="text-slate-200 font-medium w-28 inline-block truncate">${packet.clientIp}</span>
        <span class="text-slate-600">→</span>
        ${protoBadge}
        <span class="text-violet-300 font-semibold w-12 inline-block">${packet.method}</span>
        <span class="text-slate-300 truncate max-w-[160px] sm:max-w-[240px]">${packet.path}</span>
        <span class="ml-auto ${statusColor}">[${packet.status}]</span>
        <span class="text-slate-500 w-12 text-right">${packet.latencyMs}ms</span>
      `;

      liveConsoleEl.appendChild(row);

      // Mantener máximo 90 líneas en el DOM para máximo rendimiento
      while (liveConsoleEl.children.length > 90) {
        liveConsoleEl.removeChild(liveConsoleEl.firstChild);
      }
      liveConsoleEl.scrollTop = liveConsoleEl.scrollHeight;
    }

    function clearConsoleLogs() {
      logCount = 0;
      document.getElementById('logCounterBadge').textContent = '0 eventos';
      liveConsoleEl.innerHTML = '<div class="text-slate-500 italic">Consola limpiada. Esperando nuevas peticiones...</div>';
    }

    function updateMetricsUI() {
      const now = performance.now();
      // Filtrar timestamps de los últimos 2.5 segundos para RPS suave
      state.requestTimestamps = state.requestTimestamps.filter(t => now - t <= 2500);
      const instantRps = state.requestTimestamps.length / 2.5;
      state.currentRps += (instantRps - state.currentRps) * 0.25;

      document.getElementById('metricActiveClients').textContent = state.clients.size;
      document.getElementById('metricRps').textContent = state.currentRps.toFixed(1);
      document.getElementById('totalRequestsLabel').textContent = `Total: ${state.totalRequests} reqs`;

      // Ratio HTTP / HTTPS
      const totalProto = state.httpCount + state.httpsCount;
      const httpPct = totalProto === 0 ? 30 : Math.round((state.httpCount / totalProto) * 100);
      const httpsPct = totalProto === 0 ? 70 : 100 - httpPct;
      document.getElementById('metricHttpPct').textContent = `${httpPct}%`;
      document.getElementById('metricHttpsPct').textContent = `${httpsPct}%`;
      setProtocolBarWidth(document.getElementById('barHttp'), httpPct);
      setProtocolBarWidth(document.getElementById('barHttps'), httpsPct);

      // Contadores de estado
      document.getElementById('count2xx').textContent = state.statusCounts['2xx'];
      document.getElementById('count3xx').textContent = state.statusCounts['3xx'];
      document.getElementById('count4xx').textContent = state.statusCounts['4xx'];
      document.getElementById('count5xx').textContent = state.statusCounts['5xx'];

      const totalCompleted = state.statusCounts['2xx'] + state.statusCounts['3xx'] + state.statusCounts['4xx'] + state.statusCounts['5xx'];
      if (totalCompleted > 0) {
        const okPct = Math.round(((state.statusCounts['2xx'] + state.statusCounts['3xx']) / totalCompleted) * 100);
        document.getElementById('metricSuccessRate').textContent = `${okPct}% OK`;
      }
    }

    function drawSparkline() {
      const w = sparkCanvas.width / dpr;
      const h = sparkCanvas.height / dpr;
      if (w <= 0 || h <= 0) return;

      sparkCtx.clearRect(0, 0, w, h);
      const maxVal = Math.max(10, ...state.rpsHistory);
      const stepX = w / (state.rpsHistory.length - 1);

      sparkCtx.beginPath();
      state.rpsHistory.forEach((val, idx) => {
        const x = idx * stepX;
        const y = h - (val / maxVal) * (h - 4) - 2;
        if (idx === 0) sparkCtx.moveTo(x, y);
        else sparkCtx.lineTo(x, y);
      });

      sparkCtx.strokeStyle = '#06b6d4';
      sparkCtx.lineWidth = 1.5;
      sparkCtx.stroke();

      // Relleno degradado bajo la línea
      sparkCtx.lineTo(w, h);
      sparkCtx.lineTo(0, h);
      sparkCtx.closePath();
      const grad = sparkCtx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, 'rgba(6, 182, 212, 0.28)');
      grad.addColorStop(1, 'rgba(6, 182, 212, 0.0)');
      sparkCtx.fillStyle = grad;
      sparkCtx.fill();
    }

    // Actualizar historial de sparkline cada 350ms
    setInterval(() => {
      state.rpsHistory.push(state.currentRps);
      if (state.rpsHistory.length > 30) state.rpsHistory.shift();
      drawSparkline();
      updateMetricsUI();
    }, 350);

    /**
     * ============================================================================
     * RENDERIZADO VECTORIAL EN HTML5 CANVAS (SERVIDOR, CLIENTES Y PAQUETES)
     * ============================================================================
     */

    // Icono vectorial detallado para NGINX
    function drawNginxVectorIcon(ctx, x, y, size) {
      ctx.save();
      ctx.translate(x, y);
      const r = size * 0.52;

      // Hexágono exterior verde Nginx
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 3) * i - Math.PI / 2;
        const px = Math.cos(angle) * r;
        const py = Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = '#059669';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#34d399';
      ctx.stroke();

      // Letra 'N' geométrica blanca
      const nw = r * 0.44;
      const nh = r * 0.48;
      ctx.beginPath();
      ctx.moveTo(-nw, nh);
      ctx.lineTo(-nw, -nh);
      ctx.lineTo(nw, nh);
      ctx.lineTo(nw, -nh);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Icono vectorial detallado para APACHE HTTP SERVER (Pluma estilizada)
    function drawApacheVectorIcon(ctx, x, y, size) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-Math.PI / 5);

      const len = size * 0.56;
      // Silueta de la pluma multicolor Apache
      const grad = ctx.createLinearGradient(-len, len, len, -len);
      grad.addColorStop(0, '#f59e0b');
      grad.addColorStop(0.5, '#ef4444');
      grad.addColorStop(1, '#a855f7');

      ctx.beginPath();
      ctx.moveTo(-len * 0.85, len * 0.35);
      ctx.quadraticCurveTo(-len * 0.2, -len * 0.55, len * 0.9, -len * 0.35);
      ctx.quadraticCurveTo(len * 0.3, len * 0.45, -len * 0.85, len * 0.35);
      ctx.fillStyle = grad;
      ctx.fill();

      // Raquis central de la pluma
      ctx.beginPath();
      ctx.moveTo(-len * 0.95, len * 0.42);
      ctx.quadraticCurveTo(0, -len * 0.05, len * 0.85, -len * 0.32);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.restore();
    }

    // Iconos vectoriales para los distintos tipos de Cliente / User-Agent
    function drawClientDeviceIcon(ctx, type, x, y, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (type === 'desktop') {
        // Monitor / Navegador
        ctx.strokeRect(-9, -7, 18, 12);
        ctx.beginPath();
        ctx.moveTo(-3, 5);
        ctx.lineTo(-4, 9);
        ctx.moveTo(3, 5);
        ctx.lineTo(4, 9);
        ctx.moveTo(-6, 9);
        ctx.lineTo(6, 9);
        ctx.stroke();
      } else if (type === 'mobile') {
        // Smartphone
        ctx.beginPath();
        ctx.roundRect(-6, -10, 12, 20, 2.5);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 6.5, 1, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'server') {
        // Rack Servidor / API
        ctx.strokeRect(-9, -8, 18, 6.5);
        ctx.strokeRect(-9, 1.5, 18, 6.5);
        ctx.beginPath();
        ctx.arc(-5.5, -4.8, 1, 0, Math.PI * 2);
        ctx.arc(-5.5, 4.8, 1, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Bot / Crawler
        ctx.strokeRect(-8, -5, 16, 12);
        ctx.beginPath();
        ctx.moveTo(0, -5);
        ctx.lineTo(0, -9);
        ctx.arc(0, -10, 1.3, 0, Math.PI * 2);
        ctx.stroke();
        // Ojos del bot
        ctx.beginPath();
        ctx.arc(-3.5, 0.5, 1.3, 0, Math.PI * 2);
        ctx.arc(3.5, 0.5, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Dibuja un pequeño candado vectorial para paquetes HTTPS
    function drawMiniPadlock(ctx, x, y, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.4;

      // Arco superior
      ctx.beginPath();
      ctx.arc(0, -2, 2.6, Math.PI, 0);
      ctx.stroke();

      // Cuerpo del candado
      ctx.fillRect(-3.5, -2, 7, 5.5);
      ctx.restore();
    }

    // Calcular punto sobre curva Bezier cuadrática
    function getQuadraticBezierPoint(t, p0, p1, p2) {
      const invT = 1 - t;
      return {
        x: invT * invT * p0.x + 2 * invT * t * p1.x + t * t * p2.x,
        y: invT * invT * p0.y + 2 * invT * t * p1.y + t * t * p2.y
      };
    }

    /**
     * Dibuja la cuadrícula táctica de fondo estilo Centro de Operaciones (NOC)
     */
    function drawNocBackground(cx, cy, maxOrbitRadius) {
      // Fondo base
      ctx.fillStyle = '#060a12';
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);

      // Cuadrícula sutil
      const gridSize = 42;
      ctx.strokeStyle = 'rgba(30, 45, 74, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = (cx % gridSize); x < canvasWidth; x += gridSize) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvasHeight);
      }
      for (let y = (cy % gridSize); y < canvasHeight; y += gridSize) {
        ctx.moveTo(0, y);
        ctx.lineTo(canvasWidth, y);
      }
      ctx.stroke();

      // Anillos orbitales concéntricos
      const rings = [0.45, 0.78, 1.0];
      rings.forEach((factor, idx) => {
        ctx.beginPath();
        ctx.arc(cx, cy, maxOrbitRadius * factor, 0, Math.PI * 2);
        ctx.strokeStyle = idx === 2 ? 'rgba(6, 182, 212, 0.14)' : 'rgba(30, 45, 74, 0.45)';
        ctx.setLineDash(idx === 1 ? [4, 6] : []);
        ctx.lineWidth = 1;
        ctx.stroke();
      });
      ctx.setLineDash([]);

      // Barrido de radar muy sutil
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(state.radarAngle);
      const sweepGrad = ctx.createLinearGradient(0, 0, maxOrbitRadius * 1.1, 0);
      sweepGrad.addColorStop(0, 'rgba(6, 182, 212, 0.08)');
      sweepGrad.addColorStop(1, 'rgba(6, 182, 212, 0.0)');
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, maxOrbitRadius * 1.1, -0.18, 0.18);
      ctx.closePath();
      ctx.fillStyle = sweepGrad;
      ctx.fill();
      ctx.restore();
    }

    /**
     * Dibuja el nodo central del Servidor Web (Apache o Nginx) y su anillo de carga RPS
     */
    function drawCentralServer(cx, cy) {
      const baseRadius = Math.min(canvasWidth, canvasHeight) < 480 ? 36 : 44;
      const isNginx = state.serverType === 'nginx';
      const primaryColor = isNginx ? '#10b981' : '#f43f5e';
      const glowColor = isNginx ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)';

      // Halo de destello cuando procesa peticiones
      if (state.serverFlash > 0.01) {
        ctx.beginPath();
        ctx.arc(cx, cy, baseRadius + 16 + state.serverFlash * 14, 0, Math.PI * 2);
        ctx.fillStyle = isNginx
          ? `rgba(16, 185, 129, ${state.serverFlash * 0.28})`
          : `rgba(244, 63, 94, ${state.serverFlash * 0.28})`;
        ctx.fill();
      }

      // Resplandor ambiental
      const radial = ctx.createRadialGradient(cx, cy, baseRadius * 0.3, cx, cy, baseRadius * 1.7);
      radial.addColorStop(0, glowColor);
      radial.addColorStop(1, 'rgba(6, 10, 18, 0)');
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 1.7, 0, Math.PI * 2);
      ctx.fillStyle = radial;
      ctx.fill();

      // Anillo exterior de fondo para el medidor de carga RPS
      const gaugeRadius = baseRadius + 9;
      ctx.beginPath();
      ctx.arc(cx, cy, gaugeRadius, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(30, 45, 74, 0.85)';
      ctx.lineWidth = 4.5;
      ctx.stroke();

      // Arco dinámico de carga según RPS (0 a 25 RPS escala completa)
      const loadRatio = Math.min(1, state.currentRps / 22);
      if (loadRatio > 0.005) {
        let gaugeColor = primaryColor;
        if (loadRatio > 0.75) gaugeColor = '#ef4444';
        else if (loadRatio > 0.45) gaugeColor = '#f59e0b';

        ctx.beginPath();
        ctx.arc(cx, cy, gaugeRadius, -Math.PI / 2, -Math.PI / 2 + loadRatio * Math.PI * 2);
        ctx.strokeStyle = gaugeColor;
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Cuerpo circular del servidor
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = primaryColor;
      ctx.stroke();

      // Dibujar logo vectorial específico
      if (isNginx) {
        drawNginxVectorIcon(ctx, cx, cy - 4, baseRadius * 0.95);
      } else {
        drawApacheVectorIcon(ctx, cx, cy - 4, baseRadius * 0.95);
      }

      // Etiqueta de nombre del servidor y carga RPS debajo
      const serverName = 'httprequestviewer';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(serverName, cx, cy + baseRadius + 24);

      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillStyle = primaryColor;
      ctx.fillText(`${state.currentRps.toFixed(1)} req/s`, cx, cy + baseRadius + 37);
    }

    /**
     * BUCLE PRINCIPAL DE ANIMACIÓN Y FÍSICA DE ÓRBITAS
     */
    let lastFrameTime = performance.now();
    function animate(now) {
      const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
      lastFrameTime = now;

      const cx = canvasWidth / 2;
      const cy = canvasHeight / 2;
      const minDim = Math.min(canvasWidth, canvasHeight);
      const maxOrbitRadius = Math.max(115, minDim * 0.40);

      // Actualizar ángulo radar y destello del servidor
      state.radarAngle = (state.radarAngle + dt * 0.55) % (Math.PI * 2);
      state.serverFlash = Math.max(0, state.serverFlash - dt * 3.2);

      // 3. Posicionamiento orbital dinámico de clientes y limpieza por inactividad
      const clientList = Array.from(state.clients.values());
      const totalClients = clientList.length;

      clientList.forEach((client, index) => {
        // Animación de escala de entrada
        client.scale += (1 - client.scale) * 0.14;
        client.pulse = Math.max(0, client.pulse - dt * 2.5);

        // Comprobar inactividad (> 8.5 segundos sin tráfico)
        const idleSeconds = (now - client.lastActivity) / 1000;
        if (idleSeconds > 8.5) {
          client.fadingOut = true;
          client.alpha -= dt * 0.85;
          if (client.alpha <= 0) {
            state.clients.delete(client.ip);
            return;
          }
        }

        // Calcular posición orbital limpia (si hay más de 13 clientes, usar doble anillo)
        let angle, radius;
        if (totalClients <= 13) {
          angle = (index / Math.max(1, totalClients)) * Math.PI * 2 - Math.PI / 2;
          radius = maxOrbitRadius;
        } else {
          const innerCount = Math.ceil(totalClients / 2);
          if (index < innerCount) {
            angle = (index / innerCount) * Math.PI * 2 - Math.PI / 2;
            radius = maxOrbitRadius * 0.68;
          } else {
            const outerIdx = index - innerCount;
            const outerTotal = totalClients - innerCount;
            angle = (outerIdx / outerTotal) * Math.PI * 2 - Math.PI / 2 + (Math.PI / outerTotal);
            radius = maxOrbitRadius * 1.03;
          }
        }

        // Ajustar ligeramente para pantallas muy panorámicas
        const aspectX = canvasWidth > canvasHeight * 1.35 ? 1.16 : 1.0;
        client.targetX = cx + Math.cos(angle) * radius * aspectX;
        client.targetY = cy + Math.sin(angle) * radius;

        // Interpolación suave hacia su posición orbital
        client.x += (client.targetX - client.x) * 0.08;
        client.y += (client.targetY - client.y) * 0.08;
      });

      // 4. Dibujar fondo NOC
      drawNocBackground(cx, cy, maxOrbitRadius);

      // 5. Dibujar líneas de conexión base entre clientes y servidor
      for (const client of state.clients.values()) {
        ctx.save();
        ctx.globalAlpha = client.alpha * 0.32;
        ctx.beginPath();
        ctx.moveTo(client.x, client.y);
        ctx.lineTo(cx, cy);
        ctx.strokeStyle = client.pulse > 0.1 ? client.device.color : '#334155';
        ctx.lineWidth = client.pulse > 0.1 ? 1.5 : 1;
        ctx.setLineDash([3, 4]);
        ctx.stroke();
        ctx.restore();
      }

      // 6. Actualizar y dibujar paquetes en tránsito (Peticiones y Respuestas)
      for (let i = state.packets.length - 1; i >= 0; i--) {
        const pkt = state.packets[i];
        const client = state.clients.get(pkt.clientIp);

        if (!client) {
          state.packets.splice(i, 1);
          continue;
        }

        pkt.progress += pkt.speed;

        // Coordenadas de inicio, control Bezier y fin
        const start = pkt.direction === 'request' ? { x: client.x, y: client.y } : { x: cx, y: cy };
        const end = pkt.direction === 'request' ? { x: cx, y: cy } : { x: client.x, y: client.y };

        const midX = (start.x + end.x) / 2;
        const midY = (start.y + end.y) / 2;
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = -dy / dist;
        const ny = dx / dist;

        const ctrl = {
          x: midX + nx * pkt.curveOffset,
          y: midY + ny * pkt.curveOffset
        };

        const t = Math.min(1, pkt.progress);
        const pos = getQuadraticBezierPoint(t, start, ctrl, end);

        // Dibujar estela curva parcial
        ctx.save();
        ctx.globalAlpha = client.alpha * 0.45;
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.quadraticCurveTo(ctrl.x, ctrl.y, pos.x, pos.y);
        if (pkt.direction === 'request') {
          ctx.strokeStyle = pkt.protocol === 'HTTPS' ? '#10b981' : '#06b6d4';
        } else {
          ctx.strokeStyle = getStatusColor(pkt.status);
        }
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        // Dibujar partícula luminosa y etiqueta
        drawPacketNode(ctx, pkt, pos.x, pos.y, client.alpha);

        // Transición al llegar a destino
        if (pkt.progress >= 1) {
          if (pkt.direction === 'request') {
            // El servidor recibe y procesa la petición
            state.serverFlash = 1.0;
            state.ripples.push({
              x: cx,
              y: cy,
              radius: 38,
              maxRadius: 68,
              alpha: 0.55,
              color: pkt.protocol === 'HTTPS' ? '#10b981' : '#06b6d4'
            });

            // Convertir en paquete de respuesta (Servidor -> Cliente)
            pkt.direction = 'response';
            pkt.progress = 0;
            pkt.curveOffset = -pkt.curveOffset; // Curva opuesta para evitar colisión visual
          } else {
            // La respuesta llega al cliente
            client.lastStatus = pkt.status;
            client.pulse = 1.0;

            // Contabilizar código de estado
            if (pkt.status >= 500) state.statusCounts['5xx']++;
            else if (pkt.status >= 400) state.statusCounts['4xx']++;
            else if (pkt.status >= 300) state.statusCounts['3xx']++;
            else state.statusCounts['2xx']++;

            // Registrar en consola inferior
            appendConsoleLog(pkt);

            state.packets.splice(i, 1);
          }
        }
      }

      // 7. Dibujar ondas expansivas (ripples)
      for (let i = state.ripples.length - 1; i >= 0; i--) {
        const rp = state.ripples[i];
        rp.radius += dt * 45;
        rp.alpha -= dt * 0.95;
        if (rp.alpha <= 0) {
          state.ripples.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.radius, 0, Math.PI * 2);
        ctx.strokeStyle = rp.color;
        ctx.globalAlpha = Math.max(0, rp.alpha);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // 8. Dibujar el Servidor Web en el centro
      drawCentralServer(cx, cy);

      // 9. Dibujar los nodos de Clientes en órbita
      for (const client of state.clients.values()) {
        drawClientNode(ctx, client);
      }

      // 10. Actualizar tooltip si el ratón está sobre un nodo
      updateHoverTooltip(cx, cy);

      requestAnimationFrame(animate);
    }

    function getStatusColor(status) {
      if (status >= 500) return '#ef4444'; // Rojo error
      if (status >= 400) return '#f59e0b'; // Ámbar 404
      if (status >= 300) return '#38bdf8'; // Azul 304
      return '#10b981';                    // Verde 200 OK
    }

    function drawPacketNode(ctx, pkt, x, y, alpha) {
      ctx.save();
      ctx.globalAlpha = alpha;

      const isReq = pkt.direction === 'request';
      const color = isReq
        ? (pkt.protocol === 'HTTPS' ? '#10b981' : '#06b6d4')
        : getStatusColor(pkt.status);

      // Núcleo brillante de la partícula
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(x, y, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.shadowBlur = 0;

      // Etiqueta compacta (Método HTTP/HTTPS o Código de Estado)
      const label = isReq ? pkt.method : `${pkt.status}`;
      const showLock = isReq && pkt.protocol === 'HTTPS';

      ctx.font = '700 9px "JetBrains Mono", monospace';
      const textWidth = ctx.measureText(label).width;
      const badgeW = textWidth + (showLock ? 18 : 10);
      const badgeH = 15;
      const bx = x - badgeW / 2;
      const by = y - 21;

      ctx.fillStyle = 'rgba(12, 19, 34, 0.92)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, badgeW, badgeH, 4);
      ctx.fill();
      ctx.stroke();

      if (showLock) {
        drawMiniPadlock(ctx, bx + 7, by + 8, color);
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'left';
        ctx.fillText(label, bx + 13, by + 10.5);
      } else {
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.fillText(label, x, by + 10.5);
      }

      ctx.restore();
    }

    function drawClientNode(ctx, client) {
      ctx.save();
      ctx.translate(client.x, client.y);
      ctx.scale(client.scale, client.scale);
      ctx.globalAlpha = Math.max(0, client.alpha);

      const nodeR = 20;
      const isHovered = state.hoveredNode && state.hoveredNode.ip === client.ip;

      // Halo de actividad o selección
      if (client.pulse > 0.05 || isHovered) {
        ctx.beginPath();
        ctx.arc(0, 0, nodeR + 6 + client.pulse * 4, 0, Math.PI * 2);
        ctx.fillStyle = isHovered ? 'rgba(6, 182, 212, 0.22)' : 'rgba(56, 189, 248, 0.14)';
        ctx.fill();
      }

      // Círculo del cliente
      ctx.beginPath();
      ctx.arc(0, 0, nodeR, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.lineWidth = isHovered ? 2.2 : 1.6;
      ctx.strokeStyle = isHovered ? '#ffffff' : client.device.color;
      ctx.stroke();

      // Icono vectorial del tipo de dispositivo
      drawClientDeviceIcon(ctx, client.device.type, 0, 0, client.device.color);

      // Etiqueta de Dirección IP debajo del nodo
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const ipW = ctx.measureText(client.ip).width + 10;
      ctx.fillStyle = 'rgba(6, 10, 18, 0.85)';
      ctx.beginPath();
      ctx.roundRect(-ipW / 2, nodeR + 4, ipW, 15, 4);
      ctx.fill();

      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.fillText(client.ip, 0, nodeR + 14.5);

      ctx.restore();
    }

    /**
     * ============================================================================
     * INTERACCIÓN CON EL RATÓN / TÁCTIL (TOOLTIP DE INSPECCIÓN DE NODOS)
     * ============================================================================
     */
    canvas.addEventListener('mousemove', (e) => {
      const rect = canvas.getBoundingClientRect();
      state.mousePos.x = e.clientX - rect.left;
      state.mousePos.y = e.clientY - rect.top;
    });

    canvas.addEventListener('mouseleave', () => {
      state.hoveredNode = null;
      document.getElementById('nodeTooltip').classList.add('hidden');
    });

    function updateHoverTooltip(cx, cy) {
      const tooltip = document.getElementById('nodeTooltip');
      const mx = state.mousePos.x;
      const my = state.mousePos.y;

      // Comprobar si está sobre el servidor central
      if (Math.hypot(mx - cx, my - cy) < 46) {
        const srvTitle = state.serverType === 'nginx' ? 'Nginx 1.27 (Reverse Proxy / Web)' : 'Apache HTTP Server 2.4';
        tooltip.innerHTML = `
          <div class="font-bold text-white mb-1">${srvTitle}</div>
          <div class="text-slate-400 font-mono text-[11px] space-y-0.5">
            <div>Puertos: <span class="text-cyan-400">80/HTTP</span>, <span class="text-emerald-400">443/HTTPS</span></div>
            <div>Carga actual: <span class="text-white font-semibold">${state.currentRps.toFixed(1)} req/s</span></div>
            <div>Clientes activos: <span class="text-white font-semibold">${state.clients.size}</span></div>
          </div>
        `;
        positionTooltip(tooltip, mx, my);
        return;
      }

      // Comprobar si está sobre algún cliente
      let foundClient = null;
      for (const client of state.clients.values()) {
        if (Math.hypot(mx - client.x, my - client.y) < 25) {
          foundClient = client;
          break;
        }
      }

      state.hoveredNode = foundClient;
      if (foundClient) {
        const statusText = foundClient.lastStatus ? `${foundClient.lastStatus}` : 'Conectando...';
        tooltip.innerHTML = `
          <div class="flex items-center justify-between gap-2 mb-1">
            <span class="font-mono font-bold text-white">${foundClient.ip}</span>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 font-medium">${foundClient.device.label}</span>
          </div>
          <div class="text-[11px] text-slate-400 truncate max-w-[230px] mb-1.5" title="${foundClient.userAgent}">
            UA: ${foundClient.userAgent}
          </div>
          <div class="flex justify-between font-mono text-[11px] pt-1 border-t border-noc-border">
            <span class="text-slate-400">Peticiones: <strong class="text-white">${foundClient.requestCount}</strong></span>
            <span class="text-slate-400">Último: <strong class="text-emerald-400">${statusText}</strong></span>
          </div>
        `;
        positionTooltip(tooltip, mx, my);
      } else {
        tooltip.classList.add('hidden');
      }
    }

    function positionTooltip(tooltip, mx, my) {
      tooltip.classList.remove('hidden');
      tooltip.classList.remove('tooltip-x-left', 'tooltip-x-center', 'tooltip-x-right');
      tooltip.classList.remove('tooltip-y-top', 'tooltip-y-middle', 'tooltip-y-bottom');
      const xPosition = mx < canvasWidth / 3 ? 'left' : mx > canvasWidth * 2 / 3 ? 'right' : 'center';
      const yPosition = my < canvasHeight / 3 ? 'top' : my > canvasHeight * 2 / 3 ? 'bottom' : 'middle';
      tooltip.classList.add(`tooltip-x-${xPosition}`, `tooltip-y-${yPosition}`);
    }

    function setProtocolBarWidth(bar, percentage) {
      [...bar.classList]
        .filter((name) => /^protocol-bar-\d+$/.test(name))
        .forEach((name) => bar.classList.remove(name));
      const rounded = Math.max(0, Math.min(100, Math.round(percentage / 5) * 5));
      bar.classList.add(`protocol-bar-${rounded}`);
    }

    /**
     * ============================================================================
     * ARRANQUE INICIAL DE LA APLICACIÓN
     * ============================================================================
     */
    document.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', () => {
        switch (button.dataset.action) {
          case 'server-type':
            setServerType(button.dataset.server);
            break;
          case 'clear-canvas':
            clearCanvasTraffic();
            break;
          case 'clear-console':
            clearConsoleLogs();
            break;
          case 'load-sample':
            loadSampleAccessLogs();
            break;
          case 'replay-logs':
            replayAccessLogs();
            break;
          case 'clear-log-input':
            document.getElementById('logInputArea').value = '';
            break;
          case 'copy-schema':
            copyWebSocketSchema();
            break;
          case 'toggle-websocket':
            toggleWebSocketConnection();
            break;
        }
      });
    });

    window.addEventListener('load', () => {
      resizeCanvas();
      requestAnimationFrame(animate);
    });
  
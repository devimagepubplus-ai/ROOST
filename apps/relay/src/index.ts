/**
 * ROOST Relay — serveur relais auto-hébergé.
 *
 * Les clients ROOST (desktop / Android) se connectent en WebSocket ici, puis
 * demandent :
 *  - des requêtes HTTP(S) complètes  (type "http-request")  -> réponse base64
 *  - des tunnels TCP bruts           (type "tunnel-open" + "tunnel-data")
 *    utilisés pour le CONNECT HTTPS (trafic chiffré de bout en bout).
 *
 * Variables d'environnement :
 *  PORT                 port d'écoute        (défaut 8080)
 *  HOST                 interface d'écoute  (défaut 0.0.0.0)
 *  ROOST_RELAY_TOKEN    clé d'accès partagée (optionnel mais recommandé)
 *
 * Pour exposer le relais en wss://, placez-le derrière un reverse-proxy TLS
 * (nginx, Caddy, Traefik…) qui transfère le WebSocket vers ce port.
 */
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';
const TOKEN = process.env.ROOST_RELAY_TOKEN ?? '';

interface RelayMessage {
  type: string;
  id?: string;
  token?: string;
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyEncoding?: 'base64' | 'utf8';
  host?: string;
  port?: number;
  data?: string;
  encoding?: 'base64' | 'utf8';
}

/**
 * Le relais écoute aussi en proxy HTTP classique (forme absolue + CONNECT) :
 * c'est ce mode qu'utilisent Android / Android TV (proxy WebView) et tout
 * client pouvant définir un proxy système. Le mode WebSocket chiffré par clé
 * reste disponible pour les clients ROOST (authentification par jeton).
 */
function handlePlainProxyRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
  const target = req.url ?? '';
  if (!/^https?:\/\//i.test(target)) {
    handleHealth(req, res);
    return;
  }
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('Bad proxy request');
    return;
  }
  const lib = u.protocol === 'https:' ? https : http;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    const lk = k.toLowerCase();
    if (lk === 'proxy-connection' || lk === 'connection') continue;
    headers[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  const upstream = lib.request(
    {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80,
      path: `${u.pathname}${u.search}`,
      method: req.method ?? 'GET',
      headers
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    }
  );
  upstream.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`ROOST Relay proxy error: ${err.message}`);
  });
  req.pipe(upstream);
}

function handleHealth(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        service: 'roost-relay',
        status: 'ok',
        clients: clients.size,
        uptimeSeconds: Math.floor(process.uptime())
      })
    );
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('Not found');
}

const server = http.createServer((req, res) => {
  handlePlainProxyRequest(req, res);
});

server.on('connect', (req, clientSocket, head) => {
  const authority = req.url ?? '';
  let host = authority;
  let port = 443;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    host = authority.slice(1, end);
    if (authority[end + 1] === ':') port = Number(authority.slice(end + 2)) || 443;
  } else {
    const idx = authority.lastIndexOf(':');
    if (idx > 0) {
      host = authority.slice(0, idx);
      port = Number(authority.slice(idx + 1)) || 443;
    }
  }
  const upstream = net.connect({ host, port }, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', (err) => {
    try {
      clientSocket.write(`HTTP/1.1 502 Bad Gateway\r\n\r\nROOST Relay: ${err.message}`);
      clientSocket.destroy();
    } catch {
      /* ignore */
    }
  });
  clientSocket.on('error', () => upstream.destroy());
  clientSocket.on('close', () => upstream.destroy());
});



const wss = new WebSocketServer({ server });
const clients = new Set<WebSocket>();

/** Tunnels TCP ouverts : clé `${clientId}:${tunnelId}` -> socket distant. */
const tunnels = new Map<string, net.Socket>();
let clientCounter = 0;

function send(ws: WebSocket, obj: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function decodeBody(msg: RelayMessage): Buffer | undefined {
  if (!msg.body) return undefined;
  return msg.bodyEncoding === 'base64'
    ? Buffer.from(msg.body, 'base64')
    : Buffer.from(msg.body, 'utf8');
}

async function handleHttpRequest(
  ws: WebSocket,
  clientId: string,
  msg: RelayMessage
): Promise<void> {
  const id = msg.id ?? 'unknown';
  const targetUrl = msg.url ?? '';
  const method = (msg.method ?? 'GET').toUpperCase();
  try {
    const u = new URL(targetUrl);
    const lib = u.protocol === 'https:' ? https : http;
    const body = decodeBody(msg);

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(msg.headers ?? {})) {
      const lk = k.toLowerCase();
      if (['host', 'connection', 'proxy-connection'].includes(lk)) continue;
      headers[k] = v;
    }
    if (body && !headers['content-length']) {
      headers['content-length'] = String(body.length);
    }

    const response = await new Promise<{
      status: number;
      headers: Record<string, string>;
      body: Buffer;
    }>((resolve, reject) => {
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80,
          path: `${u.pathname}${u.search}`,
          method,
          headers,
          timeout: 120000
        },
        (resp) => {
          const chunks: Buffer[] = [];
          resp.on('data', (c: Buffer) => chunks.push(c));
          resp.on('end', () =>
            resolve({
              status: resp.statusCode ?? 502,
              headers: resp.headers as Record<string, string>,
              body: Buffer.concat(chunks)
            })
          );
        }
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(response.headers)) {
      if (v === undefined) continue;
      flatHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    send(ws, {
      type: 'http-response',
      id,
      status: response.status,
      headers: flatHeaders,
      body: response.body.toString('base64'),
      bodyEncoding: 'base64'
    });
  } catch (err) {
    send(ws, {
      type: 'http-response',
      id,
      status: 502,
      headers: {},
      error: (err as Error).message
    });
  }
  void clientId;
}

function handleTunnelOpen(ws: WebSocket, clientId: string, msg: RelayMessage): void {
  const id = msg.id ?? 'unknown';
  const key = `${clientId}:${id}`;
  const host = msg.host ?? '';
  const port = msg.port ?? 443;
  const socket = net.connect({ host, port });
  tunnels.set(key, socket);

  socket.once('connect', () => {
    send(ws, { type: 'tunnel-ready', id });
  });
  socket.on('data', (chunk: Buffer) => {
    send(ws, {
      type: 'tunnel-data',
      id,
      data: chunk.toString('base64'),
      encoding: 'base64'
    });
  });
  const cleanup = (notifyClient: boolean) => {
    tunnels.delete(key);
    if (notifyClient) send(ws, { type: 'tunnel-close', id });
  };
  socket.on('close', () => cleanup(true));
  socket.on('error', (err) => {
    send(ws, { type: 'tunnel-error', id, error: err.message });
    cleanup(false);
  });
}

wss.on('connection', (ws) => {
  const clientId = `client-${++clientCounter}`;
  let authenticated = !TOKEN;
  clients.add(ws);
  console.log(`[roost-relay] client connecté : ${clientId} (total ${clients.size})`);

  // Ping applicatif pour garder les connexions mobiles ouvertes
  const pingTimer = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.ping();
      } catch {
        /* ignore */
      }
    }
  }, 25000);

  ws.on('message', (raw) => {
    let msg: RelayMessage;
    try {
      msg = JSON.parse(raw.toString()) as RelayMessage;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      send(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'connect') {
      if (TOKEN && msg.token !== TOKEN) {
        send(ws, { type: 'http-response', id: 'auth', status: 401, headers: {}, error: 'Clé d’accès invalide' });
        ws.close(4401, 'Unauthorized');
        return;
      }
      authenticated = true;
      send(ws, { type: 'connected', clientId });
      return;
    }

    if (!authenticated) {
      ws.close(4401, 'Unauthorized');
      return;
    }

    switch (msg.type) {
      case 'http-request':
        void handleHttpRequest(ws, clientId, msg);
        break;
      case 'tunnel-open':
        handleTunnelOpen(ws, clientId, msg);
        break;
      case 'tunnel-data': {
        const id = msg.id ?? '';
        const socket = tunnels.get(`${clientId}:${id}`);
        if (socket && !socket.destroyed && msg.data) {
          const buf =
            msg.encoding === 'base64'
              ? Buffer.from(msg.data, 'base64')
              : Buffer.from(msg.data, 'utf8');
          socket.write(buf);
        }
        break;
      }
      case 'tunnel-close': {
        const id = msg.id ?? '';
        const key = `${clientId}:${id}`;
        const socket = tunnels.get(key);
        if (socket) {
          tunnels.delete(key);
          socket.destroy();
        }
        break;
      }
      default:
        break;
    }
  });

  const cleanupClient = () => {
    clearInterval(pingTimer);
    clients.delete(ws);
    for (const [key, socket] of tunnels.entries()) {
      if (key.startsWith(`${clientId}:`)) {
        tunnels.delete(key);
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
    }
    console.log(`[roost-relay] client déconnecté : ${clientId} (total ${clients.size})`);
  };
  ws.on('close', cleanupClient);
  ws.on('error', cleanupClient);
});

server.listen(PORT, HOST, () => {
  console.log(`[roost-relay] écoute sur ${HOST}:${PORT} (ws://)`);
  console.log(
    TOKEN
      ? '[roost-relay] authentification par clé activée'
      : '[roost-relay] ⚠ aucune clé définie : définissez ROOST_RELAY_TOKEN en production'
  );
});

const shutdown = () => {
  console.log('[roost-relay] arrêt…');
  for (const socket of tunnels.values()) socket.destroy();
  tunnels.clear();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

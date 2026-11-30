const { WebSocketServer, WebSocket } = require('ws');

let wss = null;
let heartbeat = null;

function authedClients() {
  if (!wss) return [];
  return Array.from(wss.clients).filter((c) => c.readyState === WebSocket.OPEN && c.user);
}

function send(socket, type, payload = {}) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type, payload, at: new Date().toISOString() }));
}

/**
 * Broadcasts an event to every authenticated WebSocket client
 * (kiosks + any other open dashboards). Returns the number of recipients.
 */
function broadcast(type, payload = {}) {
  const clients = authedClients();
  if (!clients.length) return 0;
  const data = JSON.stringify({ type, payload, at: new Date().toISOString() });
  clients.forEach((client) => client.send(data));
  return clients.length;
}

function broadcastPresence() {
  broadcast('presence', { clients: authedClients().length });
}

/**
 * Attaches a WebSocket server to the existing HTTP(S) server on `path` (default /ws).
 * Clients authenticate with their JWT: ws(s)://host/ws?token=<jwt>
 */
function initWebSocket(server, { path = '/ws' } = {}) {
  // Lazy require keeps this module free of model imports until the server starts.
  const { verifyToken } = require('../middleware/authMiddleware');

  wss = new WebSocketServer({ server, path, maxPayload: 64 * 1024 });

  wss.on('connection', (socket, req) => {
    let decoded;
    try {
      const url = new URL(req.url, 'http://localhost');
      decoded = verifyToken(url.searchParams.get('token'));
    } catch (_err) {
      socket.close(4401, 'Unauthorized');
      return;
    }

    socket.user = { id: decoded.id, name: decoded.name, role: decoded.role };
    socket.isAlive = true;

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg && msg.type === 'ping') send(socket, 'pong', {});
      } catch (_err) {
        // ignore malformed client messages
      }
    });

    socket.on('close', () => broadcastPresence());
    socket.on('error', () => socket.terminate());

    send(socket, 'hello', { user: socket.user, clients: authedClients().length });
    broadcastPresence();
  });

  heartbeat = setInterval(() => {
    wss.clients.forEach((socket) => {
      if (socket.isAlive === false) {
        socket.terminate();
        return;
      }
      socket.isAlive = false;
      socket.ping();
    });
  }, 30000);

  wss.on('close', () => clearInterval(heartbeat));
  console.log(`[ws] WebSocket server listening on path ${path}`);
  return wss;
}

function getClientCount() {
  return authedClients().length;
}

function closeWebSocket() {
  if (heartbeat) clearInterval(heartbeat);
  if (wss) {
    wss.clients.forEach((c) => c.terminate());
    wss.close();
  }
}

module.exports = { initWebSocket, broadcast, getClientCount, closeWebSocket };

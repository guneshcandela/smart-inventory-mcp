require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const mongoose = require('mongoose');

const connectDB = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const importRoutes = require('./routes/importRoutes');
const kioskRoutes = require('./routes/kioskRoutes');
const mcpApiRoutes = require('./routes/mcpApiRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const chatRoutes = require('./routes/chatRoutes');
const { seedDefaultUsers } = require('./controllers/authController');
const { importRows } = require('./controllers/importController');
const { initWebSocket, getClientCount, closeWebSocket } = require('./utils/wsBroadcaster');
const { getSampleRows } = require('./utils/generateSampleExcel');
const { startChatRetention } = require('./utils/chatRetention');
const Device = require('./models/Device');

const PORT = Number(process.env.PORT || 5000);
const HOST = process.env.HOST || '0.0.0.0';
const app = express();

// --- Proxy awareness (cloudflared / Tailscale / nginx run on the same host) ---
const trustProxy = process.env.TRUST_PROXY || 'loopback';
if (trustProxy === 'true') app.set('trust proxy', true);
else if (trustProxy === 'false') app.set('trust proxy', false);
else if (/^\d+$/.test(trustProxy)) app.set('trust proxy', Number(trustProxy));
else app.set('trust proxy', trustProxy);

// --- Middleware ---
const corsOrigins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({ origin: corsOrigins.length === 0 || corsOrigins.includes('*') ? true : corsOrigins }));
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '1mb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// --- REST API ---
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'smart-inventory-backend',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    wsClients: getClientCount(),
    time: new Date().toISOString(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/import', importRoutes);
app.use('/api/kiosk', kioskRoutes);
app.use('/api/mcp', mcpApiRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/chats', chatRoutes);

app.use('/api', (req, res) => res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` }));

// --- Serve the built frontend (npm run build in ../frontend) so one HTTPS tunnel covers UI + API + WS ---
const distDir = process.env.FRONTEND_DIST ? path.resolve(process.env.FRONTEND_DIST) : path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/|ws$).*/, (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
  console.log(`[web] Serving frontend build from ${distDir}`);
}

// --- Error handler ---
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  let status = err.status || err.statusCode || 500;
  if (err.name === 'ValidationError' || err.name === 'CastError') status = 400;
  if (err.code === 11000) status = 409;
  if (status >= 500) console.error('[error]', err);
  const message = status >= 500 ? 'Internal server error' : err.message;
  res.status(status).json({ message });
});

function createServer() {
  const keyPath = process.env.SSL_KEY_PATH;
  const certPath = process.env.SSL_CERT_PATH;
  if (keyPath && certPath && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    console.log('[web] TLS enabled (SSL_KEY_PATH / SSL_CERT_PATH)');
    return { server: https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, app), scheme: 'https' };
  }
  return { server: http.createServer(app), scheme: 'http' };
}

async function seedSampleInventoryIfEmpty() {
  if (String(process.env.SEED_SAMPLE_ON_EMPTY || 'true').toLowerCase() === 'false') return;
  const count = await Device.estimatedDocumentCount();
  if (count > 0) return;
  const summary = await importRows(getSampleRows(), { user: null, fileName: 'sample_inventory.xlsx (auto-seed)' });
  console.log(`[seed] Empty inventory - loaded ${summary.inserted} sample devices`);
}

async function start() {
  if (!process.env.MCP_API_TOKEN) {
    console.warn('[mcp] MCP_API_TOKEN is not set - the read-only /api/mcp/* routes will return 503 until it is configured.');
  }
  await connectDB();
  await seedDefaultUsers();
  await seedSampleInventoryIfEmpty();
  startChatRetention();

  const { server, scheme } = createServer();
  initWebSocket(server, { path: '/ws' });

  server.listen(PORT, HOST, () => {
    const wsScheme = scheme === 'https' ? 'wss' : 'ws';
    console.log(`[web] Inventory Backend REST  -> ${scheme}://${HOST}:${PORT}/api`);
    console.log(`[ws]  Inventory Backend WS    -> ${wsScheme}://${HOST}:${PORT}/ws`);
  });

  const shutdown = (signal) => {
    console.log(`\n[web] ${signal} received - shutting down`);
    closeWebSocket();
    server.close(() => {
      mongoose.disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error(`[fatal] ${err.message}`);
  process.exit(1);
});

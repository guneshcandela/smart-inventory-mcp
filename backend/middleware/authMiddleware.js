const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

let ephemeralSecret = null;

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) return process.env.JWT_SECRET.trim();
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(48).toString('hex');
    console.warn('[auth] JWT_SECRET is not set - using a random secret for this process. Logins will expire on restart.');
  }
  return ephemeralSecret;
}

function signToken(user) {
  return jwt.sign(
    { id: user._id.toString(), role: user.role, name: user.name, email: user.email },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
}

function verifyToken(token) {
  if (!token) throw new Error('Missing token');
  return jwt.verify(token, getJwtSecret());
}

function extractBearer(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** Constant-time comparison that does not leak the token length. */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Requires a valid JWT (admin or user). Attaches req.user. */
async function protect(req, res, next) {
  const token = extractBearer(req);
  if (!token) return res.status(401).json({ message: 'Not authenticated: missing Bearer token' });
  let decoded;
  try {
    decoded = verifyToken(token);
  } catch (err) {
    return res.status(401).json({ message: 'Session expired or invalid token. Please log in again.' });
  }
  const user = await User.findById(decoded.id);
  if (!user) return res.status(401).json({ message: 'User no longer exists' });
  req.user = user;
  return next();
}

/** Attaches req.user when a valid JWT is supplied, but never rejects the request. */
async function optionalAuth(req, _res, next) {
  const token = extractBearer(req);
  if (!token) return next();
  try {
    const decoded = verifyToken(token);
    const user = await User.findById(decoded.id);
    if (user) req.user = user;
  } catch (_err) {
    // ignore invalid tokens for optional auth
  }
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Not authenticated' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: `Forbidden: requires role ${roles.join(' or ')}` });
    }
    return next();
  };
}

const adminOnly = requireRole('admin');

/**
 * Guard for the read-only MCP REST API (/api/mcp/*) consumed by the FastMCP server.
 * Accepts `x-mcp-token: <MCP_API_TOKEN>` (or `Authorization: Bearer <MCP_API_TOKEN>`)
 * and only allows safe, read-only HTTP methods.
 */
function mcpTokenGuard(req, res, next) {
  const expected = (process.env.MCP_API_TOKEN || '').trim();
  if (!expected) {
    return res.status(503).json({ message: 'MCP_API_TOKEN is not configured on the Inventory Backend' });
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    return res.status(405).json({ message: 'The MCP API is read-only (GET only)' });
  }
  const provided = (req.get('x-mcp-token') || extractBearer(req) || '').trim();
  if (!provided || !safeEqual(provided, expected)) {
    return res.status(401).json({ message: 'Invalid or missing MCP token' });
  }
  req.mcpClient = true;
  return next();
}

module.exports = {
  protect,
  optionalAuth,
  requireRole,
  adminOnly,
  mcpTokenGuard,
  signToken,
  verifyToken,
  extractBearer,
  getJwtSecret,
};

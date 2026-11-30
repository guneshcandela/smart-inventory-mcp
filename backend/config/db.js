const mongoose = require('mongoose');

mongoose.set('strictQuery', true);

let listenersAttached = false;

function attachConnectionListeners() {
  if (listenersAttached) return;
  listenersAttached = true;
  mongoose.connection.on('disconnected', () => console.warn('[db] MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => console.log('[db] MongoDB reconnected'));
  mongoose.connection.on('error', (err) => console.error('[db] MongoDB error:', err.message));
}

/**
 * Connect to MongoDB (inventory_db) with retries, so the backend can be started
 * before MongoDB has finished booting (common on a Raspberry Pi or with Docker).
 */
async function connectDB(uri = process.env.MONGO_URI || process.env.MONGODB_URI, { retries = 10, delayMs = 3000 } = {}) {
  const mongoUri = uri || 'mongodb://127.0.0.1:27017/inventory_db';
  attachConnectionListeners();

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const conn = await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
      console.log(`[db] MongoDB connected: ${conn.connection.host}:${conn.connection.port}/${conn.connection.name}`);
      return conn;
    } catch (err) {
      console.error(`[db] Connection attempt ${attempt}/${retries} failed: ${err.message}`);
      if (attempt === retries) {
        throw new Error(`Could not connect to MongoDB at ${mongoUri}. Is MongoDB running?`);
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = connectDB;
module.exports.connectDB = connectDB;
module.exports.disconnectDB = disconnectDB;

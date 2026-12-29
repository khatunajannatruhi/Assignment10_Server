const mongoose = require('mongoose');

let cachedConn = globalThis._ecosortMongooseConn || null;
let connectPromise = globalThis._ecosortMongoosePromise || null;

function isConfiguredUri(uri) {
  return Boolean(
    uri &&
      !uri.includes('<db_username>') &&
      !uri.includes('<db_password>') &&
      !uri.includes('<password>')
  );
}

async function connectDB() {
  if (cachedConn && mongoose.connection.readyState === 1) {
    return cachedConn;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const uri = process.env.MONGODB_URI;
  if (!isConfiguredUri(uri)) {
    throw new Error('MONGODB_URI is missing or contains placeholder values.');
  }

  const dbName = process.env.MONGODB_DB_NAME || 'ecosort';

  connectPromise = mongoose
    .connect(uri, {
      dbName,
      serverSelectionTimeoutMS: 12000,
      connectTimeoutMS: 12000,
      maxPoolSize: 10,
    })
    .then((conn) => {
      cachedConn = conn;
      globalThis._ecosortMongooseConn = conn;
      return conn;
    })
    .catch((err) => {
      connectPromise = null;
      globalThis._ecosortMongoosePromise = null;
      throw err;
    });

  globalThis._ecosortMongoosePromise = connectPromise;
  return connectPromise;
}

async function closeDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    cachedConn = null;
    connectPromise = null;
    globalThis._ecosortMongooseConn = null;
    globalThis._ecosortMongoosePromise = null;
  }
}

module.exports = {
  connectDB,
  closeDB,
  isConfiguredUri,
};

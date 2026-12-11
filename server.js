const express = require('express');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs-extra');
const mime = require('mime-types');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const { MongoClient, GridFSBucket, ObjectId } = require('mongodb');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

// MAIN WEBSITE URL: used when generating shareable upload links.
const MAIN_URL = 'https://files.teddytech.store';

// DATABASE CONNECTION: set DATABASE_URL to a PostgreSQL URL or a MongoDB URL.
// MongoDB can also use MONGODB_URI. Environment variables take priority.
const DATABASE_URL = ''; // postgres://... OR mongodb+srv://...
const MONGODB_URI = ''; // Optional alternative for MongoDB deployments.
const DATABASE_NAME = ''; // Optional database name for MongoDB; ignored by PostgreSQL.

const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_URL);
const TEMP_DIR = process.env.UPLOAD_TEMP_DIR || (IS_VERCEL ? '/tmp/teddy-x-uploader-tmp' : path.join(__dirname, '.upload-tmp'));
fs.ensureDirSync(TEMP_DIR);

// Vercel's serverless request-body ceiling is about 4.5 MB. Keep the file
// itself below that limit; on a conventional Node host, 500 MB video uploads work.
const VERCEL_MAX_FILE_SIZE = 4 * 1024 * 1024;
const MAX_IMAGE_SIZE = parseInt(process.env.MAX_IMAGE_SIZE, 10) || (IS_VERCEL ? VERCEL_MAX_FILE_SIZE : 50 * 1024 * 1024);
const MAX_VIDEO_SIZE = parseInt(process.env.MAX_VIDEO_SIZE, 10) || (IS_VERCEL ? VERCEL_MAX_FILE_SIZE : 500 * 1024 * 1024);
const MAX_FILE_SIZE = Math.max(MAX_IMAGE_SIZE, MAX_VIDEO_SIZE);
const ALLOWED_TYPES = {
  image: ['image/jpeg','image/jpg','image/png','image/gif','image/webp','image/svg+xml','image/bmp','image/tiff'],
  video: ['video/mp4','video/webm','video/ogg','video/quicktime','video/x-msvideo','video/x-matroska','video/mpeg','video/3gpp'],
  other: ['application/pdf','audio/mpeg','audio/wav','audio/ogg','audio/webm']
};
const ALL_ALLOWED = [...ALLOWED_TYPES.image, ...ALLOWED_TYPES.video, ...ALLOWED_TYPES.other];

let mongoClientPromise;
let postgresPool;
let dbState = 'not-configured';
function getDatabaseConfig() {
  const url = process.env.DATABASE_URL || DATABASE_URL || process.env.MONGODB_URI || MONGODB_URI;
  if (!url) throw new Error('Database is not configured. Set DATABASE_URL to a PostgreSQL or MongoDB connection URL.');
  const isPostgres = /^postgres(?:ql)?:\/\//i.test(url);
  const isMongo = /^mongodb(?:\+srv)?:\/\//i.test(url);
  if (!isPostgres && !isMongo) throw new Error('Unsupported database URL. Use postgres://, postgresql://, mongodb:// or mongodb+srv://.');
  return { url, type: isPostgres ? 'postgres' : 'mongodb' };
}
async function getDatabase() {
  const config = getDatabaseConfig();
  if (config.type === 'postgres') {
    if (!postgresPool) {
      postgresPool = new Pool({ connectionString: config.url, ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false }, max: 5 });
      postgresPool.on('error', () => { dbState = 'error'; });
    }
    await postgresPool.query(`CREATE TABLE IF NOT EXISTS teddy_uploads (
      id TEXT PRIMARY KEY, filename TEXT UNIQUE NOT NULL, original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL, size BIGINT NOT NULL, type TEXT NOT NULL,
      uploaded_at TIMESTAMPTZ NOT NULL, url TEXT NOT NULL, content BYTEA NOT NULL
    )`);
    dbState = 'connected';
    return { type: 'postgres', pool: postgresPool };
  }
  if (!mongoClientPromise) {
    const client = new MongoClient(config.url, { maxPoolSize: 10, serverSelectionTimeoutMS: 10000 });
    mongoClientPromise = client.connect().then(c => {
      dbState = 'connected';
      const dbName = process.env.DATABASE_NAME || process.env.MONGODB_DB || DATABASE_NAME;
      return { type: 'mongodb', client: c, db: c.db(dbName || undefined) };
    }).catch(err => { mongoClientPromise = null; dbState = 'error'; throw err; });
  }
  const connection = await mongoClientPromise;
  return connection;
}
async function getStores() {
  const connection = await getDatabase();
  if (connection.type === 'postgres') return { type: 'postgres', pool: connection.pool };
  return { type: 'mongodb', db: connection.db, bucket: new GridFSBucket(connection.db, { bucketName: 'teddyUploads' }), records: connection.db.collection('teddyUploadRecords') };
}

function detectBaseURL(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, '');
  if (MAIN_URL) return MAIN_URL.replace(/\/$/, '');
  if (process.env.HEROKU_APP_NAME) return `https://${process.env.HEROKU_APP_NAME}.herokuapp.com`;
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL.replace(/\/$/, '');
  if (process.env.RENDER_SERVICE_NAME) return `https://${process.env.RENDER_SERVICE_NAME}.onrender.com`;
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  if (process.env.FLY_APP_NAME) return `https://${process.env.FLY_APP_NAME}.fly.dev`;
  if (process.env.KOYEB_PUBLIC_DOMAIN) return `https://${process.env.KOYEB_PUBLIC_DOMAIN}`;
  if (process.env.CYCLIC_URL) return process.env.CYCLIC_URL.replace(/\/$/, '');
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}
function detectPlatform() {
  if (process.env.HEROKU_APP_NAME) return { name: 'Heroku', icon: '🟣' };
  if (process.env.RENDER_EXTERNAL_URL || process.env.RENDER_SERVICE_NAME) return { name: 'Render', icon: '🟢' };
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return { name: 'Railway', icon: '🚂' };
  if (process.env.FLY_APP_NAME) return { name: 'Fly.io', icon: '✈️' };
  if (process.env.KOYEB_PUBLIC_DOMAIN) return { name: 'Koyeb', icon: '⚡' };
  if (process.env.CYCLIC_URL) return { name: 'Cyclic', icon: '🔄' };
  if (IS_VERCEL) return { name: 'Vercel', icon: '▲' };
  return { name: 'Local / Custom', icon: '🖥️' };
}
function signingSecret() { return process.env.DELETE_SECRET || process.env.DATABASE_URL || process.env.MONGODB_URI || DATABASE_URL || MONGODB_URI || 'teddy-x-uploader-local-delete-secret'; }
function makeDeleteKey(id) { return crypto.createHmac('sha256', signingSecret()).update(id).digest('hex'); }
function classify(mimetype) {
  return ALLOWED_TYPES.image.includes(mimetype) ? 'image' : ALLOWED_TYPES.video.includes(mimetype) ? 'video' : 'file';
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, TEMP_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.' + (mime.extension(file.mimetype) || 'bin');
    cb(null, `${uuidv4()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: MAX_FILE_SIZE }, fileFilter: (req, file, cb) => ALL_ALLOWED.includes(file.mimetype) ? cb(null, true) : cb(new Error(`Unsupported file type: ${file.mimetype}`)) });
const uploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: parseInt(process.env.RATE_LIMIT, 10) || 30, message: { error: 'Too many uploads, please slow down.' } });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 100 });

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

async function saveFile(file, req) {
  const stores = await getStores();
  const id = uuidv4();
  const uploadedAt = new Date().toISOString();
  const type = classify(file.mimetype);
  const filename = file.filename;
  const url = `${detectBaseURL(req)}/f/${encodeURIComponent(filename)}`;
  const data = { id, filename, originalName: file.originalname, mimeType: file.mimetype, size: file.size, type, uploadedAt, url };
  if (stores.type === 'postgres') {
    const content = await fs.readFile(file.path);
    await stores.pool.query(`INSERT INTO teddy_uploads (id, filename, original_name, mime_type, size, type, uploaded_at, url, content) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, filename, file.originalname, file.mimetype, file.size, type, uploadedAt, url, content]);
  } else {
    const uploadStream = stores.bucket.openUploadStream(filename, { contentType: file.mimetype, metadata: { id, originalName: file.originalname, type, uploadedAt } });
    await new Promise((resolve, reject) => {
      const input = fs.createReadStream(file.path);
      input.on('error', reject); uploadStream.on('error', reject); uploadStream.on('finish', resolve); input.pipe(uploadStream);
    });
    data.gridfsId = uploadStream.id.toString();
    await stores.records.insertOne(data);
  }
  await fs.remove(file.path).catch(() => {});
  return { ...data, deleteKey: makeDeleteKey(id) };
}
async function recentFiles() {
  const stores = await getStores();
  if (stores.type === 'postgres') {
    const result = await stores.pool.query('SELECT id, filename, original_name AS "originalName", mime_type AS "mimeType", size, type, uploaded_at AS "uploadedAt", url FROM teddy_uploads ORDER BY uploaded_at DESC');
    return result.rows.map(row => ({ ...row, size: Number(row.size), uploadedAt: new Date(row.uploadedAt).toISOString() }));
  }
  return stores.records.find({}, { projection: { _id: 0 } }).sort({ uploadedAt: -1 }).toArray();
}

app.get('/health', async (req, res) => {
  let storageStatus = 'disconnected';
  try { const database = await getDatabase(); storageStatus = database.type === 'postgres' ? 'postgresql-bytea' : 'mongodb-gridfs'; } catch (e) { storageStatus = 'database-not-configured-or-unavailable'; }
  res.json({ status: dbState === 'connected' ? 'ok' : 'degraded', platform: detectPlatform().name, storage: storageStatus, database: dbState, uptime: process.uptime(), timestamp: new Date().toISOString() });
});
app.get('/api/info', apiLimiter, async (req, res) => {
  const stores = await getStores();
  res.json({ platform: detectPlatform().name, platformIcon: detectPlatform().icon, baseURL: detectBaseURL(req), storage: stores.type === 'postgres' ? 'PostgreSQL' : 'MongoDB GridFS', maxImageSize: MAX_IMAGE_SIZE, maxVideoSize: MAX_VIDEO_SIZE, allowedTypes: ALLOWED_TYPES });
});

app.post('/api/upload', uploadLimiter, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
    const data = await saveFile(req.file, req);
    res.json({ success: true, ...data, deleteUrl: `${detectBaseURL(req)}/api/delete/${data.id}?key=${data.deleteKey}` });
  } catch (err) {
    if (req.file?.path) await fs.remove(req.file.path).catch(() => {});
    res.status(500).json({ error: err.message || 'Upload failed.' });
  }
});
app.post('/api/upload/multi', uploadLimiter, upload.array('files', 10), async (req, res) => {
  try {
    if (!req.files || !req.files.length) return res.status(400).json({ error: 'No files uploaded.' });
    const files = [];
    for (const file of req.files) files.push(await saveFile(file, req));
    res.json({ success: true, files, count: files.length });
  } catch (err) {
    for (const file of req.files || []) if (file.path) await fs.remove(file.path).catch(() => {});
    res.status(500).json({ error: err.message || 'Upload failed.' });
  }
});

// Stream files from MongoDB GridFS. Supports HTTP byte ranges for video playback.
app.get('/f/:filename', async (req, res) => {
  try {
    const stores = await getStores();
    if (stores.type === 'postgres') {
      const result = await stores.pool.query('SELECT mime_type, original_name, size, content FROM teddy_uploads WHERE filename = $1', [req.params.filename]);
      if (!result.rowCount) return res.status(404).send('File not found.');
      const file = result.rows[0]; const content = file.content; const length = Number(file.size);
      res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.original_name || req.params.filename)}`);
      res.setHeader('Accept-Ranges', 'bytes'); res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range); if (!match) return res.status(416).end();
        const start = match[1] ? Number(match[1]) : 0; const end = match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
        if (start > end || start >= length) return res.status(416).end();
        res.status(206); res.setHeader('Content-Range', `bytes ${start}-${end}/${length}`); res.setHeader('Content-Length', end - start + 1); return res.end(content.subarray(start, end + 1));
      }
      res.setHeader('Content-Length', length); return res.end(content);
    }
    const record = await stores.records.findOne({ filename: req.params.filename });
    if (!record) return res.status(404).send('File not found.');
    const fileDoc = await stores.bucket.find({ _id: new ObjectId(record.gridfsId) }).next();
    if (!fileDoc) return res.status(404).send('File not found.');
    res.setHeader('Content-Type', record.mimeType || fileDoc.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(record.originalName || record.filename)}`);
    res.setHeader('Accept-Ranges', 'bytes'); res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range); if (!match) return res.status(416).end();
      const start = match[1] ? Number(match[1]) : 0; const end = match[2] ? Math.min(Number(match[2]), fileDoc.length - 1) : fileDoc.length - 1;
      if (start > end || start >= fileDoc.length) return res.status(416).end();
      res.status(206); res.setHeader('Content-Range', `bytes ${start}-${end}/${fileDoc.length}`); res.setHeader('Content-Length', end - start + 1);
      return stores.bucket.openDownloadStream(new ObjectId(record.gridfsId), { start, end: end + 1 }).pipe(res);
    }
    res.setHeader('Content-Length', fileDoc.length); stores.bucket.openDownloadStream(new ObjectId(record.gridfsId)).pipe(res);
  } catch (err) { res.status(500).send('Unable to retrieve file.'); }
});

app.get('/api/file/:id', apiLimiter, async (req, res) => {
  try {
    const stores = await getStores();
    const file = stores.type === 'postgres' ? (await stores.pool.query('SELECT id, filename, original_name AS "originalName", mime_type AS "mimeType", size, type, uploaded_at AS "uploadedAt", url FROM teddy_uploads WHERE id=$1', [req.params.id])).rows[0] : await stores.records.findOne({ id: req.params.id }, { projection: { _id: 0 } });
    if (!file) return res.status(404).json({ error: 'File not found.' });
    res.json({ ...file, deleteKey: makeDeleteKey(file.id) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/delete/:id', apiLimiter, async (req, res) => {
  const { id } = req.params;
  if (!req.query.key || req.query.key !== makeDeleteKey(id)) return res.status(403).json({ error: 'Invalid delete key.' });
  try {
    const stores = await getStores();
    if (stores.type === 'postgres') { const result = await stores.pool.query('DELETE FROM teddy_uploads WHERE id=$1', [id]); if (!result.rowCount) return res.status(404).json({ error: 'File not found.' }); }
    else { const file = await stores.records.findOne({ id }); if (!file) return res.status(404).json({ error: 'File not found.' }); await stores.bucket.delete(new ObjectId(file.gridfsId)); await stores.records.deleteOne({ id }); }
    res.json({ success: true, message: 'File deleted successfully.' });
  } catch (err) { res.status(500).json({ error: 'Failed to delete file.' }); }
});
app.get('/api/recent', apiLimiter, async (req, res) => {
  try { const files = (await recentFiles()).slice(0, 20).map(f => ({ ...f, deleteKey: makeDeleteKey(f.id) })); const stores = await getStores(); const total = stores.type === 'postgres' ? Number((await stores.pool.query('SELECT COUNT(*)::int AS total FROM teddy_uploads')).rows[0].total) : await stores.records.countDocuments(); res.json({ files, total }); }
  catch (err) { res.status(500).json({ error: err.message || 'Could not load recent uploads.' }); }
});
app.get('/api/stats', apiLimiter, async (req, res) => {
  try {
    const files = await recentFiles();
    res.json({ totalFiles: files.length, totalSize: files.reduce((sum, f) => sum + f.size, 0), images: files.filter(f => f.type === 'image').length, videos: files.filter(f => f.type === 'video').length, others: files.filter(f => f.type === 'file').length, platform: detectPlatform() });
  } catch (err) { res.status(500).json({ error: err.message || 'Could not load stats.' }); }
});
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File too large. Max size: ${MAX_FILE_SIZE / 1024 / 1024}MB. Vercel uploads are limited to about 4MB per request.` });
    return res.status(400).json({ error: err.message });
  }
  if (err) return res.status(400).json({ error: err.message });
  next();
});

if (require.main === module) app.listen(PORT, () => console.log(`TEDDY X UPLOADER running on ${PORT} (${detectPlatform().name}; automatic database storage)`));
module.exports = app;

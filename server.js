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

const app = express();
const PORT = process.env.PORT || 3000;
const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_URL);
// Vercel's deployment directory is read-only. Use its writable temporary directory
// without requiring an external storage account or environment variable.
// Note: /tmp is ephemeral and scoped to a warm function instance on Vercel.
const USE_TEMP_STORAGE = IS_VERCEL;
const UPLOADS_DIR = process.env.UPLOADS_DIR || (IS_VERCEL ? '/tmp/teddy-x-uploader-uploads' : path.join(__dirname, 'uploads'));
fs.ensureDirSync(UPLOADS_DIR);

// Vercel Functions accept request bodies up to ~4.5 MB. Keep multipart uploads
// below that platform limit; non-Vercel hosts retain the larger defaults.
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
const fileRegistry = new Map();

function detectBaseURL(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, '');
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
function signingSecret() { return process.env.DELETE_SECRET || 'teddy-x-uploader-local-delete-secret'; }
function makeDeleteKey(id) { return crypto.createHmac('sha256', signingSecret()).update(id).digest('hex'); }
function classify(mimetype) {
  return ALLOWED_TYPES.image.includes(mimetype) ? 'image' : ALLOWED_TYPES.video.includes(mimetype) ? 'video' : 'file';
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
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
app.use('/f', (req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); next(); }, express.static(UPLOADS_DIR));

async function saveFile(file, req) {
  const id = uuidv4();
  const uploadedAt = new Date().toISOString();
  const type = classify(file.mimetype);
  const filename = file.filename;
  const url = `${detectBaseURL(req)}/f/${encodeURIComponent(filename)}`;
  const data = { id, filename, originalName: file.originalname, mimeType: file.mimetype, size: file.size, type, uploadedAt, url, deleteKey: makeDeleteKey(id) };
  fileRegistry.set(id, data);
  return data;
}
async function recentFiles() {
  return Array.from(fileRegistry.values()).sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
}

app.get('/health', (req, res) => res.json({ status: 'ok', platform: detectPlatform().name, storage: USE_TEMP_STORAGE ? 'temporary-disk' : 'local-disk', uptime: process.uptime(), timestamp: new Date().toISOString() }));
app.get('/api/info', apiLimiter, (req, res) => res.json({ platform: detectPlatform().name, platformIcon: detectPlatform().icon, baseURL: detectBaseURL(req), storage: USE_TEMP_STORAGE ? 'Vercel temporary storage' : 'Local disk', maxImageSize: MAX_IMAGE_SIZE, maxVideoSize: MAX_VIDEO_SIZE, allowedTypes: ALLOWED_TYPES }));

app.post('/api/upload', uploadLimiter, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
    const data = await saveFile(req.file, req);
    res.json({ success: true, ...data, deleteUrl: `${detectBaseURL(req)}/api/delete/${data.id}?key=${data.deleteKey}` });
  } catch (err) { res.status(500).json({ error: err.message || 'Upload failed.' }); }
});
app.post('/api/upload/multi', uploadLimiter, upload.array('files', 10), async (req, res) => {
  try {
    if (!req.files || !req.files.length) return res.status(400).json({ error: 'No files uploaded.' });
    const files = [];
    for (const file of req.files) { const data = await saveFile(file, req); const { deleteKey, ...publicData } = data; files.push({ ...publicData, deleteKey }); }
    res.json({ success: true, files, count: files.length });
  } catch (err) { res.status(500).json({ error: err.message || 'Upload failed.' }); }
});
app.get('/api/file/:id', apiLimiter, async (req, res) => {
  try {
    let file;
    file = fileRegistry.get(req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    res.json(file);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/delete/:id', apiLimiter, async (req, res) => {
  const { id } = req.params;
  if (!req.query.key || req.query.key !== makeDeleteKey(id)) return res.status(403).json({ error: 'Invalid delete key.' });
  try {
    const file = fileRegistry.get(id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    await fs.remove(path.join(UPLOADS_DIR, path.basename(file.filename)));
    fileRegistry.delete(id);
    res.json({ success: true, message: 'File deleted successfully.' });
  } catch (err) { res.status(500).json({ error: 'Failed to delete file.' }); }
});
app.get('/api/recent', apiLimiter, async (req, res) => {
  try { const files = (await recentFiles()).slice(0, 20); res.json({ files, total: fileRegistry.size }); }
  catch (err) { res.status(500).json({ error: err.message || 'Could not load recent uploads.' }); }
});
app.get('/api/stats', apiLimiter, async (req, res) => {
  try { const files = await recentFiles(); res.json({ totalFiles: files.length, totalSize: files.reduce((sum, f) => sum + f.size, 0), images: files.filter(f => f.type === 'image').length, videos: files.filter(f => f.type === 'video').length, others: files.filter(f => f.type === 'file').length, platform: detectPlatform() }); }
  catch (err) { res.status(500).json({ error: err.message || 'Could not load stats.' }); }
});
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File too large. Max size: ${MAX_FILE_SIZE / 1024 / 1024}MB` });
    return res.status(400).json({ error: err.message });
  }
  if (err) return res.status(400).json({ error: err.message });
  next();
});

if (require.main === module) app.listen(PORT, () => console.log(`TEDDY X UPLOADER running on ${PORT} (${detectPlatform().name}; ${UPLOADS_DIR})`));
module.exports = app;

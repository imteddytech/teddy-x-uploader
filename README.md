# TEDDY X UPLOADER

> Fast image, video and file hosting — by **TEDDY TECH**

Upload files and get shareable URLs. Files and upload records are stored in **MongoDB GridFS or PostgreSQL**, so they persist across server restarts and serverless instances. No local upload folder or separate object-storage service is required.

## Features

- MongoDB GridFS or PostgreSQL BYTEA file storage, with metadata stored alongside the file
- Persistent recent uploads and upload statistics
- Image, video, audio and PDF support
- Video streaming with HTTP byte-range support
- REST API and multi-upload endpoint
- Delete keys, drag-and-drop and clipboard paste
- Vercel-compatible temporary upload staging

## Required environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | **Yes** | PostgreSQL (`postgres://` / `postgresql://`) or MongoDB (`mongodb://` / `mongodb+srv://`) connection URL. The app detects the database type automatically. |
| `MONGODB_URI` | No | Alternative MongoDB connection variable if `DATABASE_URL` is not set. |
| `DATABASE_NAME` / `MONGODB_DB` | No | Optional MongoDB database name. Ignored for PostgreSQL. |
| `DELETE_SECRET` | Recommended | Long random secret used to sign delete keys |
| `BASE_URL` | No | Overrides the default main URL (`https://files.teddytech.store`) used for generated upload links |
| `MAX_IMAGE_SIZE` | No | Image limit in bytes; defaults to 50 MB on regular Node hosts and 4 MB on Vercel |
| `MAX_VIDEO_SIZE` | No | Video limit in bytes; defaults to 500 MB on regular Node hosts and 4 MB on Vercel |
| `RATE_LIMIT` | No | Upload limit per IP per 15 minutes; defaults to 30 |
| `PORT` | No | Server port; defaults to 3000 |

The app creates its `teddyUploads.files`, `teddyUploads.chunks`, and `teddyUploadRecords` collections automatically on first upload. No manual collection creation is needed.

## Deploy on Vercel

1. Add `DATABASE_URL` in your hosting environment. Use a PostgreSQL URL or MongoDB URL; the app automatically detects the type. For MongoDB, you may optionally set `DATABASE_NAME`.
2. Add a strong random `DELETE_SECRET`.
3. Ensure your selected database accepts connections from your hosting platform. For MongoDB, check Atlas Network Access; for PostgreSQL, allow the hosting provider in your database network settings.
4. Redeploy the project.

The app stages each incoming upload in `/tmp`, stores it in MongoDB GridFS or PostgreSQL BYTEA, and removes the temporary copy. Public `/f/:filename` URLs support byte-range video playback. Recent uploads, stats, previews and deletion use the selected database.

**Vercel limitation:** Vercel Functions impose an approximately 4.5 MB request-body limit. This project therefore caps each Vercel upload at 4 MB. MongoDB can store much larger files, but it cannot bypass Vercel's incoming request limit. For uploads up to the 500 MB default, deploy this same project on a conventional Node host that accepts large request bodies. No code changes or separate storage service are required.

## Run locally or on a Node host

```bash
npm install
DATABASE_URL='your-postgres-or-mongodb-connection-string' npm start
```

On a regular Node host, the default limits are 50 MB per image and 500 MB per video. The selected database is the persistent file store; local disk is only used temporarily while receiving an upload. PostgreSQL BYTEA stores each uploaded file as a database value, so large uploads can consume substantial database memory and storage.

## API

- `POST /api/upload` — multipart field `file`
- `POST /api/upload/multi` — multipart field `files` (up to 10 files)
- `GET /f/:filename` — public file URL; supports video byte ranges
- `GET /api/file/:id` — file metadata
- `GET /api/recent` — latest 20 uploads and total count
- `GET /api/stats` — upload counts and total stored size
- `DELETE /api/delete/:id?key=...` — delete an upload using its returned delete key
- `GET /api/info` — platform, limits and storage information
- `GET /health` — app and MongoDB connection status

## WhatsApp bot example

```javascript
const FormData = require('form-data');
const axios = require('axios');
const fs = require('fs');

async function uploadToTeddyXUploader(filePath) {
  const form = new FormData();
  form.append('file', fs.createReadStream(filePath));
  const response = await axios.post('https://your-domain.com/api/upload', form, {
    headers: form.getHeaders(),
    maxBodyLength: Infinity
  });
  return response.data.url;
}
```

## License

MIT — TEDDY TECH


## Database connection

You can configure MongoDB in either of these ways:

1. Open `server.js` and paste your PostgreSQL or MongoDB connection URL into the `DATABASE_URL` constant near the top of the file. The app detects the database type from the URL scheme. Optionally set `DATABASE_NAME` for MongoDB.
2. Alternatively, set `DATABASE_URL` as a hosting environment variable. It takes priority over the value in `server.js`. Set `DATABASE_NAME` only when you need to select a MongoDB database explicitly.

Keep your database connection URL private. Do not commit real credentials to a public GitHub repository. If exposed, rotate the database password.

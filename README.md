# TEDDY X UPLOADER

> Lightning fast image & video hosting — by **TEDDY TECH**

Upload images and videos, get instant shareable URLs. No registration. No account. Just upload and go.

---

## Features

- **Auto host detection** — detects Heroku, Render, Railway, Fly.io, Koyeb, Vercel, local
- **Image & Video support** — JPG, PNG, GIF, WEBP, SVG, MP4, WEBM, MOV, MKV, and more
- **REST API** — integrate with bots, scripts, and apps
- **Multi-upload** — upload up to 10 files at once
- **Delete keys** — delete your files anytime with a secret key
- **Drag & Drop + Paste** — full clipboard paste support
- **Rate limiting** — built-in abuse protection
- **Zero config deploy** — works on Render & Heroku out of the box

---
### demo app live 

👉 : https://inco-host-production.up.railway.app
---

## Deploy

### Render (Recommended — Free Persistent Disk)

1. Fork/push this repo to GitHub
2. Go to [render.com](https://render.com) → New Web Service
3. Connect your repo
4. Build command: `npm install`
5. Start command: `node server.js`
6. Add a **Disk** under Advanced: mount at `/app/uploads`
7. Deploy — Render auto-sets `RENDER_EXTERNAL_URL`

Or use the one-click `render.yaml` (already included).

### Vercel (Persistent uploads with Vercel temporary storage)

Vercel Functions have a read-only deployment filesystem, so this project stores Vercel uploads in **Vercel temporary storage** instead of writing into `uploads/`.

1. Import the repository into Vercel and deploy it.
2. In the Vercel project, open **Storage** and create a **Blob** store.
3. Connect the Blob store to this project and ensure `No storage token is required` is available in the Production (and Preview, if needed) environment.
4. Redeploy after connecting the store.

The API returns the permanent public Blob URL. Recent uploads and stats are read from Blob, so they continue working across serverless invocations. You can optionally set `DELETE_SECRET` to a long random secret to sign delete keys.

> Note: Vercel Functions impose a request-body limit (commonly 4.5 MB). For larger files, use a platform with persistent disk or implement direct browser-to-Blob uploads; increasing `MAX_VIDEO_SIZE` alone cannot bypass the Vercel function limit.

### Heroku

```bash
heroku create your-app-name
git push heroku main
```

Heroku auto-sets `HEROKU_APP_NAME` — base URL is detected automatically.

> ⚠️ Heroku free tier has ephemeral storage — files reset on dyno restart. Use a storage add-on (Cloudinary, S3) for persistence.

### Railway / Fly.io / Koyeb

Just deploy normally — the server auto-detects the platform from env variables.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Server port (auto-set by platforms) |
| `BASE_URL` | auto-detected | Override the base URL |
| `UPLOADS_DIR` | `./uploads` | Where files are stored on disk platforms (not used on Vercel) |
| `No storage token is required` | — | Required on Vercel; supplied by a connected Vercel temporary storage store |
| `DELETE_SECRET` | — | Optional secret used to sign file delete keys |
| `MAX_IMAGE_SIZE` | `52428800` | Max image size in bytes (50MB) |
| `MAX_VIDEO_SIZE` | `524288000` | Max video size in bytes (500MB) |
| `RATE_LIMIT` | `30` | Max uploads per 15min per IP |

---

## API Reference

### Upload a file
```bash
POST /api/upload
Content-Type: multipart/form-data
Field: file

# Response
{
  "success": true,
  "url": "https://your-domain.com/f/uuid.jpg",
  "id": "uuid",
  "type": "image",
  "size": 204800,
  "deleteKey": "delete-uuid",
  "deleteUrl": "https://your-domain.com/api/delete/uuid?key=delete-uuid"
}
```

### Upload multiple files
```bash
POST /api/upload/multi
Content-Type: multipart/form-data
Field: files (up to 10)
```

### Get file info
```bash
GET /api/file/:id
```

### Delete a file
```bash
DELETE /api/delete/:id?key=deleteKey
```

### Platform info
```bash
GET /api/info
```

### Stats
```bash
GET /api/stats
```

---

## Usage in WhatsApp Bots (Baileys)

```javascript
const FormData = require('form-data');
const axios = require('axios');
const fs = require('fs');

async function uploadToTeddyXUploader(filePath) {
  const form = new FormData();
  form.append('file', fs.createReadStream(filePath));
  
  const res = await axios.post('https://your-inco-host.onrender.com/api/upload', form, {
    headers: form.getHeaders()
  });
  
  return res.data.url; // Direct URL
}
```

---

## License

MIT — TEDDY TECH


## Storage behavior

- On Vercel, uploads are written to the function's writable `/tmp` directory. No Blob account, storage add-on, or extra environment variable is required.
- Vercel temporary files are **not permanent**: they may disappear when the function instance is recycled, and separate instances may not share files. This built-in mode is suitable for temporary uploads and testing, not permanent public file hosting.
- Vercel Functions also limit request bodies to about 4.5 MB, so this build automatically limits uploads to 4 MB on Vercel.
- On a traditional Node host, files are stored in the project's `uploads/` directory and the existing 50 MB image / 500 MB video defaults remain.

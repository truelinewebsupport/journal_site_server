// File storage on the server's own disk (replaces Supabase Storage).
// Files are written to UPLOAD_DIR and served by server.js at /uploads/<folder>/<file>.
// On Coolify, UPLOAD_DIR must be a persistent volume, or files are lost on every redeploy.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Files that were committed to the repository before cloud storage was used
const LEGACY_UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || LEGACY_UPLOAD_DIR);

const cleanSegment = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+$/, '') || 'files';
const cleanFileName = (name) => {
  const ext = path.extname(name || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const base = path.basename(name || 'file', path.extname(name || '')).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return `${base || 'file'}${ext}`;
};

// Base address that browsers use to reach this API, e.g. https://api.example.org
const publicBaseUrl = (req) => {
  if (process.env.PUBLIC_API_URL) return process.env.PUBLIC_API_URL.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
};

/**
 * Save an uploaded file (multer memoryStorage) and return its public URL.
 * @param {object} file   multer file with buffer and originalname
 * @param {string} folder e.g. 'manuscripts' or 'revisions/JAEID-001/R1'
 * @param {object} req    the Express request (used to build the URL when PUBLIC_API_URL is unset)
 */
const saveFile = async (file, folder, req) => {
  const folderPath = String(folder || 'files').split('/').filter(Boolean).map(cleanSegment).join('/');
  // The random part keeps file addresses unguessable
  const fileName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}-${cleanFileName(file.originalname)}`;
  const dir = path.join(UPLOAD_DIR, folderPath);
  const fullPath = path.join(dir, fileName);
  if (!fullPath.startsWith(UPLOAD_DIR + path.sep)) throw new Error('Invalid upload path');

  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(fullPath, file.buffer, { flag: 'wx' });
  return `${publicBaseUrl(req)}/uploads/${folderPath}/${fileName}`;
};

module.exports = { saveFile, UPLOAD_DIR, LEGACY_UPLOAD_DIR };

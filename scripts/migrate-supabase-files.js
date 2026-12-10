// One-time move of files from Supabase Storage to the server's own storage (UPLOAD_DIR).
//
// Run it on the server (Coolify > backend app > Terminal), where UPLOAD_DIR is the persistent volume:
//   node scripts/migrate-supabase-files.js           # dry run: lists what would be copied
//   node scripts/migrate-supabase-files.js --apply   # copies the files and updates the database
//
// Needs MONGO_URI, UPLOAD_DIR and PUBLIC_API_URL. Safe to run again: files already copied are skipped.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Article = require('../models/Article');
const Poster = require('../models/Poster');
const { UPLOAD_DIR } = require('../utils/storage');

const APPLY = process.argv.includes('--apply');
const PUBLIC_API_URL = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
const SUPABASE_PATH = /^https:\/\/[^/]+\.supabase\.co\/storage\/v1\/object\/public\/[^/]+\/(.+)$/;

const stats = { found: 0, copied: 0, alreadyThere: 0, failed: 0 };

// Returns the new URL for a Supabase URL, copying the file if needed; null if not a Supabase URL or on failure
async function moveFile(url, label) {
  const m = typeof url === 'string' && url.match(SUPABASE_PATH);
  if (!m) return null;
  stats.found++;

  const relPath = decodeURIComponent(m[1].split('?')[0]);
  if (!/^[A-Za-z0-9._\/-]+$/.test(relPath) || relPath.split('/').includes('..')) {
    console.warn(`SKIP  ${label}: unexpected file path ${relPath}`);
    stats.failed++;
    return null;
  }
  const target = path.join(UPLOAD_DIR, relPath);
  const newUrl = `${PUBLIC_API_URL}/uploads/${relPath}`;

  if (fs.existsSync(target)) {
    stats.alreadyThere++;
    return newUrl;
  }
  if (!APPLY) {
    console.log(`WOULD COPY  ${label}: ${relPath}`);
    return newUrl;
  }
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, buf, { flag: 'wx' });
    stats.copied++;
    console.log(`COPIED  ${label}: ${relPath} (${Math.round(buf.length / 1024)} KB)`);
    return newUrl;
  } catch (err) {
    stats.failed++;
    console.warn(`FAILED  ${label}: ${relPath} (${err.message}); left pointing at Supabase`);
    return null;
  }
}

(async () => {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  if (!/^https:\/\//.test(PUBLIC_API_URL)) throw new Error('PUBLIC_API_URL must be set, e.g. https://api.example.org');
  if (!process.env.UPLOAD_DIR) throw new Error('UPLOAD_DIR is not set (it must be the persistent volume)');
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'}: files go to ${UPLOAD_DIR}, URLs to ${PUBLIC_API_URL}/uploads/...\n`);

  await mongoose.connect(process.env.MONGO_URI);

  const articles = await Article.find({}).lean();
  for (const a of articles) {
    const label = a.manuscriptId || a._id.toString();
    const set = {};
    for (const field of ['manuscriptUrl', 'coverLetterUrl', 'pdfUrl', 'originalManuscriptUrl']) {
      const newUrl = await moveFile(a[field], `${label} ${field}`);
      if (newUrl) set[field] = newUrl;
    }
    for (const [i, r] of (a.revisions || []).entries()) {
      for (const field of ['manuscriptUrl', 'responseLetterUrl']) {
        const newUrl = await moveFile(r[field], `${label} R${r.number} ${field}`);
        if (newUrl) set[`revisions.${i}.${field}`] = newUrl;
      }
    }
    if (APPLY && Object.keys(set).length) {
      await Article.updateOne({ _id: a._id }, { $set: set }, { timestamps: false });
    }
  }

  const posters = await Poster.find({}).lean();
  for (const p of posters) {
    const newUrl = await moveFile(p.imageUrl, `poster ${p._id}`);
    if (APPLY && newUrl) await Poster.updateOne({ _id: p._id }, { $set: { imageUrl: newUrl } }, { timestamps: false });
  }

  console.log(`\nSupabase files found: ${stats.found}, copied now: ${stats.copied}, already on server: ${stats.alreadyThere}, failed: ${stats.failed}`);
  if (!APPLY) console.log('Nothing was changed. Run again with --apply to copy the files and update the database.');
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

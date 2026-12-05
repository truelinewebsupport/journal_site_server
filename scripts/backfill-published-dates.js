// One-time fix: give published articles that have no publishedDate the publication date of their issue.
// (Before publishedDate was added to the schema, the dates set by the admin were silently dropped.)
//
//   node scripts/backfill-published-dates.js           # dry run: lists what would change
//   node scripts/backfill-published-dates.js --apply   # writes the dates
//
// Articles that already have a publishedDate are never changed.
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const Article = require('../models/Article');
const Issue = require('../models/Issue');

const APPLY = process.argv.includes('--apply');

(async () => {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  await mongoose.connect(process.env.MONGO_URI);

  // Articles store their issue as text, e.g. "Vol 1, Issue 1" (or the issue's title)
  const issues = await Issue.find({}).lean();
  const issueDate = new Map();
  for (const i of issues) {
    if (!i.publicationDate) continue;
    issueDate.set(`Vol ${i.volume}, Issue ${i.issue}`, i.publicationDate);
    if (i.title) issueDate.set(i.title, i.publicationDate);
  }

  const articles = await Article.find({ status: 'published', publishedDate: { $in: [null, undefined] } }).lean();
  let changed = 0;
  for (const a of articles) {
    const date = issueDate.get(a.issue);
    if (!date) {
      console.log(`SKIP  ${a.manuscriptId}: no issue date found for "${a.issue}"; set it in the admin panel`);
      continue;
    }
    console.log(`${APPLY ? 'SET' : 'WOULD SET'}  ${a.manuscriptId} (${a.issue}) -> ${date.toISOString().slice(0, 10)}`);
    if (APPLY) {
      await Article.updateOne({ _id: a._id, publishedDate: { $in: [null, undefined] } }, { $set: { publishedDate: date } }, { timestamps: false });
    }
    changed++;
  }

  console.log(`\n${articles.length} published article(s) without a date; ${changed} ${APPLY ? 'updated' : 'would be updated'}.`);
  if (!APPLY && changed) console.log('Nothing was changed. Run again with --apply to write the dates.');
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

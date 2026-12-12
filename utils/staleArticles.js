// Finds papers that no editor has looked at for a long time and reminds the admins.
//
// A paper "waits" from the later of: its submission, its latest revision, or the last
// time an editor opened/acted on it. Only papers that need an editor count:
// submitted, under review, accepted, and proofreading once the author has returned the
// proof. (revision_required, and a proof still with the author, wait on the author.)
//
// Settings (environment variables):
//   STALE_PAPER_DAYS      days without an editor view before a paper is flagged (default 7)
//   STALE_REMINDER_DAYS   days between repeat reminders for the same paper (default 3)
//   STALE_CHECK_HOURS     how often the server runs the check (default 6)
//   STALE_CHECK_ENABLED   "false" turns off the automatic check (e.g. on local copies)
//   STALE_EMAIL_ENABLED   "false" sends in-app notifications only, no email

const Article = require('../models/Article');
const User = require('../models/User');
const Notification = require('../models/Notification');
const sendEmail = require('./sendEmail');

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_STATUSES = ['submitted', 'under_review', 'accepted'];

const staleConfig = () => ({
  thresholdDays: Number(process.env.STALE_PAPER_DAYS) || 7,
  reminderDays: Number(process.env.STALE_REMINDER_DAYS) || 3,
  checkHours: Number(process.env.STALE_CHECK_HOURS) || 6,
  checkEnabled: process.env.STALE_CHECK_ENABLED !== 'false',
  emailEnabled: process.env.STALE_EMAIL_ENABLED !== 'false',
});

// When the paper last landed on (or was last handled by) the editor's desk
const waitingSince = (article) => {
  const latestRevision = (article.revisions || []).reduce(
    (latest, r) => (r.submittedAt && r.submittedAt > latest ? r.submittedAt : latest), null);
  const proofs = article.proofs || [];
  const proofReturned = proofs.length ? proofs[proofs.length - 1].returnedAt : null;
  return new Date(Math.max(
    new Date(article.createdAt || 0).getTime(),
    latestRevision ? new Date(latestRevision).getTime() : 0,
    proofReturned ? new Date(proofReturned).getTime() : 0,
    article.lastEditorViewAt ? new Date(article.lastEditorViewAt).getTime() : 0,
  ));
};

// A paper in proofreading needs the editor only after the author returned the proof
const waitingOnEditor = (article) => {
  const proofs = article.proofs || [];
  return proofs.length > 0 && proofs[proofs.length - 1].status === 'returned';
};

// Papers waiting at least thresholdDays, longest-waiting first
const getStaleArticles = async (now = new Date()) => {
  const { thresholdDays } = staleConfig();
  const candidates = await Article.find({ status: { $in: [...STALE_STATUSES, 'proofreading'] } })
    .select('title manuscriptId status createdAt revisions.submittedAt revisionNumber proofs.status proofs.returnedAt lastEditorViewAt staleNotifiedAt');

  return candidates
    .filter(article => article.status !== 'proofreading' || waitingOnEditor(article))
    .map(article => {
      const since = waitingSince(article);
      return { article, since, daysWaiting: Math.floor((now - since) / DAY_MS) };
    })
    .filter(item => item.daysWaiting >= thresholdDays)
    .sort((a, b) => b.daysWaiting - a.daysWaiting);
};

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const label = (a) => `${a.manuscriptId || a._id}${a.revisionNumber ? ` (Revision ${a.revisionNumber})` : ''}`;

// Notify admins about stale papers that are due a reminder. Returns a summary.
const checkStaleArticles = async ({ now = new Date(), sendEmails } = {}) => {
  const cfg = staleConfig();
  const emailEnabled = sendEmails ?? cfg.emailEnabled;
  const stale = await getStaleArticles(now);

  // Remind once when a paper becomes stale, then every reminderDays while it stays stale
  const due = stale.filter(({ article, since }) =>
    !article.staleNotifiedAt
    || article.staleNotifiedAt < since
    || now - article.staleNotifiedAt >= cfg.reminderDays * DAY_MS);

  if (due.length === 0) {
    return { stale: stale.length, notified: 0, admins: 0, emailed: false };
  }

  const admins = await User.find({ role: 'admin' }).select('_id email name');
  const lines = due.map(({ article, daysWaiting }) =>
    `${label(article)}: "${article.title}" (${article.status.replace('_', ' ')}), not viewed for ${daysWaiting} days`);
  const title = `${due.length} paper${due.length > 1 ? 's' : ''} waiting for editor attention`;
  const preview = lines.slice(0, 5).join('\n') + (lines.length > 5 ? `\n…and ${lines.length - 5} more` : '');

  if (admins.length) {
    await Notification.insertMany(admins.map(admin => ({
      title,
      message: preview,
      type: 'warning',
      recipient: admin._id,
      createdBy: admin._id,
      link: '/admin',
    })));
  }

  let emailed = false;
  const recipients = admins.map(a => a.email).filter(Boolean);
  if (emailEnabled && recipients.length) {
    const siteUrl = process.env.FRONTEND_URL || 'https://www.jaeid.com';
    const rows = due.map(({ article, daysWaiting }) => `
      <tr>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;font-family:monospace">${escapeHtml(label(article))}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${escapeHtml(article.title)}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${escapeHtml(article.status.replace('_', ' '))}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;color:#b45309;font-weight:bold">${daysWaiting} days</td>
      </tr>`).join('');
    try {
      await sendEmail({
        email: recipients.join(','),
        subject: `Reminder: ${title}`,
        message: `The following papers have not been viewed by an editor for ${cfg.thresholdDays}+ days:\n\n${lines.join('\n')}\n\nOpen the editor dashboard: ${siteUrl}/admin`,
        html: `
          <p>The following papers have not been viewed by an editor for <strong>${cfg.thresholdDays}+ days</strong>:</p>
          <table style="border-collapse:collapse;font-size:14px">
            <tr style="text-align:left;background:#f8fafc">
              <th style="padding:6px 10px">ID</th><th style="padding:6px 10px">Title</th>
              <th style="padding:6px 10px">Status</th><th style="padding:6px 10px">Waiting</th>
            </tr>${rows}
          </table>
          <p><a href="${escapeHtml(siteUrl)}/admin">Open the editor dashboard</a></p>`,
      });
      emailed = true;
    } catch (err) {
      console.error('Stale-paper reminder email failed:', err.message);
    }
  }

  // Record the reminder without changing updatedAt (used by the sitemap)
  await Article.updateMany(
    { _id: { $in: due.map(d => d.article._id) } },
    { $set: { staleNotifiedAt: now } },
    { timestamps: false }
  );

  return { stale: stale.length, notified: due.length, admins: admins.length, emailed };
};

// Runs the check on a timer while the server is up
const startStaleArticleScheduler = () => {
  const cfg = staleConfig();
  if (!cfg.checkEnabled) {
    console.log('Stale-paper reminders: disabled (STALE_CHECK_ENABLED=false)');
    return;
  }
  const run = async () => {
    try {
      const result = await checkStaleArticles();
      if (result.notified) console.log('Stale-paper reminders sent:', result);
    } catch (err) {
      console.error('Stale-paper check failed:', err.message);
    }
  };
  setTimeout(run, 60 * 1000); // first check a minute after start-up (DB connected)
  setInterval(run, cfg.checkHours * 60 * 60 * 1000).unref();
  console.log(`Stale-paper reminders: every ${cfg.checkHours}h, flag after ${cfg.thresholdDays} days`);
};

module.exports = { staleConfig, waitingSince, getStaleArticles, checkStaleArticles, startStaleArticleScheduler, STALE_STATUSES };

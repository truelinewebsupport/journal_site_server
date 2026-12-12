// Final proofreading before publication.
//
// 1. An admin sends a proof on an accepted paper: a list of points, each naming the ONE part
//    of the paper the author may change for it (title, abstract, keywords, authors, funding,
//    manuscript file, or "other" = reply only). Status becomes "proofreading".
// 2. The submitting author answers every point and may change only the parts those points
//    name. Anything else in the request is refused. Author emails and the number of authors
//    never change here.
// 3. The admin approves (status back to "accepted", ready to publish) or sends another round.
//
// Mounted at /api/articles (see server.js).
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');
const { PROOF_FIELDS } = require('../models/Article');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { protect, admin } = require('../middleware/authMiddleware');
const { saveFile } = require('../utils/storage');
const upload = require('../utils/documentUpload');
const sendEmail = require('../utils/sendEmail');

const FIELD_LABELS = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  authors: 'Author details',
  funding: 'Funding information',
  manuscript: 'Corrected manuscript file',
  other: 'Other (reply only)',
};
// Parts of the paper that can be sent as changes (the manuscript comes as a file upload)
const EDITABLE_FIELDS = ['title', 'abstract', 'keywords', 'authors', 'funding'];
const AUTHOR_EDITABLE_KEYS = ['firstName', 'lastName', 'orcid', 'institution', 'city', 'country'];
const MAX_ITEMS = 30;

class ProofError extends Error {}

const latestProof = (article) => (article.proofs && article.proofs.length ? article.proofs[article.proofs.length - 1] : null);
const isSubmitter = (article, user) => article.submittedBy && article.submittedBy.toString() === user._id.toString();
const paperLabel = (article) => article.manuscriptId || 'Manuscript';
const frontendUrl = () => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');

const parseJson = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { throw new ProofError('Malformed request data'); }
};
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Notifications and emails must never make the main action fail
const notify = async (entries) => {
  try {
    if (entries.length) await Notification.insertMany(entries);
  } catch (err) {
    console.error('Failed to create proofreading notifications:', err.message);
  }
};
const emailUser = async (userId, subject, message) => {
  try {
    const user = await User.findById(userId).select('email name');
    if (user && user.email) await sendEmail({ email: user.email, subject, message });
  } catch (err) {
    console.error('Failed to send proofreading email:', err.message);
  }
};
const markEditorActivity = (article, user) => {
  article.lastEditorViewAt = new Date();
  article.lastEditorViewBy = user._id;
};

// @desc    Send a proof to the author (first round, or another round after the author replied)
// @route   POST /api/articles/:id/proof
// @access  Private/Admin
router.post('/:id/proof', protect, admin, upload.single('proofFile'), async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found' });

    const current = latestProof(article);
    const canStart = article.status === 'accepted'
      || (article.status === 'proofreading' && current && current.status === 'returned');
    if (!canStart) {
      return res.status(400).json({
        success: false,
        message: article.status === 'proofreading'
          ? 'The author has not returned the current proof yet'
          : 'Proofreading can be started once the paper is accepted',
      });
    }

    const rawItems = parseJson(req.body.items, []);
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return res.status(400).json({ success: false, message: 'Add at least one point for the author to correct' });
    }
    if (rawItems.length > MAX_ITEMS) {
      return res.status(400).json({ success: false, message: `At most ${MAX_ITEMS} points per proof` });
    }
    const items = rawItems.map((item) => ({
      field: item && item.field,
      instruction: cleanText(item && item.instruction, 2000),
      requestedBy: item && item.requestedBy === 'reviewer' ? 'reviewer' : 'editor',
    }));
    if (items.some(i => !PROOF_FIELDS.includes(i.field))) {
      return res.status(400).json({ success: false, message: 'Each point must name a valid part of the paper' });
    }
    if (items.some(i => !i.instruction)) {
      return res.status(400).json({ success: false, message: 'Each point needs an instruction for the author' });
    }

    let dueDate;
    if (req.body.dueDate) {
      dueDate = new Date(req.body.dueDate);
      if (Number.isNaN(dueDate.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid due date' });
      }
    }

    const number = (article.proofs || []).length + 1;
    const proofFileUrl = req.file
      ? await saveFile(req.file, `proofs/${article.manuscriptId || article._id}/P${number}`, req)
      : undefined;

    article.proofs.push({
      number,
      message: cleanText(req.body.message, 5000),
      proofFileUrl,
      dueDate,
      items,
      sentBy: req.user._id,
    });
    article.status = 'proofreading';
    markEditorActivity(article, req.user);
    const updated = await article.save();

    const link = `/author/proofreading/${article._id}`;
    await notify([{
      title: 'Final Proofreading Requested',
      message: `${paperLabel(article)}: "${article.title}" is ready for your final proofreading (Proof ${number}).`,
      type: 'important',
      recipient: article.submittedBy,
      createdBy: req.user._id,
      link,
    }]);
    if (article.submittedBy) {
      await emailUser(article.submittedBy,
        `Final proofreading requested: ${paperLabel(article)}`,
        `Your accepted paper "${article.title}" (${paperLabel(article)}) is ready for final proofreading.\n\n`
        + `The editor has listed ${items.length} point(s) to check. Only the parts of the paper named in those points can be changed.\n`
        + (dueDate ? `Please reply by ${dueDate.toDateString()}.\n` : '')
        + `\nOpen the proofreading page: ${frontendUrl()}${link}\n`);
    }

    res.status(201).json(updated);
  } catch (error) {
    if (error instanceof ProofError) return res.status(400).json({ success: false, message: error.message });
    console.error('Send proof error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @desc    Author returns the proof: replies to every point and changes only the allowed parts
// @route   PUT /api/articles/:id/proof
// @access  Private (submitting author, while a proof is awaiting the author)
router.put('/:id/proof', protect, upload.single('manuscript'), async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found' });
    if (!isSubmitter(article, req.user)) {
      return res.status(403).json({ success: false, message: 'Only the submitting author can return this proof' });
    }
    const proof = latestProof(article);
    if (article.status !== 'proofreading' || !proof || proof.status !== 'awaiting_author') {
      return res.status(400).json({ success: false, message: 'There is no proof waiting for your reply' });
    }

    const allowed = new Set(proof.items.map(i => i.field));

    // A reply is required for every point
    const responses = parseJson(req.body.responses, {});
    if (typeof responses !== 'object' || Array.isArray(responses) || responses === null) {
      throw new ProofError('Malformed replies');
    }
    const missing = proof.items.filter(i => !cleanText(responses[i._id.toString()], 5000));
    if (missing.length) {
      return res.status(400).json({ success: false, message: `Please reply to every point (${missing.length} without a reply)` });
    }

    // Only the parts named in the points may change
    const changes = parseJson(req.body.changes, {});
    if (typeof changes !== 'object' || Array.isArray(changes) || changes === null) {
      throw new ProofError('Malformed changes');
    }
    const sentFields = Object.keys(changes);
    const notEditable = sentFields.filter(f => !EDITABLE_FIELDS.includes(f) || !allowed.has(f));
    if (req.file && !allowed.has('manuscript')) notEditable.push('manuscript');
    if (notEditable.length) {
      return res.status(400).json({
        success: false,
        message: `These parts were not requested by the editor and cannot be changed: ${notEditable.map(f => FIELD_LABELS[f] || f).join(', ')}`,
      });
    }
    if (allowed.has('manuscript') && !req.file) {
      return res.status(400).json({ success: false, message: 'Please upload the corrected manuscript file' });
    }

    const recorded = [];
    const record = (field, before, after) => {
      if (!sameValue(before, after)) recorded.push({ field, before, after });
    };

    if ('title' in changes) {
      const title = cleanText(changes.title, 500);
      if (!title) throw new ProofError('The title cannot be empty');
      record('title', article.title, title);
      article.title = title;
    }
    if ('abstract' in changes) {
      const abstract = cleanText(changes.abstract, 10000);
      if (!abstract) throw new ProofError('The abstract cannot be empty');
      record('abstract', article.abstract, abstract);
      article.abstract = abstract;
    }
    if ('keywords' in changes) {
      if (!Array.isArray(changes.keywords)) throw new ProofError('Keywords must be a list');
      const keywords = changes.keywords.map(k => cleanText(k, 100)).filter(Boolean).slice(0, 20);
      if (!keywords.length) throw new ProofError('Add at least one keyword');
      record('keywords', [...article.keywords], keywords);
      article.keywords = keywords;
    }
    if ('authors' in changes) {
      const sent = changes.authors;
      if (!Array.isArray(sent) || sent.length !== article.authors.length) {
        throw new ProofError('Authors cannot be added or removed during proofreading');
      }
      const before = article.authors.map(a => a.toObject());
      const after = before.map((existing, idx) => {
        const next = { ...existing };
        for (const key of AUTHOR_EDITABLE_KEYS) {
          if (sent[idx] && sent[idx][key] !== undefined) next[key] = cleanText(sent[idx][key], 300);
        }
        if (!next.firstName || !next.lastName) throw new ProofError('Every author needs a first and last name');
        return next; // email, order, roles and corresponding flag are kept as they were
      });
      record('authors', before, after);
      article.authors = after;
    }
    if ('funding' in changes) {
      const funding = changes.funding || {};
      const hasFunding = !!funding.hasFunding;
      const funders = hasFunding && Array.isArray(funding.funders)
        ? funding.funders
            .map(f => ({ name: cleanText(f && f.name, 300), grantNumber: cleanText(f && f.grantNumber, 100) }))
            .filter(f => f.name)
            .slice(0, 20)
        : [];
      const before = {
        hasFunding: !!article.hasFunding,
        funders: (article.funders || []).map(f => ({ name: f.name || '', grantNumber: f.grantNumber || '' })),
      };
      record('funding', before, { hasFunding, funders });
      article.hasFunding = hasFunding;
      article.funders = funders;
    }
    if (req.file) {
      const url = await saveFile(req.file, `proofs/${article.manuscriptId || article._id}/P${proof.number}`, req);
      if (!article.originalManuscriptUrl) article.originalManuscriptUrl = article.manuscriptUrl;
      record('manuscript', article.manuscriptUrl || null, url);
      article.manuscriptUrl = url;
      proof.correctedManuscriptUrl = url;
    }

    for (const item of proof.items) {
      item.response = cleanText(responses[item._id.toString()], 5000);
    }
    proof.authorNote = cleanText(req.body.authorNote, 5000);
    proof.changes = recorded;
    proof.status = 'returned';
    proof.returnedAt = new Date();
    const updated = await article.save();

    const admins = await User.find({ role: 'admin' }).select('_id');
    await notify(admins.map(a => ({
      title: 'Proof Returned by Author',
      message: `${paperLabel(article)}: "${article.title}" (Proof ${proof.number}) was returned with ${recorded.length} change(s).`,
      type: 'update',
      recipient: a._id,
      createdBy: req.user._id,
      link: '/admin',
    })));

    res.json(updated);
  } catch (error) {
    if (error instanceof ProofError) return res.status(400).json({ success: false, message: error.message });
    console.error('Return proof error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @desc    Approve the returned proof: the paper goes back to "accepted", ready to publish
// @route   POST /api/articles/:id/proof/approve
// @access  Private/Admin
router.post('/:id/proof/approve', protect, admin, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found' });
    const proof = latestProof(article);
    if (article.status !== 'proofreading' || !proof || proof.status !== 'returned') {
      return res.status(400).json({ success: false, message: 'There is no returned proof to approve' });
    }
    proof.status = 'approved';
    proof.closedBy = req.user._id;
    proof.closedAt = new Date();
    article.status = 'accepted';
    markEditorActivity(article, req.user);
    const updated = await article.save();

    await notify([{
      title: 'Proofreading Approved',
      message: `${paperLabel(article)}: your proofreading corrections for "${article.title}" were approved. The paper is ready for publication.`,
      type: 'info',
      recipient: article.submittedBy,
      createdBy: req.user._id,
      link: `/author/proofreading/${article._id}`,
    }]);
    res.json(updated);
  } catch (error) {
    console.error('Approve proof error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @desc    Cancel the open proof: the paper goes back to "accepted". Changes the author
//          already returned in this round stay in the paper (they are listed in the proof).
// @route   POST /api/articles/:id/proof/cancel
// @access  Private/Admin
router.post('/:id/proof/cancel', protect, admin, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found' });
    const proof = latestProof(article);
    if (article.status !== 'proofreading' || !proof || !['awaiting_author', 'returned'].includes(proof.status)) {
      return res.status(400).json({ success: false, message: 'There is no open proof to cancel' });
    }
    proof.status = 'cancelled';
    proof.closedBy = req.user._id;
    proof.closedAt = new Date();
    article.status = 'accepted';
    markEditorActivity(article, req.user);
    res.json(await article.save());
  } catch (error) {
    console.error('Cancel proof error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
module.exports.FIELD_LABELS = FIELD_LABELS;

const mongoose = require('mongoose');

// Define author subdocument schema
const authorSchema = new mongoose.Schema({
  firstName: { type: String, default: '' },
  lastName: { type: String, default: '' },
  email: { type: String, default: '' },
  orcid: { type: String, default: '' },
  institution: { type: String, default: '' },
  city: { type: String, default: '' },
  country: { type: String, default: '' },
  isCorresponding: { type: Boolean, default: false },
  order: { type: Number, default: 1 },
  // Author classification: first, second, third, fourth, etc.
  authorRole: { type: String, default: '' }, // e.g., "First Author", "Second Author", "Corresponding Author"
}, { _id: false });

// One entry per revised submission (Revision 1, 2, 3, ...)
const revisionSchema = new mongoose.Schema({
  number: { type: Number, required: true },
  manuscriptUrl: { type: String },
  responseLetterUrl: { type: String },
  responseText: { type: String },
  // Editor instructions that requested this revision
  editorComments: { type: String },
  // Reviews of the previous version, archived when the revision was submitted
  previousReviews: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    decision: { type: String },
    comments: { type: String },
    date: { type: Date },
  }],
  submittedAt: { type: Date, default: Date.now },
}, { _id: false });

// Final proofreading (see routes/proofRoutes.js). The editor lists points to fix; each
// point unlocks exactly one part of the paper for the author to change.
const PROOF_FIELDS = ['title', 'abstract', 'keywords', 'authors', 'funding', 'manuscript', 'other'];

const proofItemSchema = new mongoose.Schema({
  field: { type: String, enum: PROOF_FIELDS, required: true },
  instruction: { type: String, required: true },
  requestedBy: { type: String, enum: ['editor', 'reviewer'], default: 'editor' },
  response: { type: String }, // the author's reply to this point
});

const proofChangeSchema = new mongoose.Schema({
  field: { type: String },
  before: { type: mongoose.Schema.Types.Mixed },
  after: { type: mongoose.Schema.Types.Mixed },
}, { _id: false });

const proofSchema = new mongoose.Schema({
  number: { type: Number, required: true },
  status: { type: String, enum: ['awaiting_author', 'returned', 'approved', 'cancelled'], default: 'awaiting_author' },
  message: { type: String },        // note from the editor
  proofFileUrl: { type: String },   // typeset proof for the author to check
  dueDate: { type: Date },
  items: [proofItemSchema],
  authorNote: { type: String },
  correctedManuscriptUrl: { type: String },
  changes: [proofChangeSchema],     // what the author changed, for the editor to check
  sentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  sentAt: { type: Date, default: Date.now },
  returnedAt: { type: Date },
  closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  closedAt: { type: Date },
});

const articleSchema = mongoose.Schema({
  title: {
    type: String,
    required: true,
  },
  abstract: {
    type: String,
    required: true,
  },
  paperType: {
    type: String,
    default: 'regular',
  },
  authors: [authorSchema],
  keywords: [{
    type: String,
  }],
  content: {
    type: String,
    default: '',
  },
  status: {
    type: String,
    enum: ['submitted', 'under_review', 'accepted', 'proofreading', 'published', 'rejected', 'revision_required'],
    default: 'submitted',
  },
  issue: {
    type: String,
  },
  publishedDate: {
    type: Date,
  },
  pdfUrl: {
    type: String,
  },
  manuscriptUrl: {
    type: String,
  },
  coverLetterUrl: {
    type: String,
  },
  coverLetterText: {
    type: String,
  },
  hasFunding: {
    type: Boolean,
    default: false,
  },
  funders: [{
    name: String,
    grantNumber: String,
  }],
  wasConferenceAccepted: {
    type: Boolean,
    default: false,
  },
  conferenceName: {
    type: String,
  },
  suggestedReviewers: [{
    name: String,
    email: String,
    phone: String,
    designation: String,
    department: String,
    college: String,
    university: String,
    institution: String, // Affiliation
    expertise: String,
    country: String,
  }],
  opposedReviewers: [{
    name: String,
    email: String,
    institution: String,
  }],
  reviewerComments: {
    type: String,
  },
  doi: {
    type: String,
  },
  articleNumber: {
    type: Number,
  },
  submittedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  reviewers: [{
      user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      status: { type: String, enum: ['invited', 'accepted', 'declined', 'completed', 'under_review', 'rejected', 'revision_required'], default: 'invited' },
      comments: { type: String },
      decision: { type: String },
      date: { type: Date, default: Date.now }
  }],
  manuscriptId: {
    type: String,
    unique: true,
    sparse: true, // Allow nulls initially during migration
  },
  // 0 = original submission; 1, 2, 3... = Revision 1, 2, 3...
  revisionNumber: {
    type: Number,
    default: 0,
  },
  // manuscriptUrl always points at the latest version; the original is kept here
  originalManuscriptUrl: {
    type: String,
  },
  revisions: [revisionSchema],
  proofs: [proofSchema],
  // Editor attention tracking (see utils/staleArticles.js)
  lastEditorViewAt: { type: Date },
  lastEditorViewBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  // When admins were last reminded that this paper is waiting
  staleNotifiedAt: { type: Date },
}, {
  timestamps: true,
});

// Generate unique Manuscript ID before saving
articleSchema.pre('save', async function() {
  if (!this.manuscriptId) {
    const year = new Date().getFullYear();
    const count = await mongoose.model('Article').countDocuments({
        createdAt: {
            $gte: new Date(year, 0, 1),
            $lt: new Date(year + 1, 0, 1)
        }
    });
    // Format: AJSE-2025-0001
    this.manuscriptId = `AJSE-${year}-${(count + 1).toString().padStart(4, '0')}`;
    
    // Check for collisions just in case (though highly unlikely with sequential count in same year)
    let collision = await mongoose.model('Article').findOne({ manuscriptId: this.manuscriptId });
    while (collision) {
        const randomSuffix = Math.floor(1000 + Math.random() * 9000);
        this.manuscriptId = `AJSE-${year}-${(count + 1).toString().padStart(4, '0')}-${randomSuffix}`;
        collision = await mongoose.model('Article').findOne({ manuscriptId: this.manuscriptId });
    }
  }
});

// Indexes for performance
articleSchema.index({ status: 1 });
articleSchema.index({ issue: 1 });
articleSchema.index({ submittedBy: 1 });


const Article = mongoose.model('Article', articleSchema);

module.exports = Article;
module.exports.PROOF_FIELDS = PROOF_FIELDS;


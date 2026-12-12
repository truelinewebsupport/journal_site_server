// Multer settings for manuscript-type uploads (PDF, DOC, DOCX), kept in memory and then
// written to server storage with utils/storage.js. Shared by the article and proof routes.
const multer = require('multer');
const path = require('path');

function checkFileType(file, cb) {
  const filetypes = /pdf|doc|docx/;
  // Check extension
  const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
  // Check mimetype
  const allowedMimes = [
      'application/pdf',
      'application/msword', // .doc
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
      'application/octet-stream', // sometimes sent by browsers
      'application/zip', // docx is invalidly detected as zip sometimes
      'application/x-zip-compressed'
  ];
  const mimetype = allowedMimes.includes(file.mimetype);

  if (extname && mimetype) {
    return cb(null, true);
  } else {
    console.log('File upload rejected. Mime:', file.mimetype, 'Ext:', path.extname(file.originalname));
    cb('Error: Information files only (PDF, DOC, DOCX)!');
  }
}

const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    checkFileType(file, cb);
  },
});

module.exports = documentUpload;

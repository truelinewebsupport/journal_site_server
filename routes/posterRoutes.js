const express = require('express');
const router = express.Router();
const Poster = require('../models/Poster');
const { protect, admin } = require('../middleware/authMiddleware');
const multer = require('multer');
const path = require('path');
const { saveFile } = require('../utils/storage');

const storage = multer.memoryStorage();
// Posters are shown on the site, so only accept images
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const okExt = /\.(png|jpe?g|gif|webp)$/i.test(path.extname(file.originalname));
    const okMime = /^image\/(png|jpeg|gif|webp)$/.test(file.mimetype);
    if (okExt && okMime) return cb(null, true);
    cb(new Error('Poster must be an image (PNG, JPG, GIF or WebP)'));
  },
});




// @desc    Upload a new poster
// @route   POST /api/posters
// @access  Private/Admin
router.post('/', protect, admin, upload.single('poster'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }

    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 7); // Set to expire in 7 days

    const publicUrl = await saveFile(req.file, 'posters', req);

    // Only one poster at a time: replace the old one once the new file is saved
    await Poster.deleteMany({});

    const poster = await Poster.create({
      imageUrl: publicUrl,
      expiresAt: expiryDate,
      uploadedBy: req.user._id,
    });


    res.status(201).json(poster);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// @desc    Get active poster
// @route   GET /api/posters/active
// @access  Public
router.get('/active', async (req, res) => {
  try {
    const poster = await Poster.findOne({
      isActive: true,
      expiresAt: { $gt: new Date() }
    });

    if (!poster) {
      return res.json(null);
    }

    res.json(poster);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// @desc    Remove current poster
// @route   DELETE /api/posters/active
// @access  Private/Admin
router.delete('/active', protect, admin, async (req, res) => {
  try {
    await Poster.deleteMany({});
    res.json({ message: 'Poster removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;

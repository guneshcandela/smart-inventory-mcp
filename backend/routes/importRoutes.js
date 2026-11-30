const express = require('express');
const { handleUpload, importExcel, downloadSample } = require('../controllers/importController');
const { protect, adminOnly } = require('../middleware/authMiddleware');

const router = express.Router();

// Admin-only Excel (.xlsx/.xls/.csv) bulk ingestion -> MongoDB upsert
router.post('/excel', protect, adminOnly, handleUpload, importExcel);

// Admin-only download of a ready-to-fill template
router.get('/sample', protect, adminOnly, downloadSample);

module.exports = router;

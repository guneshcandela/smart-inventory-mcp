const express = require('express');
const {
  listDevices,
  getDevice,
  lookupDevice,
  getCategories,
  updateStock,
  updateStockByIdentifier,
  getActivity,
  getSummary,
} = require('../controllers/kioskController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// Every kiosk/dashboard route requires a logged-in admin or employee.
router.use(protect);

router.get('/summary', getSummary);
router.get('/categories', getCategories);
router.get('/activity', getActivity);
router.get('/lookup', lookupDevice);
router.get('/devices', listDevices);
router.get('/devices/:id', getDevice);
router.patch('/devices/:id/stock', updateStock);
router.post('/stock/by-identifier', updateStockByIdentifier);

module.exports = router;

const express = require('express');
const { getStock, searchDevices, getDeviceDetails, getLowStock, getSummary, getCatalog } = require('../controllers/mcpApiController');
const { getProcurement, getStockValue, getOrders, getDataIssues, getTrends } = require('../controllers/insightsController');
const { getMovements } = require('../controllers/kioskController');
const { mcpTokenGuard } = require('../middleware/authMiddleware');

const router = express.Router();

// Read-only API for the FastMCP server. Requires x-mcp-token and rejects non-GET methods.
router.use(mcpTokenGuard);

router.get('/stock', getStock);
router.get('/devices', searchDevices);
router.get('/devices/:identifier', getDeviceDetails);
router.get('/low-stock', getLowStock);
router.get('/summary', getSummary);
router.get('/catalog', getCatalog);
router.get('/movements', getMovements); // take-out register: who took what, for which order / reason

// Analysis over the stock-planning sheet (shortages, cost, value, order reconciliation, data quality)
router.get('/insights/procurement', getProcurement);
router.get('/insights/stock-value', getStockValue);
router.get('/insights/orders', getOrders);
router.get('/insights/data-issues', getDataIssues);
router.get('/insights/trends', getTrends);

module.exports = router;

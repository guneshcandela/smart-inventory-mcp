const express = require('express');
const { getSummary, getActivity, getMovements } = require('../controllers/kioskController');
const { getLowStock } = require('../controllers/mcpApiController');
const { getStockValue, getProcurement } = require('../controllers/insightsController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// Engineer portal dashboard: READ-ONLY views for any logged-in admin or employee (JWT).
// Same data the MCP tools use, so the dashboard and Claude's answers always agree.
router.use(protect);
router.use((req, res, next) => (req.method === 'GET' ? next() : res.status(405).json({ message: 'Dashboard API is read-only' })));

router.get('/summary', getSummary); //            KPIs, by category / status, recent movements
router.get('/stock-value', getStockValue); //     value USD/INR by category or supplier (?groupBy=supplier)
router.get('/reorder', getLowStock); //           what to order: suggested qty, supplier, cost, arrival
router.get('/procurement', getProcurement); //    shortages vs upcoming orders, approved purchases
router.get('/activity', getActivity); //          latest stock movements
router.get('/movements', getMovements); //        take-out register: by order, by item, by person (?days=&order=&person=)

module.exports = router;

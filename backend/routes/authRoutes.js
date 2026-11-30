const express = require('express');
const rateLimit = require('express-rate-limit');
const { login, register, me } = require('../controllers/authController');
const { protect, optionalAuth } = require('../middleware/authMiddleware');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_RATE_LIMIT || 50),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Please wait a few minutes and try again.' },
});

router.post('/login', loginLimiter, login);
router.post('/register', loginLimiter, optionalAuth, register);
router.get('/me', protect, me);

module.exports = router;

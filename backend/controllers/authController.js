const User = require('../models/User');
const { signToken } = require('../middleware/authMiddleware');

const EMAIL_RX = /^\S+@\S+\.\S+$/;

function demoAccounts() {
  return [
    {
      name: 'Inventory Admin',
      email: (process.env.SEED_ADMIN_EMAIL || 'admin@company.com').toLowerCase(),
      password: process.env.SEED_ADMIN_PASSWORD || 'Admin@123',
      role: 'admin',
    },
    {
      name: 'Demo Employee',
      email: (process.env.SEED_USER_EMAIL || 'employee@company.com').toLowerCase(),
      password: process.env.SEED_USER_PASSWORD || 'User@123',
      role: 'user',
    },
  ];
}

/** Creates the admin and employee demo accounts on first boot (idempotent). */
async function seedDefaultUsers() {
  for (const account of demoAccounts()) {
    const exists = await User.exists({ email: account.email });
    if (!exists) {
      await User.create(account);
      console.log(`[seed] Created ${account.role} account: ${account.email}`);
    }
  }
}

function authResponse(user) {
  return {
    token: signToken(user),
    expiresIn: process.env.JWT_EXPIRES_IN || '12h',
    user: user.toSafeJSON(),
  };
}

/** POST /api/auth/login  { email, password } */
async function login(req, res) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }

  const user = await User.findOne({ email }).select('+password');
  if (!user || !(await user.comparePassword(password))) {
    return res.status(401).json({ message: 'Invalid email or password' });
  }

  user.lastLoginAt = new Date();
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: user.lastLoginAt } });
  return res.json(authResponse(user));
}

/**
 * POST /api/auth/register  { name, email, password, role? }
 * - An authenticated admin may create admin or user accounts.
 * - Anyone else may self-register a `user` account unless ALLOW_SELF_REGISTER=false.
 */
async function register(req, res) {
  const isAdmin = req.user?.role === 'admin';
  if (!isAdmin && String(process.env.ALLOW_SELF_REGISTER).toLowerCase() === 'false') {
    return res.status(403).json({ message: 'Self-registration is disabled. Ask an admin to create your account.' });
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const requestedRole = req.body?.role;

  if (!name || !email || !password) {
    return res.status(400).json({ message: 'Name, email and password are required' });
  }
  if (!EMAIL_RX.test(email)) return res.status(400).json({ message: 'Please provide a valid email address' });
  if (password.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters' });

  const role = isAdmin && User.ROLES.includes(requestedRole) ? requestedRole : 'user';

  if (await User.exists({ email })) {
    return res.status(409).json({ message: 'An account with this email already exists' });
  }

  const user = await User.create({ name, email, password, role });

  if (isAdmin) {
    return res.status(201).json({ message: `Created ${role} account`, user: user.toSafeJSON() });
  }
  return res.status(201).json(authResponse(user));
}

/** GET /api/auth/me */
async function me(req, res) {
  return res.json({ user: req.user.toSafeJSON() });
}

module.exports = { login, register, me, seedDefaultUsers };

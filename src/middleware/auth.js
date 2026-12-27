import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getDb, oid } from '../config/db.js';
import { ApiError, asyncHandler } from '../utils/http.js';

// Reused/improved from the original project JWT middleware:
// JWKS verification against BetterAuth (web) — signed tokens only, never decode-only.
const JWKS = () => createRemoteJWKSet(new URL(`${process.env.CLIENT_URL || 'http://localhost:3000'}/api/auth/jwks`));

async function loadUser(sub) {
  const d = await getDb();
  const users = d.collection('user'); // BetterAuth user collection
  const id = oid(sub);
  return (id && await users.findOne({ _id: id })) || await users.findOne({ id: sub }) || await users.findOne({ _id: sub });
}

export const verifyToken = asyncHandler(async (req, res, next) => {
  const raw = req.headers.authorization || '';
  const token = raw.startsWith('Bearer ') ? raw.slice(7) : null;
  if (!token) throw new ApiError(401, 'Unauthorized: missing token');
  let payload;
  try { ({ payload } = await jwtVerify(token, JWKS())); }
  catch { throw new ApiError(401, 'Unauthorized: invalid or expired token'); }
  const sub = payload.sub || payload.id;
  if (!sub) throw new ApiError(401, 'Unauthorized: invalid token subject');
  const user = await loadUser(sub);
  if (!user) throw new ApiError(401, 'Unauthorized: user not found');
  if (user.isBanned) throw new ApiError(403, 'This account has been banned');
  req.userId = String(user._id);
  req.user = { ...user, _id: req.userId, role: user.role || 'user' };
  next();
});

export const optionalAuth = asyncHandler(async (req, res, next) => {
  if (!req.headers.authorization) return next();
  try { await verifyToken(req, res, () => {}); } catch { /* treat as guest */ }
  next();
});

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return next(new ApiError(401, 'Unauthorized'));
  if (!roles.includes(req.user.role)) return next(new ApiError(403, `Access denied: requires role ${roles.join(' or ')}`));
  next();
};
export const requireAdmin = requireRole('admin');
export const requireSellerApproved = asyncHandler(async (req, res, next) => {
  if (!req.user) throw new ApiError(401, 'Unauthorized');
  if (req.user.role !== 'seller' || req.user.sellerStatus !== 'approved')
    throw new ApiError(403, 'Only approved sellers can perform this action');
  next();
});
export const requireUser = requireRole('user', 'seller', 'admin');

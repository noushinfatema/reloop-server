export const ok = (res, data = {}, status = 200, message = 'OK') =>
  res.status(status).json({ success: true, message, data });
export const fail = (res, status, message, extra = {}) =>
  res.status(status).json({ success: false, message, ...extra });
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export function errorHandler(err, req, res, next) {
  if (err instanceof ApiError) return fail(res, err.status, err.message);
  if (err?.code === 11000) return fail(res, 409, 'Duplicate record already exists');
  console.error(err);
  return fail(res, err.status || 500, err.message || 'Internal server error');
}
export const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function pagination(req, defLimit = 12) {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || defLimit));
  return { page, limit, skip: (page - 1) * limit };
}
export function pageMeta(total, page, limit) {
  return { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}
// tiny in-memory rate limiter (no extra dependency)
export function rateLimit(max = 30, windowMs = 60000) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip + '|' + req.baseUrl + req.path;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    arr.push(now); hits.set(key, arr);
    if (arr.length > max) return fail(res, 429, 'Too many requests, please try again shortly');
    next();
  };
}
export const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));

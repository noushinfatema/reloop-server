import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin } from '../../middleware/auth.js';
import { notify } from '../../services/notifications.js';
import { ok, ApiError, asyncHandler, pagination, pageMeta } from '../../utils/http.js';

const r = Router();
async function enrich(d, orders) {
  const lIds = [...new Set(orders.map(o => String(o.listingId)))].map(oid).filter(Boolean);
  const uIds = [...new Set(orders.flatMap(o => [String(o.buyerId), String(o.sellerId)]))].map(oid).filter(Boolean);
  const [listings, users] = await Promise.all([
    d.collection('listings').find({ _id: { $in: lIds } }).toArray(),
    d.collection('user').find({ _id: { $in: uIds } }).toArray(),
  ]);
  const lm = Object.fromEntries(listings.map(x => [String(x._id), x]));
  const um = Object.fromEntries(users.map(x => [String(x._id), x]));
  const pub = (id) => { const u = um[id]; return u ? { _id: id, name: u.name, email: u.email, image: u.image || '' } : null; };
  return orders.map(o => ({
    ...o, _id: String(o._id), buyerId: String(o.buyerId), sellerId: String(o.sellerId), listingId: String(o.listingId),
    listing: lm[String(o.listingId)] ? { ...lm[String(o.listingId)], _id: String(lm[String(o.listingId)]._id) } : null,
    buyer: pub(String(o.buyerId)), seller: pub(String(o.sellerId)),
  }));
}
const TRANSITIONS = {
  buyer: { delivered: ['shipped'], cancelled: ['pending'] },
  seller: { shipped: ['confirmed'], delivered: ['shipped'], cancelled: ['pending'] },
  admin: { refunded: ['confirmed', 'shipped', 'delivered'], cancelled: ['pending', 'confirmed'] },
};

r.get('/', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = {};
  if (req.user.role === 'admin') { /* all */ }
  else if (req.query.as === 'seller' || req.query.as === 'sales') filter.sellerId = oid(req.userId);
  else filter.buyerId = oid(req.userId);
  if (req.query.status) filter.status = req.query.status;
  if (req.query.paymentStatus) filter.paymentStatus = req.query.paymentStatus;
  if (req.query.search) {
    const rx = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const byId = oid(req.query.search);
    filter.$or = [{ _id: byId || undefined }, { shippingAddress: rx }];
    if (!byId) delete filter.$or[0];
  }
  const total = await d.collection('orders').countDocuments(filter);
  const rows = await d.collection('orders').find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  ok(res, { orders: await enrich(d, rows), ...pageMeta(total, page, limit) });
}));

r.get('/admin/all', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.paymentStatus) filter.paymentStatus = req.query.paymentStatus;
  const total = await d.collection('orders').countDocuments(filter);
  const rows = await d.collection('orders').find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  ok(res, { orders: await enrich(d, rows), ...pageMeta(total, page, limit) });
}));

r.get('/:id', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(req.params.id) });
  if (!order) throw new ApiError(404, 'Order not found');
  const allowed = req.user.role === 'admin' || String(order.buyerId) === req.userId || String(order.sellerId) === req.userId;
  if (!allowed) throw new ApiError(403, 'Not your order');
  const [one] = await enrich(d, [order]);
  const payment = await d.collection('payments').findOne({ orderId: order._id });
  const review = await d.collection('reviews').findOne({ orderId: order._id });
  ok(res, { order: one, payment: payment && { ...payment, _id: String(payment._id), orderId: String(payment.orderId) }, review: review && { ...review, _id: String(review._id) } });
}));

r.patch('/:id/status', verifyToken, asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!['pending','confirmed','shipped','delivered','cancelled','refunded'].includes(status)) throw new ApiError(400, 'Invalid status');
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(req.params.id) });
  if (!order) throw new ApiError(404, 'Order not found');
  const roleKey = req.user.role === 'admin' ? 'admin' : String(order.buyerId) === req.userId ? 'buyer' : String(order.sellerId) === req.userId ? 'seller' : null;
  if (!roleKey) throw new ApiError(403, 'Not your order');
  const allowedFrom = TRANSITIONS[roleKey][status];
  if (!allowedFrom || !allowedFrom.includes(order.status)) throw new ApiError(409, `Cannot move order from ${order.status} to ${status}`);
  const upd = { status, updatedAt: new Date() };
  if (status === 'refunded') upd.paymentStatus = 'refunded';
  if (status === 'cancelled' && order.paymentStatus === 'paid') throw new ApiError(409, 'Paid orders cannot be cancelled here; contact admin for refund');
  await d.collection('orders').updateOne({ _id: order._id }, { $set: upd });
  if (status === 'refunded') await d.collection('payments').updateOne({ orderId: order._id }, { $set: { status: 'refunded' } });
  const other = roleKey === 'buyer' ? order.sellerId : order.buyerId;
  await notify(other, 'order_status', 'Order status updated', `Order status is now "${status}".`, roleKey === 'seller' ? '/dashboard/user/orders' : '/dashboard/seller/sales');
  ok(res, { message: `Order marked ${status}`, status });
}));

export default r;

import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin } from '../../middleware/auth.js';
import { ok, ApiError, asyncHandler } from '../../utils/http.js';
const r = Router();

r.post('/', verifyToken, asyncHandler(async (req, res) => {
  const { orderId, rating, comment } = req.body;
  if (!orderId) throw new ApiError(400, 'orderId is required');
  const ratingN = Number(rating);
  if (!Number.isInteger(ratingN) || ratingN < 1 || ratingN > 5) throw new ApiError(400, 'Rating must be an integer between 1 and 5');
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(orderId) });
  if (!order) throw new ApiError(404, 'Order not found');
  if (String(order.buyerId) !== req.userId) throw new ApiError(403, 'Only the buyer of a delivered order can review it');
  if (order.status !== 'delivered') throw new ApiError(409, 'You can review only after delivery');
  if (await d.collection('reviews').findOne({ orderId: order._id })) throw new ApiError(409, 'This order has already been reviewed');
  const doc = { orderId: order._id, reviewerId: oid(req.userId), sellerId: order.sellerId, listingId: order.listingId, rating: ratingN, comment: String(comment || '').slice(0, 1000), createdAt: new Date() };
  try { await d.collection('reviews').insertOne(doc); }
  catch (e) { if (e.code === 11000) throw new ApiError(409, 'This order has already been reviewed'); throw e; }
  ok(res, { ...doc, _id: String(doc._id || '') }, 201, 'Review submitted');
}));
r.get('/mine', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const rows = await d.collection('reviews').find({ reviewerId: oid(req.userId) }).sort({ createdAt: -1 }).toArray();
  const lIds = [...new Set(rows.map(x => String(x.listingId)))].map(oid);
  const listings = await d.collection('listings').find({ _id: { $in: lIds } }).toArray();
  const lm = Object.fromEntries(listings.map(x => [String(x._id), x]));
  ok(res, rows.map(x => ({ ...x, _id: String(x._id), listing: lm[String(x.listingId)] || null })));
}));
r.delete('/:id', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const out = await d.collection('reviews').deleteOne({ _id: oid(req.params.id) });
  if (!out.deletedCount) throw new ApiError(404, 'Review not found');
  ok(res, {}, 200, 'Review removed');
}));
r.get('/admin/all', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const rows = await d.collection('reviews').find({}).sort({ createdAt: -1 }).limit(100).toArray();
  ok(res, rows.map(x => ({ ...x, _id: String(x._id) })));
}));
export default r;

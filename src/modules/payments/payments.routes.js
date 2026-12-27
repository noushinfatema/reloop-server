import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken } from '../../middleware/auth.js';
import { createCheckoutSession, verifySession, getStripe } from '../../services/payments.js';
import { ok, ApiError, asyncHandler, rateLimit } from '../../utils/http.js';

const r = Router();

// Dynamic pricing: price/seller/email all come from DB + authenticated user, never the client.
r.post('/create-checkout', verifyToken, rateLimit(10, 60000), asyncHandler(async (req, res) => {
  const { listingId, shippingAddress } = req.body;
  if (!listingId) throw new ApiError(400, 'listingId is required');
  if (!shippingAddress?.trim()) throw new ApiError(400, 'Shipping address is required');
  const d = await getDb();
  const listing = await d.collection('listings').findOne({ _id: oid(listingId) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  if (!['approved', 'active'].includes(listing.status)) throw new ApiError(409, 'Listing is not available for purchase');
  if (String(listing.sellerId) === req.userId) throw new ApiError(400, 'You cannot buy your own listing');
  // reuse an existing unpaid pending order for this buyer+listing instead of duplicating
  let order = await d.collection('orders').findOne({ buyerId: oid(req.userId), listingId: listing._id, paymentStatus: 'unpaid', status: 'pending' });
  if (!order) {
    const doc = {
      buyerId: oid(req.userId), sellerId: listing.sellerId, listingId: listing._id,
      amount: Number(listing.price), status: 'pending', paymentStatus: 'unpaid',
      shippingAddress: String(shippingAddress).slice(0, 500), createdAt: new Date(), updatedAt: new Date(),
    };
    const out = await d.collection('orders').insertOne(doc);
    order = { ...doc, _id: out.insertedId };
    await d.collection('payments').insertOne({
      orderId: order._id, buyerId: oid(req.userId), sellerId: listing.sellerId, listingId: listing._id,
      transactionId: null, stripeSessionId: null, amount: order.amount, method: 'stripe',
      status: 'pending', gatewayResponse: {}, createdAt: new Date(),
    });
  }
  const session = await createCheckoutSession({ order, listing, user: req.user });
  await d.collection('payments').updateOne({ orderId: order._id }, { $set: { stripeSessionId: session.id } });
  await d.collection('orders').updateOne({ _id: order._id }, { $set: { stripeSessionId: session.id, updatedAt: new Date() } });
  ok(res, { url: session.url, sessionId: session.id, orderId: String(order._id) }, 201, 'Checkout session created');
}));

// Retry payment for an existing eligible unpaid order (no duplicate order).
r.post('/retry/:orderId', verifyToken, rateLimit(10, 60000), asyncHandler(async (req, res) => {
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(req.params.orderId) });
  if (!order) throw new ApiError(404, 'Order not found');
  if (String(order.buyerId) !== req.userId) throw new ApiError(403, 'Not your order');
  if (order.paymentStatus === 'paid') throw new ApiError(409, 'Order already paid');
  if (order.paymentStatus !== 'unpaid') throw new ApiError(409, 'Order is not eligible for payment retry');
  const listing = await d.collection('listings').findOne({ _id: order.listingId });
  if (!listing) throw new ApiError(404, 'Listing not found');
  const session = await createCheckoutSession({ order, listing, user: req.user });
  await d.collection('payments').updateOne({ orderId: order._id }, { $set: { stripeSessionId: session.id, status: 'pending' } });
  ok(res, { url: session.url, sessionId: session.id, orderId: String(order._id) });
}));

// Backend verification after Stripe redirect (no webhook). Idempotent & retry-safe.
r.post('/verify', verifyToken, rateLimit(20, 60000), asyncHandler(async (req, res) => {
  const { sessionId } = req.body;
  if (!sessionId) throw new ApiError(400, 'sessionId is required');
  const result = await verifySession(sessionId, req.userId);
  if (result.unpaid) return ok(res, { paid: false, sessionStatus: result.sessionStatus, orderId: String(result.order._id) }, 200, 'Payment not completed yet — you can retry checking');
  return ok(res, { paid: true, alreadyProcessed: result.alreadyProcessed, orderId: String(result.order._id) });
}));

// Poll/sync a pending payment's real status from Stripe.
r.get('/status/:orderId', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(req.params.orderId) });
  if (!order) throw new ApiError(404, 'Order not found');
  if (String(order.buyerId) !== req.userId && String(order.sellerId) !== req.userId && req.user.role !== 'admin')
    throw new ApiError(403, 'Not your order');
  const payment = await d.collection('payments').findOne({ orderId: order._id });
  if (payment?.status === 'pending' && payment.stripeSessionId && String(order.buyerId) === req.userId) {
    try { await verifySession(payment.stripeSessionId, req.userId); } catch { /* keep pending, retryable */ }
  }
  const freshOrder = await d.collection('orders').findOne({ _id: order._id });
  const freshPay = await d.collection('payments').findOne({ orderId: order._id });
  ok(res, { order: { ...freshOrder, _id: String(freshOrder._id) }, payment: freshPay && { ...freshPay, _id: String(freshPay._id), orderId: String(freshPay.orderId) } });
}));
export default r;

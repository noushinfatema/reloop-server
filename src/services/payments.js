import Stripe from 'stripe';
import { getDb, oid } from '../config/db.js';
import { notify } from './notifications.js';
import { ApiError } from '../utils/http.js';

// NO webhook is used (per requirements). Payment is verified server-side by
// re-retrieving the Checkout Session from Stripe after the buyer returns.
export function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) throw new ApiError(503, 'Stripe is not configured on the server (STRIPE_SECRET_KEY missing)');
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}
export const cents = (amount) => Math.round(Number(amount) * 100);
export const currency = () => (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
const CLIENT = () => process.env.CLIENT_URL || 'http://localhost:3000';

// items: [{ order, listing }] — one item for Buy Now, many for cart checkout.
// Amount/title always derived from DB records, never from the client.
export async function createCheckoutSession({ items, user }) {
  const stripe = getStripe();
  const total = items.reduce((s, i) => s + Number(i.order.amount), 0);
  const amountCents = cents(total);
  const fixedPrice = process.env.STRIPE_PRICE_ID;
  const fixedAmount = process.env.STRIPE_FIXED_PRICE_AMOUNT ? cents(process.env.STRIPE_FIXED_PRICE_AMOUNT) : null;
  const useFixed = items.length === 1 && fixedPrice && fixedAmount !== null && fixedAmount === amountCents;
  const title = items.length === 1 ? String(items[0].listing.title) : `ReLoop cart (${items.length} items)`;
  const lineItem = useFixed
    ? { price: fixedPrice, quantity: 1 }
    : {
        price_data: {
          currency: currency(), unit_amount: amountCents,
          product_data: { name: title.slice(0, 120), description: items.length === 1 ? String(items[0].listing.description || '').slice(0, 300) : 'Community marketplace order(s) — ReLoop' },
        }, quantity: 1,
      };
  const orderIds = items.map(i => String(i.order._id));
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    line_items: [lineItem],
    customer_email: user.email || undefined,
    client_reference_id: orderIds[0],
    metadata: {
      orderId: orderIds[0],
      orderIds: orderIds.join(',').slice(0, 480),
      listingId: String(items[0].listing._id),
      listingIds: items.map(i => String(i.listing._id)).join(',').slice(0, 480),
      buyerId: String(user._id), sellerId: String(items[0].listing.sellerId),
      buyerEmail: user.email || '', productTitle: title.slice(0, 90),
      amount: String(total), currency: currency(),
    },
    success_url: `${CLIENT()}/payment-success?session_id={CHECKOUT_SESSION_ID}&orderId=${orderIds[0]}`,
    cancel_url: `${CLIENT()}/payment-cancel?orderId=${orderIds[0]}`,
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  return session;
}

// Idempotent verification: re-fetch session from Stripe, validate, conditional-update.
// Handles both single Buy-Now orders and multi-order cart sessions.
export async function verifySession(sessionId, expectedBuyerId) {
  const stripe = getStripe();
  let session;
  try { session = await stripe.checkout.sessions.retrieve(sessionId); }
  catch (e) { throw new ApiError(400, `Invalid Stripe session: ${e.message}`); }
  const rawIds = session.metadata?.orderIds || session.metadata?.orderId || session.client_reference_id;
  if (!rawIds) throw new ApiError(400, 'Session is missing order reference');
  const orderIds = rawIds.split(',').map(s => s.trim()).filter(Boolean);
  const d = await getDb();
  const orders = [];
  for (const id of orderIds) {
    const o = await d.collection('orders').findOne({ _id: oid(id) });
    if (!o) throw new ApiError(404, 'Order not found');
    if (expectedBuyerId && String(o.buyerId) !== String(expectedBuyerId))
      throw new ApiError(403, 'Session does not belong to this buyer');
    if (session.metadata?.buyerId && String(session.metadata.buyerId) !== String(o.buyerId))
      throw new ApiError(400, 'Buyer mismatch in Stripe metadata');
    orders.push(o);
  }
  const totalCents = orders.reduce((s, o) => s + cents(o.amount), 0);
  const allPaid = await Promise.all(orders.map(o => d.collection('payments').findOne({ orderId: o._id })));
  if (orders.length && allPaid.every(p => p?.status === 'paid'))
    return { alreadyProcessed: true, order: orders[0], orders, payment: allPaid[0] };

  const isPaid = session.payment_status === 'paid' && session.status === 'complete';
  if (!isPaid) {
    // Keep retryable state; do NOT falsely mark failed/paid on transient states.
    for (const o of orders) {
      await d.collection('payments').updateOne({ orderId: o._id, status: 'pending' },
        { $set: { gatewayResponse: { sessionStatus: session.status, paymentStatus: session.payment_status, checkedAt: new Date() } } });
    }
    return { alreadyProcessed: false, unpaid: true, order: orders[0], orders, sessionStatus: session.status };
  }
  if (session.amount_total !== totalCents) throw new ApiError(400, 'Amount mismatch with Stripe session');
  if ((session.currency || '').toLowerCase() !== currency()) throw new ApiError(400, 'Currency mismatch with Stripe session');

  const firstPayment = await settleOrders(d, orders, session);
  return { alreadyProcessed: false, order: { ...orders[0], paymentStatus: 'paid', status: 'confirmed' }, orders, payment: firstPayment };
}

async function settleOrders(d, orders, session) {
  let firstPayment = null;
  for (const order of orders) {
    const listing = await d.collection('listings').findOne({ _id: order.listingId });
    const paid = await d.collection('payments').findOneAndUpdate(
      { orderId: order._id, status: { $ne: 'paid' } },
      { $set: { status: 'paid', transactionId: `${session.payment_intent || session.id}:${String(order._id).slice(-6)}`, stripeSessionId: session.id, gatewayResponse: { sessionId: session.id, paymentIntent: session.payment_intent || null, paymentStatus: session.payment_status }, paidAt: new Date() } },
      { returnDocument: 'after' });
    const paymentDoc = paid?.value || paid;
    if (!paymentDoc || paymentDoc.status !== 'paid') {
      const existing = await d.collection('payments').findOne({ orderId: order._id });
      if (existing?.status !== 'paid') throw new ApiError(409, 'A payment is being processed or already handled');
      continue;
    }
    if (!firstPayment) firstPayment = paymentDoc;
    await d.collection('orders').updateOne({ _id: order._id },
      { $set: { paymentStatus: 'paid', status: 'confirmed', updatedAt: new Date() } });
    if (listing) await d.collection('listings').updateOne({ _id: listing._id }, { $set: { status: 'sold', updatedAt: new Date() } });
    await d.collection('user').updateOne({ _id: order.buyerId }, { $pull: { cart: order.listingId } });
    await notify(order.sellerId, 'new_order', 'New order received', `Payment confirmed for "${listing?.title || 'your listing'}". Please ship soon.`, '/dashboard/seller/sales');
  }
  await notify(orders[0].buyerId, 'payment_success', 'Payment successful', orders.length > 1 ? `Your payment for ${orders.length} items was verified. The sellers will ship soon.` : 'Your payment was verified. The seller will ship your item soon.', '/dashboard/user/orders');
  return firstPayment;
}

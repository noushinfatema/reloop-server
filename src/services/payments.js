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
export const currency = () => (process.env.STRIPE_CURRENCY || 'usd').toLowerCase();
const CLIENT = () => process.env.CLIENT_URL || 'http://localhost:3000';

export async function createCheckoutSession({ order, listing, user }) {
  const stripe = getStripe();
  const amountCents = cents(order.amount);
  const fixedPrice = process.env.STRIPE_PRICE_ID;
  const fixedAmount = process.env.STRIPE_FIXED_PRICE_AMOUNT ? cents(process.env.STRIPE_FIXED_PRICE_AMOUNT) : null;
  const useFixed = fixedPrice && fixedAmount !== null && fixedAmount === amountCents;
  const lineItem = useFixed
    ? { price: fixedPrice, quantity: 1 }
    : {
        price_data: {
          currency: currency(), unit_amount: amountCents,
          product_data: { name: String(listing.title).slice(0, 120), description: String(listing.description || '').slice(0, 300) },
        }, quantity: 1,
      };
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    line_items: [lineItem],
    customer_email: user.email || undefined,
    client_reference_id: String(order._id),
    metadata: {
      orderId: String(order._id), listingId: String(listing._id),
      buyerId: String(user._id), sellerId: String(listing.sellerId),
      buyerEmail: user.email || '', productTitle: String(listing.title).slice(0, 90),
      amount: String(order.amount), currency: currency(),
    },
    success_url: `${CLIENT()}/payment-success?session_id={CHECKOUT_SESSION_ID}&orderId=${order._id}`,
    cancel_url: `${CLIENT()}/payment-cancel?orderId=${order._id}`,
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  return session;
}

// Idempotent verification: re-fetch session from Stripe, validate, conditional-update.
export async function verifySession(sessionId, expectedBuyerId) {
  const stripe = getStripe();
  let session;
  try { session = await stripe.checkout.sessions.retrieve(sessionId); }
  catch (e) { throw new ApiError(400, `Invalid Stripe session: ${e.message}`); }
  const orderId = session.metadata?.orderId || session.client_reference_id;
  if (!orderId) throw new ApiError(400, 'Session is missing order reference');
  const d = await getDb();
  const order = await d.collection('orders').findOne({ _id: oid(orderId) });
  if (!order) throw new ApiError(404, 'Order not found');
  if (expectedBuyerId && String(order.buyerId) !== String(expectedBuyerId))
    throw new ApiError(403, 'Session does not belong to this buyer');
  if (session.metadata?.buyerId && String(session.metadata.buyerId) !== String(order.buyerId))
    throw new ApiError(400, 'Buyer mismatch in Stripe metadata');

  const payment = await d.collection('payments').findOne({ orderId: order._id });
  if (payment?.status === 'paid') return { alreadyProcessed: true, order, payment };

  const isPaid = session.payment_status === 'paid' && session.status === 'complete';
  if (!isPaid) {
    // Keep retryable state; do NOT falsely mark failed/paid on transient states.
    await d.collection('payments').updateOne({ orderId: order._id, status: 'pending' },
      { $set: { gatewayResponse: { sessionStatus: session.status, paymentStatus: session.payment_status, checkedAt: new Date() } } });
    return { alreadyProcessed: false, unpaid: true, order, payment, sessionStatus: session.status };
  }
  if (session.amount_total !== cents(order.amount)) throw new ApiError(400, 'Amount mismatch with Stripe session');
  if ((session.currency || '').toLowerCase() !== currency()) throw new ApiError(400, 'Currency mismatch with Stripe session');

  const items = await d.collection('listings').findOne({ _id: order.listingId });
  // Conditional updates make duplicate verification safe (no duplicate paid payment).
  const paid = await d.collection('payments').findOneAndUpdate(
    { orderId: order._id, status: { $ne: 'paid' } },
    { $set: { status: 'paid', transactionId: session.payment_intent || session.id, stripeSessionId: session.id, gatewayResponse: { sessionId: session.id, paymentStatus: session.payment_status }, paidAt: new Date() } },
    { returnDocument: 'after' });
  const paymentDoc = paid?.value || paid;
  if (!paymentDoc || paymentDoc.status !== 'paid') {
    const existing = await d.collection('payments').findOne({ orderId: order._id });
    if (existing?.status === 'paid') return { alreadyProcessed: true, order, payment: existing };
    throw new ApiError(409, 'Payment is being processed or already handled');
  }
  await d.collection('orders').updateOne({ _id: order._id },
    { $set: { paymentStatus: 'paid', status: 'confirmed', updatedAt: new Date() } });
  if (items) await d.collection('listings').updateOne({ _id: items._id }, { $set: { status: 'sold', updatedAt: new Date() } });
  await notify(order.sellerId, 'new_order', 'New order received', `Payment confirmed for "${items?.title || 'your listing'}". Please ship soon.`, '/dashboard/seller/sales');
  await notify(order.buyerId, 'payment_success', 'Payment successful', 'Your payment was verified. The seller will ship your item soon.', '/dashboard/user/orders');
  return { alreadyProcessed: false, order: { ...order, paymentStatus: 'paid', status: 'confirmed' }, payment: paymentDoc };
}

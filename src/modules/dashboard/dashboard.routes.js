import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin, requireSellerApproved } from '../../middleware/auth.js';
import { ok, asyncHandler } from '../../utils/http.js';

const r = Router();
const monthKey = { $dateToString: { format: '%Y-%m', date: '$createdAt' } };

async function monthly(d, coll, match, field = 'createdAt') {
  return d.collection(coll).aggregate([
    { $match: match },
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: `$${field}` } }, count: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, { $ifNull: ['$amount', 0] }, 0] } } } },
    { $project: { _id: 0, month: '$_id', count: 1, revenue: 1 } },
    { $sort: { month: 1 } }, { $limit: 12 },
  ]).toArray();
}

r.get('/user', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const uid = oid(req.userId);
  const [agg] = await d.collection('orders').aggregate([
    { $match: { buyerId: uid } },
    { $group: { _id: null, totalOrders: { $sum: 1 }, totalSpent: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] } },
      delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } } } },
    { $project: { _id: 0, totalOrders: 1, totalSpent: 1, delivered: 1, cancelled: 1 } },
  ]).toArray();
  const recentOrders = await d.collection('orders').aggregate([
    { $match: { buyerId: uid } }, { $sort: { createdAt: -1 } }, { $limit: 5 },
    { $lookup: { from: 'listings', localField: 'listingId', foreignField: '_id', as: 'listing' } },
    { $project: { _id: 1, amount: 1, status: 1, paymentStatus: 1, createdAt: 1, listing: { $arrayElemAt: ['$listing', 0] } } },
  ]).toArray();
  const recentReviews = await d.collection('reviews').find({ reviewerId: uid }).sort({ createdAt: -1 }).limit(5).toArray();
  const wishlistCount = (req.user.wishlist || []).length;
  ok(res, { ...(agg || { totalOrders: 0, totalSpent: 0, delivered: 0, cancelled: 0 }), wishlistCount, recentOrders: recentOrders.map(x => ({ ...x, listing: x.listing && { ...x.listing, _id: String(x.listing._id) } })), recentReviews: recentReviews.map(x => String(x._id) ? { ...x, _id: String(x._id) } : x) });
}));

r.get('/seller', verifyToken, requireSellerApproved, asyncHandler(async (req, res) => {
  const d = await getDb();
  const sid = oid(req.userId);
  const [listingAgg] = await d.collection('listings').aggregate([
    { $match: { sellerId: sid } },
    { $group: { _id: null, total: { $sum: 1 }, active: { $sum: { $cond: [{ $in: ['$status', ['approved', 'active']] }, 1, 0] } },
      pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } }, sold: { $sum: { $cond: [{ $eq: ['$status', 'sold'] }, 1, 0] } }, views: { $sum: { $ifNull: ['$views', 0] } } } },
    { $project: { _id: 0, total: 1, active: 1, pending: 1, sold: 1, views: 1 } },
  ]).toArray();
  const [orderAgg] = await d.collection('orders').aggregate([
    { $match: { sellerId: sid } },
    { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] } },
      pendingShipments: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'confirmed'] }, { $eq: ['$paymentStatus', 'paid'] }] }, 1, 0] } } } },
    { $project: { _id: 0, totalOrders: 1, revenue: 1, pendingShipments: 1 } },
  ]).toArray();
  const recentOrders = await d.collection('orders').aggregate([
    { $match: { sellerId: sid } }, { $sort: { createdAt: -1 } }, { $limit: 5 },
    { $lookup: { from: 'listings', localField: 'listingId', foreignField: '_id', as: 'listingDoc' } },
    { $lookup: { from: 'user', localField: 'buyerId', foreignField: '_id', as: 'buyerDoc' } },
    { $project: { _id: 1, amount: 1, status: 1, paymentStatus: 1, createdAt: 1, listing: { $arrayElemAt: ['$listingDoc', 0] }, buyer: { $arrayElemAt: ['$buyerDoc', 0] } } },
  ]).toArray();
  const monthlySales = await monthly(d, 'orders', { sellerId: sid, paymentStatus: 'paid' });
  ok(res, { listings: listingAgg || { total: 0, active: 0, pending: 0, sold: 0, views: 0 }, orders: orderAgg || { totalOrders: 0, revenue: 0, pendingShipments: 0 }, recentOrders, monthlySales });
}));

r.get('/admin', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const [users] = await d.collection('user').aggregate([
    { $group: { _id: null, totalUsers: { $sum: 1 },
      totalSellers: { $sum: { $cond: [{ $eq: ['$role', 'seller'] }, 1, 0] } },
      pendingSellers: { $sum: { $cond: [{ $eq: ['$sellerStatus', 'pending'] }, 1, 0] } },
      approvedSellers: { $sum: { $cond: [{ $and: [{ $eq: ['$role', 'seller'] }, { $eq: ['$sellerStatus', 'approved'] }] }, 1, 0] } } } },
    { $project: { _id: 0, totalUsers: 1, totalSellers: 1, pendingSellers: 1, approvedSellers: 1 } },
  ]).toArray();
  const [listings] = await d.collection('listings').aggregate([
    { $group: { _id: null, totalListings: { $sum: 1 }, pendingListings: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } } } },
    { $project: { _id: 0, totalListings: 1, pendingListings: 1 } },
  ]).toArray();
  const [orders] = await d.collection('orders').aggregate([
    { $group: { _id: null, totalOrders: { $sum: 1 }, totalRevenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] } },
      pendingOrders: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } }, deliveredOrders: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } } } },
    { $project: { _id: 0, totalOrders: 1, totalRevenue: 1, pendingOrders: 1, deliveredOrders: 1 } },
  ]).toArray();
  const statusDist = await d.collection('listings').aggregate([
    { $group: { _id: '$status', count: { $sum: 1 } } }, { $project: { _id: 0, status: '$_id', count: 1 } }, { $sort: { count: -1 } },
  ]).toArray();
  const popularCategories = await d.collection('listings').aggregate([
    { $match: { status: { $in: ['approved', 'active'] } } },
    { $group: { _id: '$categoryId', count: { $sum: 1 } } },
    { $lookup: { from: 'categories', localField: '_id', foreignField: '_id', as: 'cat' } },
    { $project: { _id: 0, count: 1, name: { $ifNull: [{ $arrayElemAt: ['$cat.name', 0] }, 'Uncategorized'] } } },
    { $sort: { count: -1 } }, { $limit: 6 },
  ]).toArray();
  const [monthlyOrders, monthlyListings, monthlyRevenue] = await Promise.all([
    monthly(d, 'orders', {}), monthly(d, 'listings', {}), monthly(d, 'orders', { paymentStatus: 'paid' }),
  ]);
  const sellerTrends = await d.collection('sellerApplications').aggregate([
    { $group: { _id: '$status', count: { $sum: 1 } } }, { $project: { _id: 0, status: '$_id', count: 1 } },
  ]).toArray();
  ok(res, { users: users || {}, listings: listings || {}, orders: orders || {}, statusDistribution: statusDist, popularCategories, monthlyOrders, monthlyListings, monthlyRevenue, sellerTrends });
}));
export default r;

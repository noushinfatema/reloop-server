import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin } from '../../middleware/auth.js';
import { pubUser } from '../../services/notifications.js';
import { ok, ApiError, asyncHandler, pagination, pageMeta, pick } from '../../utils/http.js';
const r = Router();

r.get('/me', verifyToken, asyncHandler(async (req, res) => ok(res, pubUser(req.user))));

r.patch('/me', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const upd = pick(req.body, ['name', 'phone', 'address', 'businessName', 'businessDescription', 'nidOrDocument']);
  if (req.body.profileImage) upd.image = req.body.profileImage;
  if (req.body.image) upd.image = req.body.image;
  if (req.body.profileImage !== undefined) upd.profileImage = req.body.profileImage;
  upd.updatedAt = new Date();
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $set: upd });
  const u = await d.collection('user').findOne({ _id: oid(req.userId) });
  ok(res, pubUser(u), 200, 'Profile updated');
}));

// Wishlist stored on the user document
r.get('/me/wishlist', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const u = await d.collection('user').findOne({ _id: oid(req.userId) });
  const ids = (u?.wishlist || []).map(oid).filter(Boolean);
  const rows = await d.collection('listings').find({ _id: { $in: ids } }).toArray();
  const order = Object.fromEntries(ids.map((id, i) => [String(id), i]));
  ok(res, rows.sort((a, b) => order[String(a._id)] - order[String(b._id)]).map(x => ({ ...x, _id: String(x._id), sellerId: String(x.sellerId), categoryId: String(x.categoryId) })));
}));
r.post('/me/wishlist/:listingId', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const listing = await d.collection('listings').findOne({ _id: oid(req.params.listingId) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  if (!['approved', 'active', 'sold'].includes(listing.status)) throw new ApiError(409, 'Listing is not available');
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $addToSet: { wishlist: listing._id } });
  ok(res, {}, 200, 'Added to wishlist');
}));
r.delete('/me/wishlist/:listingId', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $pull: { wishlist: oid(req.params.listingId) } });
  ok(res, {}, 200, 'Removed from wishlist');
}));

// Cart stored on the user document (like wishlist)
r.get('/me/cart', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const u = await d.collection('user').findOne({ _id: oid(req.userId) });
  const ids = (u?.cart || []).map(oid).filter(Boolean);
  const rows = await d.collection('listings').find({ _id: { $in: ids } }).toArray();
  const order = Object.fromEntries(ids.map((id, i) => [String(id), i]));
  const catIds = [...new Set(rows.map(x => String(x.categoryId)))].map(oid).filter(Boolean);
  const cats = await d.collection('categories').find({ _id: { $in: catIds } }).toArray();
  const cm = Object.fromEntries(cats.map(c => [String(c._id), { _id: String(c._id), name: c.name }]));
  const items = rows.sort((a, b) => order[String(a._id)] - order[String(b._id)])
    .map(x => ({ ...x, _id: String(x._id), sellerId: String(x.sellerId), categoryId: String(x.categoryId), category: cm[String(x.categoryId)] || null }));
  ok(res, { items, total: items.reduce((s, x) => s + Number(x.price || 0), 0), count: items.length });
}));
r.post('/me/cart/:listingId', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const listing = await d.collection('listings').findOne({ _id: oid(req.params.listingId) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  if (!['approved', 'active'].includes(listing.status)) throw new ApiError(409, 'Listing is not available');
  if (String(listing.sellerId) === req.userId) throw new ApiError(400, 'You cannot buy your own listing');
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $addToSet: { cart: listing._id } });
  ok(res, {}, 200, 'Added to cart');
}));
r.delete('/me/cart/:listingId', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $pull: { cart: oid(req.params.listingId) } });
  ok(res, {}, 200, 'Removed from cart');
}));
r.delete('/me/cart', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $set: { cart: [] } });
  ok(res, {}, 200, 'Cart cleared');
}));

r.get('/admin/all', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = {};
  if (req.query.role) filter.role = req.query.role;
  if (req.query.sellerStatus) filter.sellerStatus = req.query.sellerStatus;
  if (req.query.search) {
    const rx = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: rx }, { email: rx }];
  }
  const total = await d.collection('user').countDocuments(filter);
  const rows = await d.collection('user').find(filter, { projection: { password: 0, hashedPassword: 0 } })
    .sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  ok(res, { users: rows.map(pubUser), ...pageMeta(total, page, limit) });
}));
r.patch('/:id/admin', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  if (String(req.params.id) === req.userId && req.body.isBanned) throw new ApiError(400, 'You cannot ban yourself');
  const d = await getDb();
  const upd = pick(req.body, ['isBanned', 'role', 'sellerStatus', 'businessName']);
  if (upd.role && !['user', 'seller', 'admin'].includes(upd.role)) throw new ApiError(400, 'Invalid role');
  if (upd.role === 'seller' && !upd.sellerStatus) upd.sellerStatus = 'approved';
  upd.updatedAt = new Date();
  const out = await d.collection('user').updateOne({ _id: oid(req.params.id) }, { $set: upd });
  if (!out.matchedCount) throw new ApiError(404, 'User not found');
  ok(res, { message: 'User updated' });
}));
export default r;

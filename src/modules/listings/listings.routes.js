import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, optionalAuth, requireAdmin, requireSellerApproved } from '../../middleware/auth.js';
import { notify } from '../../services/notifications.js';
import { ok, ApiError, asyncHandler, pagination, pageMeta, escapeRegex, pick } from '../../utils/http.js';

const r = Router();
const FIELDS = ['title', 'description', 'images', 'price', 'categoryId', 'condition', 'location', 'isFeatured'];
const PUBLIC = { status: { $in: ['approved', 'active'] } };

export function buildListingQuery(q, base = {}) {
  const filter = { ...base };
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$and = [...(filter.$and || []), { $or: [{ title: rx }, { description: rx }, { location: rx }] }];
  }
  if (q.category) { const id = oid(q.category); if (id) filter.categoryId = id; }
  if (q.condition) filter.condition = q.condition;
  if (q.location) filter.location = new RegExp(escapeRegex(q.location), 'i');
  const price = {};
  if (q.minPrice !== undefined && q.minPrice !== '') price.$gte = Number(q.minPrice);
  if (q.maxPrice !== undefined && q.maxPrice !== '') price.$lte = Number(q.maxPrice);
  if (Object.keys(price).length) filter.price = price;
  if (q.featured === 'true') filter.isFeatured = true;
  if (q.status) filter.status = q.status;
  if (q.sellerId) { const id = oid(q.sellerId); if (id) filter.sellerId = id; }
  return filter;
}
export function sortFor(s) {
  return { price_asc: { price: 1 }, price_desc: { price: -1 }, popular: { views: -1 }, newest: { createdAt: -1 }, oldest: { createdAt: 1 } }[s] || { createdAt: -1 };
}
async function enrich(d, rows) {
  const catIds = [...new Set(rows.map(x => String(x.categoryId)))].map(oid).filter(Boolean);
  const sellerIds = [...new Set(rows.map(x => String(x.sellerId)))].map(oid).filter(Boolean);
  const [cats, sellers] = await Promise.all([
    catsReviews(d, catIds), d.collection('user').find({ _id: { $in: sellerIds } }).toArray(),
  ]);
  const cm = Object.fromEntries(cats.map(c => [String(c._id), c]));
  const sm = Object.fromEntries(sellers.map(s => [String(s._id), s]));
  return rows.map(x => ({
    ...x, _id: String(x._id), categoryId: String(x.categoryId), sellerId: String(x.sellerId),
    category: cm[String(x.categoryId)] ? { _id: String(cm[String(x.categoryId)]._id), name: cm[String(x.categoryId)].name } : null,
    seller: sm[String(x.sellerId)] ? { _id: String(sm[String(x.sellerId)]._id), name: sm[String(x.sellerId)].name, image: sm[String(x.sellerId)].image || '' } : null,
  }));
}
async function catsReviews(d, ids) { return d.collection('categories').find({ _id: { $in: ids } }).toArray(); }

r.get('/', asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = buildListingQuery(req.query, { ...PUBLIC });
  const total = await d.collection('listings').countDocuments(filter);
  const rows = await d.collection('listings').find(filter).sort(sortFor(req.query.sort)).skip(skip).limit(limit).toArray();
  ok(res, { listings: await enrich(d, rows), ...pageMeta(total, page, limit) });
}));

r.get('/featured', asyncHandler(async (req, res) => {
  const d = await getDb();
  const rows = await d.collection('listings').find({ ...PUBLIC, isFeatured: true }).sort({ createdAt: -1 }).limit(8).toArray();
  ok(res, await enrich(d, rows));
}));
// NOTE: /featured must be before /:id

r.get('/mine', verifyToken, requireSellerApproved, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = buildListingQuery(req.query, { sellerId: oid(req.userId) });
  const total = await d.collection('listings').countDocuments(filter);
  const rows = await d.collection('listings').find(filter).sort(sortFor(req.query.sort)).skip(skip).limit(limit).toArray();
  ok(res, { listings: await enrich(d, rows), ...pageMeta(total, page, limit) });
}));

r.get('/admin/all', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { page, limit, skip } = pagination(req);
  const filter = buildListingQuery(req.query, {});
  const total = await d.collection('listings').countDocuments(filter);
  const rows = await d.collection('listings').find(filter).sort(sortFor(req.query.sort)).skip(skip).limit(limit).toArray();
  ok(res, { listings: await enrich(d, rows), ...pageMeta(total, page, limit) });
}));

r.get('/:id', optionalAuth, asyncHandler(async (req, res) => {
  const d = await getDb();
  const listing = await d.collection('listings').findOne({ _id: oid(req.params.id) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  const isOwner = req.user && String(listing.sellerId) === req.userId;
  const isAdmin = req.user?.role === 'admin';
  if (!['approved', 'active'].includes(listing.status) && !isOwner && !isAdmin && listing.status !== 'sold')
    throw new ApiError(404, 'Listing not found');
  if (!isOwner) await d.collection('listings').updateOne({ _id: listing._id }, { $inc: { views: 1 } });
  const [one] = await enrich(d, [{ ...listing, views: (listing.views || 0) + (isOwner ? 0 : 1) }]);
  const reviews = await d.collection('reviews').find({ listingId: listing._id }).sort({ createdAt: -1 }).limit(20).toArray();
  ok(res, { listing: one, reviews: reviews.map(x => ({ ...x, _id: String(x._id) })) });
}));

function validateListing(body, partial = false) {
  if (!partial || body.title !== undefined) if (!String(body.title || '').trim()) throw new ApiError(400, 'Title is required');
  if (!partial || body.price !== undefined) if (!(Number(body.price) > 0)) throw new ApiError(400, 'Valid price is required');
  if (body.condition && !['new', 'like-new', 'used', 'refurbished'].includes(body.condition)) throw new ApiError(400, 'Invalid condition');
  if (!partial || body.categoryId !== undefined) if (!oid(body.categoryId)) throw new ApiError(400, 'Valid category is required');
}

r.post('/', verifyToken, requireSellerApproved, asyncHandler(async (req, res) => {
  validateListing(req.body);
  const d = await getDb();
  const doc = {
    ...pick(req.body, FIELDS), price: Number(req.body.price),
    images: Array.isArray(req.body.images) ? req.body.images.slice(0, 8) : pick(req.body, ['image']).image ? [req.body.image] : [],
    categoryId: oid(req.body.categoryId), sellerId: oid(req.userId),
    condition: req.body.condition || 'used', location: req.body.location || '',
    status: 'pending', isFeatured: false, views: 0, createdAt: new Date(), updatedAt: new Date(),
  };
  const out = await d.collection('listings').insertOne(doc);
  ok(res, { ...doc, _id: String(out.insertedId) }, 201, 'Listing submitted for admin approval');
}));

async function ownListing(req) {
  const d = await getDb();
  const listing = await d.collection('listings').findOne({ _id: oid(req.params.id) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  if (String(listing.sellerId) !== req.userId && req.user?.role !== 'admin') throw new ApiError(403, 'Not your listing');
  return { d, listing };
}
r.patch('/:id', verifyToken, asyncHandler(async (req, res) => {
  const { d, listing } = await ownListing(req);
  validateListing(req.body, true);
  const upd = pick(req.body, FIELDS);
  if (upd.price !== undefined) upd.price = Number(upd.price);
  if (upd.categoryId) upd.categoryId = oid(upd.categoryId);
  if (req.user?.role !== 'admin') { delete upd.isFeatured; delete upd.status; if (['approved','active'].includes(listing.status)) upd.status = 'pending'; }
  if (upd.status && !['pending','approved','rejected','sold','active'].includes(upd.status)) throw new ApiError(400, 'Invalid status');
  upd.updatedAt = new Date();
  await d.collection('listings').updateOne({ _id: listing._id }, { $set: upd });
  ok(res, { message: 'Listing updated' });
}));
r.delete('/:id', verifyToken, asyncHandler(async (req, res) => {
  const { d, listing } = await ownListing(req);
  // soft-delete: keep order history intact
  await d.collection('listings').updateOne({ _id: listing._id }, { $set: { status: 'rejected', deleted: true, updatedAt: new Date() } });
  ok(res, {}, 200, 'Listing removed (order history preserved)');
}));
r.patch('/:id/admin-status', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const { status, isFeatured } = req.body;
  const upd = { updatedAt: new Date() };
  if (status) { if (!['pending','approved','rejected','sold','active'].includes(status)) throw new ApiError(400, 'Invalid status'); upd.status = status; }
  if (isFeatured !== undefined) upd.isFeatured = !!isFeatured;
  const listing = await d.collection('listings').findOne({ _id: oid(req.params.id) });
  if (!listing) throw new ApiError(404, 'Listing not found');
  await d.collection('listings').updateOne({ _id: listing._id }, { $set: upd });
  if (status === 'approved') await notify(listing.sellerId, 'listing_approved', 'Listing approved', `"${listing.title}" is now live.`, '/dashboard/seller/listings');
  if (status === 'rejected') await notify(listing.sellerId, 'listing_rejected', 'Listing rejected', `"${listing.title}" was rejected by admin.`, '/dashboard/seller/listings');
  ok(res, { message: 'Listing updated' });
}));
export default r;

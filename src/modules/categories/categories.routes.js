import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin } from '../../middleware/auth.js';
import { ok, ApiError, asyncHandler, pick } from '../../utils/http.js';

const r = Router();
const F = ['name', 'description', 'image', 'isActive'];

r.get('/', asyncHandler(async (req, res) => {
  const d = await getDb();
  const q = req.query.admin === '1' ? {} : { isActive: { $ne: false } };
  const rows = await d.collection('categories').find(q).sort({ name: 1 }).toArray();
  // attach listing counts via aggregation-friendly lookup
  const counts = await d.collection('listings').aggregate([
    { $match: { status: { $in: ['approved', 'active'] } } },
    { $group: { _id: '$categoryId', count: { $sum: 1 } } },
  ]).toArray();
  const map = Object.fromEntries(counts.map(c => [String(c._id), c.count]));
  ok(res, rows.map(c => ({ ...c, _id: String(c._id), listingCount: map[String(c._id)] || 0 })));
}));

r.post('/', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  if (!req.body.name?.trim()) throw new ApiError(400, 'Category name is required');
  const d = await getDb();
  const doc = { ...pick(req.body, F), isActive: req.body.isActive !== false, createdAt: new Date(), updatedAt: new Date() };
  const out = await d.collection('categories').insertOne(doc);
  ok(res, { ...doc, _id: String(out.insertedId) }, 201, 'Category created');
}));

r.patch('/:id', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const out = await d.collection('categories').updateOne({ _id: oid(req.params.id) }, { $set: { ...pick(req.body, F), updatedAt: new Date() } });
  if (!out.matchedCount) throw new ApiError(404, 'Category not found');
  ok(res, await d.collection('categories').findOne({ _id: oid(req.params.id) }));
}));

r.delete('/:id', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const id = oid(req.params.id);
  const used = await d.collection('listings').countDocuments({ categoryId: id });
  if (used) throw new ApiError(409, `Category is used by ${used} listing(s); reassign or deactivate first`);
  await d.collection('categories').deleteOne({ _id: id });
  ok(res, {}, 200, 'Category deleted');
}));
export default r;

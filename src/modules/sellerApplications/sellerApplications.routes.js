import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken, requireAdmin } from '../../middleware/auth.js';
import { notify } from '../../services/notifications.js';
import { ok, ApiError, asyncHandler } from '../../utils/http.js';
const r = Router();

r.post('/', verifyToken, asyncHandler(async (req, res) => {
  const { businessName, businessDescription, nidOrDocument } = req.body;
  if (!businessName?.trim()) throw new ApiError(400, 'Business name is required');
  if (!businessDescription?.trim()) throw new ApiError(400, 'Business description is required');
  const d = await getDb();
  const existing = await d.collection('sellerApplications')
    .find({ userId: oid(req.userId) }).sort({ createdAt: -1 }).limit(1).toArray();
  if (existing[0]?.status === 'pending') throw new ApiError(409, 'You already have a pending seller application');
  if (existing[0]?.status === 'approved') throw new ApiError(409, 'Seller application already approved');
  const doc = { userId: oid(req.userId), businessName: String(businessName).trim(), businessDescription: String(businessDescription).trim(), nidOrDocument: String(nidOrDocument || ''), status: 'pending', reviewedBy: null, reviewedAt: null, createdAt: new Date() };
  const out = await d.collection('sellerApplications').insertOne(doc);
  await d.collection('user').updateOne({ _id: oid(req.userId) }, { $set: { businessName: doc.businessName, businessDescription: doc.businessDescription, nidOrDocument: doc.nidOrDocument, sellerStatus: 'pending', updatedAt: new Date() } });
  ok(res, { ...doc, _id: String(out.insertedId), userId: req.userId }, 201, 'Seller application submitted');
}));
r.get('/mine', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const rows = await d.collection('sellerApplications').find({ userId: oid(req.userId) }).sort({ createdAt: -1 }).toArray();
  ok(res, rows.map(x => ({ ...x, _id: String(x._id), userId: String(x.userId) })));
}));
r.get('/', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const d = await getDb();
  const q = req.query.status ? { status: req.query.status } : {};
  const rows = await d.collection('sellerApplications').find(q).sort({ createdAt: -1 }).limit(200).toArray();
  const uIds = [...new Set(rows.map(x => String(x.userId)))].map(oid);
  const users = await d.collection('user').find({ _id: { $in: uIds } }).toArray();
  const um = Object.fromEntries(users.map(u => [String(u._id), u]));
  ok(res, rows.map(x => ({ ...x, _id: String(x._id), user: um[String(x.userId)] ? { name: um[String(x.userId)].name, email: um[String(x.userId)].email } : null })));
}));
r.patch('/:id', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!['approved', 'rejected', 'pending'].includes(status)) throw new ApiError(400, 'Invalid status');
  const d = await getDb();
  const appDoc = await d.collection('sellerApplications').findOne({ _id: oid(req.params.id) });
  if (!appDoc) throw new ApiError(404, 'Application not found');
  await d.collection('sellerApplications').updateOne({ _id: appDoc._id }, { $set: { status, reviewedBy: oid(req.userId), reviewedAt: new Date() } });
  const userUpd = status === 'approved'
    ? { role: 'seller', sellerStatus: 'approved', businessName: appDoc.businessName, businessDescription: appDoc.businessDescription }
    : { sellerStatus: 'rejected' }; // role stays buyer on rejection
  await d.collection('user').updateOne({ _id: appDoc.userId }, { $set: { ...userUpd, updatedAt: new Date() } });
  await notify(appDoc.userId, status === 'approved' ? 'seller_approved' : 'seller_rejected',
    status === 'approved' ? 'Seller application approved' : 'Seller application rejected',
    status === 'approved' ? 'You can now create listings.' : 'Your seller application was rejected. You remain a buyer and may re-apply.',
    '/dashboard/user/become-seller');
  ok(res, { message: `Application ${status}` });
}));
export default r;

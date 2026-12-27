import { Router } from 'express';
import { getDb, oid } from '../../config/db.js';
import { verifyToken } from '../../middleware/auth.js';
import { ok, asyncHandler } from '../../utils/http.js';
const r = Router();
r.get('/', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  const rows = await d.collection('notifications').find({ userId: req.userId }).sort({ createdAt: -1 }).limit(50).toArray();
  ok(res, rows.map(x => ({ ...x, _id: String(x._id) })));
}));
r.patch('/:id/read', verifyToken, asyncHandler(async (req, res) => {
  const d = await getDb();
  await d.collection('notifications').updateOne({ _id: oid(req.params.id), userId: req.userId }, { $set: { isRead: true } });
  ok(res, {});
}));
r.get('/transactions/admin', verifyToken, asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ success: false, message: 'Admin only' });
  const d = await getDb();
  const q = req.query.status ? { status: req.query.status } : {};
  const rows = await d.collection('payments').find(q).sort({ createdAt: -1 }).limit(100).toArray();
  const uIds = [...new Set(rows.flatMap(x => [String(x.buyerId), String(x.sellerId)]))].map(oid).filter(Boolean);
  const users = await d.collection('user').find({ _id: { $in: uIds } }).toArray();
  const um = Object.fromEntries(users.map(u => [String(u._id), { name: u.name, email: u.email }]));
  ok(res, rows.map(x => ({ ...x, _id: String(x._id), orderId: String(x.orderId), buyer: um[String(x.buyerId)] || null, seller: um[String(x.sellerId)] || null })));
}));
export default r;

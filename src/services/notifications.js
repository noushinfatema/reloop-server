import { getDb, oid } from '../config/db.js';
export async function notify(userId, type, title, message, link = '') {
  if (!userId) return;
  const d = await getDb();
  await d.collection('notifications').insertOne({
    userId: String(userId), type, title, message, link, isRead: false, createdAt: new Date(),
  }).catch(() => {});
}
export const pubUser = (u) => u && ({
  _id: String(u._id), id: String(u._id), name: u.name, email: u.email,
  image: u.image || u.profileImage || '', profileImage: u.profileImage || u.image || '',
  role: u.role || 'user', sellerStatus: u.sellerStatus || 'none',
  phone: u.phone || '', address: u.address || '',
  businessName: u.businessName || '', businessDescription: u.businessDescription || '',
  nidOrDocument: u.nidOrDocument || '', isBanned: !!u.isBanned,
  wishlist: (u.wishlist || []).map(String), cart: (u.cart || []).map(String), createdAt: u.createdAt,
});
export { oid };

import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';

// Development seed: creates real BetterAuth accounts via the web auth API
// (so passwords are properly hashed by BetterAuth), promotes roles in MongoDB,
// and seeds categories + approved/featured listings.
// Prereqs: web (port 3000) and app (port 8000) running, same MONGODB_URI.
// Usage: npm run seed   (override passwords/emails with SEED_* env vars)
const WEB = process.env.WEB_URL || process.env.CLIENT_URL || 'http://localhost:3000';
const PW = process.env.SEED_PASSWORD || 'Demo123!';
const accounts = [
  { name: 'ReLoop Admin', email: process.env.SEED_ADMIN_EMAIL || 'admin@reloop.test', role: 'admin', sellerStatus: 'none' },
  { name: 'Demo Buyer', email: process.env.SEED_BUYER_EMAIL || 'buyer@reloop.test', role: 'user', sellerStatus: 'none' },
  { name: 'Demo Seller', email: process.env.SEED_SELLER_EMAIL || 'seller@reloop.test', role: 'seller', sellerStatus: 'approved', businessName: 'Dhaka Gadgets', businessDescription: 'Quality pre-owned electronics, checked and graded.' },
];
async function signUp(a) {
  const res = await fetch(`${WEB}/api/auth/sign-up/email`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: WEB },
    body: JSON.stringify({ name: a.name, email: a.email, password: PW, role: a.role === 'admin' ? 'user' : a.role }),
  });
  const txt = await res.text();
  console.log(a.email, res.status, txt.slice(0, 160));
}
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'ReLoop');
for (const a of accounts) {
  const exists = await db.collection('user').findOne({ email: a.email });
  if (!exists) await signUp(a).catch(e => console.error('signUp failed (is web running?):', e.message));
}
for (const a of accounts) {
  await db.collection('user').updateOne({ email: a.email }, { $set: { role: a.role, sellerStatus: a.sellerStatus, businessName: a.businessName || '', businessDescription: a.businessDescription || '', isBanned: false, updatedAt: new Date() } });
}
const seller = await db.collection('user').findOne({ email: accounts[2].email });
const catNames = [
  ['Electronics', 'Phones, laptops & gadgets'], ['Furniture', 'Desks, chairs & home furniture'],
  ['Vehicles', 'Bikes, cars & parts'], ['Books', 'Textbooks & novels'],
  ['Fashion', 'Clothing, shoes & accessories'], ['Home Appliances', 'Kitchen & home essentials'],
];
for (const [name, description] of catNames) {
  await db.collection('categories').updateOne({ name }, { $set: { name, description, image: '', isActive: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
}
if (seller) {
  const cats = await db.collection('categories').find({}).toArray();
  const byName = Object.fromEntries(cats.map(c => [c.name, c._id]));
  const demos = [
    ['iPhone 12 (128GB) — excellent battery', 'Face ID works, battery health 89%, metro Dhaka pickup.', byName['Electronics'], 'like-new', 32000, 'Dhaka', ['https://images.unsplash.com/photo-1510557880182-3d4d3cba35a5?auto=format&fit=crop&w=900&q=60']],
    ['Study desk + chair set', 'Solid wood desk with drawer, chair included. Used one semester.', byName['Furniture'], 'used', 4500, 'Chattogram', ['https://images.unsplash.com/photo-1518455027359-f3f8164ba6bd?auto=format&fit=crop&w=900&q=60']],
    ['MacBook Air M1 (2020)', '8GB RAM, 256GB SSD, charger included, no dents.', byName['Electronics'], 'like-new', 58000, 'Dhaka', ['https://images.unsplash.com/photo-1517336714731-489689fd1ca8?auto=format&fit=crop&w=900&q=60']],
    ['University physics textbook bundle', 'Three textbooks, highlighted lightly, all chapters intact.', byName['Books'], 'used', 1200, 'Sylhet', ['https://images.unsplash.com/photo-1497633762265-9d179a990aa6?auto=format&fit=crop&w=900&q=60']],
  ];
  for (const [title, description, categoryId, condition, price, location, images] of demos) {
    if (!categoryId) continue;
    const exists = await db.collection('listings').findOne({ title });
    if (!exists) await db.collection('listings').insertOne({ title, description, categoryId, condition, price, location, images, sellerId: seller._id, status: 'approved', isFeatured: true, views: Math.floor(Math.random() * 200) + 20, createdAt: new Date(), updatedAt: new Date() });
  }
  console.log('Seeded categories + listings for seller', seller.email);
} else console.log('Seller user not found — start web and re-run seed.');
await client.close();
console.log('Done. Test password for all seeded accounts:', PW);

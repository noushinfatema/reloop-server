import { MongoClient, ObjectId } from 'mongodb';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
export const client = new MongoClient(uri);
let db;
export async function connectDb() {
  if (db) return db;
  await client.connect();
  db = client.db(process.env.MONGODB_DB || 'ReLoop');
  console.log('Connected to MongoDB:', db.databaseName);
  return db;
}
export async function getDb() { return db || connectDb(); }
export const oid = (v) => { try { return new ObjectId(v); } catch { return null; } };
export const isOid = (v) => !!oid(v);
export function col(name) { return getDb().then(d => d.collection(name)); }
export async function ensureIndexes() {
  const d = await getDb();
  // Pending payments historically stored transactionId:null, which collides
  // with the unique sparse index below — unset nulls so only real IDs index.
  await d.collection('payments').updateMany({ transactionId: null }, { $unset: { transactionId: '' } }).catch(() => {});
  await Promise.allSettled([
    d.collection('reviews').createIndex({ orderId: 1 }, { unique: true }),
    d.collection('payments').createIndex({ orderId: 1 }, { unique: true }),
    d.collection('payments').createIndex({ transactionId: 1 }, { unique: true, sparse: true }),
    d.collection('payments').createIndex({ stripeSessionId: 1 }, { sparse: true }),
    d.collection('sellerApplications').createIndex({ userId: 1, status: 1 }),
    d.collection('listings').createIndex({ title: 'text', description: 'text', location: 1 }),
    d.collection('listings').createIndex({ status: 1, isFeatured: -1, createdAt: -1 }),
    d.collection('orders').createIndex({ buyerId: 1, createdAt: -1 }),
    d.collection('orders').createIndex({ sellerId: 1, createdAt: -1 }),
    d.collection('notifications').createIndex({ userId: 1, createdAt: -1 }),
  ]);
}

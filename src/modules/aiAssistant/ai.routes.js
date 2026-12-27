import { Router } from 'express';
import { getDb } from '../../config/db.js';
import { ok, ApiError, asyncHandler, rateLimit, escapeRegex } from '../../utils/http.js';

const r = Router();
const STOP = new Set('i need want please find show me a an the under below less than in at for and or with looking buy sell used new'.split(' '));

function fallbackAnswer(msg, listings) {
  if (!listings.length) return `I searched ReLoop's approved listings for "${msg}" but found no exact matches right now. Try browsing categories, a different location, or a broader keyword — new items are added by verified sellers daily.`;
  const lines = listings.map(l => `• ${l.title} — ৳${Number(l.price).toLocaleString()} (${l.condition}) in ${l.location || '—'}`).join('\n');
  return `Here are real, currently-available matches on ReLoop:\n${lines}\nPrices are set by sellers; condition guides: new = sealed, like-new = lightly used, used = normal wear, refurbished = professionally restored.`;
}

r.post('/chat', rateLimit(20, 60000), asyncHandler(async (req, res) => {
  const message = String(req.body.message || '').trim();
  if (!message) throw new ApiError(400, 'message is required');
  const d = await getDb();
  // Retrieve real listings only — Gemini never invents products/prices.
  const words = message.toLowerCase().replace(/[^a-z0-9\s]/gi, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
  const numMatch = message.replace(/,/g, '').match(/(?:under|below|less than|max|within)\s*(\d{3,})/i) || message.replace(/,/g, '').match(/(\d{4,})/);
  const filters = [];
  if (words.length) filters.push({ $or: words.slice(0, 6).map(w => ({ title: new RegExp(escapeRegex(w), 'i') })) });
  const query = { status: { $in: ['approved', 'active'] }, ...(words.length ? { $or: [
    ...words.slice(0, 6).map(w => ({ title: new RegExp(escapeRegex(w), 'i') })),
    ...words.slice(0, 6).map(w => ({ description: new RegExp(escapeRegex(w), 'i') })),
    ...words.slice(0, 6).map(w => ({ location: new RegExp(escapeRegex(w), 'i') })),
  ] } : {}) };
  if (numMatch) query.price = { $lte: Number(numMatch[1]) };
  let listings = await d.collection('listings').find(query).sort({ views: -1 }).limit(8).toArray();
  if (!listings.length && words.length) listings = await d.collection('listings').find({ status: { $in: ['approved', 'active'] } }).sort({ views: -1 }).limit(4).toArray();
  const pub = listings.map(l => ({ _id: String(l._id), title: l.title, description: String(l.description || '').slice(0, 160), price: l.price, condition: l.condition, location: l.location, images: l.images || [] }));
  const categories = await d.collection('categories').find({ isActive: { $ne: false } }).limit(10).toArray();

  let reply = fallbackAnswer(message, pub);
  const key = process.env.GEMINI_API_KEY;
  if (key) {
    try {
      const prompt = `You are the ReLoop Assistant for the ReLoop second-hand marketplace. Answer ONLY using the listings below. Never invent products, prices or availability. If nothing matches, say so. Help with FAQs about buying, selling, payments (Stripe checkout), reviews and conditions.\n\nUser: ${message}\n\nAvailable listings (JSON): ${JSON.stringify(pub)}\nCategories: ${JSON.stringify(categories.map(c => c.name))}`;
      const out = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(20000),
      });
      const j = await out.json();
      const text = j?.candidates?.[0]?.content?.parts?.map(p => p.text).join('').trim();
      if (text) reply = text;
    } catch { /* graceful fallback to rule-based answer over real listings */ }
  }
  ok(res, { reply, listings: pub });
}));
export default r;

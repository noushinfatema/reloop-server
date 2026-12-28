import express from 'express';
import cors from 'cors';
import { errorHandler, fail } from './utils/http.js';
import categories from './modules/categories/categories.routes.js';
import listings from './modules/listings/listings.routes.js';
import users from './modules/users/users.routes.js';
import orders from './modules/orders/orders.routes.js';
import payments from './modules/payments/payments.routes.js';
import reviews from './modules/reviews/reviews.routes.js';
import sellerApplications from './modules/sellerApplications/sellerApplications.routes.js';
import notifications from './modules/notifications/notifications.routes.js';
import dashboard from './modules/dashboard/dashboard.routes.js';
import ai from './modules/aiAssistant/ai.routes.js';

const app = express();
const allowed = (process.env.CLIENT_URL || 'http://localhost:3000').split(',').map(s => s.trim()).filter(Boolean)
  .concat((process.env.FRONTEND_URLS || '').split(',').map(s => s.trim()).filter(Boolean));
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    let host = '';
    try { host = new URL(origin).hostname; } catch {}
    // Allow configured origins plus Vercel deployment/production domains, so
    // preview deployments of the frontend can call this API in production.
    const okOrigin = allowed.includes(origin) || host.endsWith('.vercel.app');
    return okOrigin ? cb(null, true) : cb(new Error('CORS blocked'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => res.json({ success: true, status: 'ok', service: 'ReLoop API', time: new Date().toISOString() }));
app.get('/', (req, res) => res.json({ success: true, message: 'ReLoop API running. See /health' }));

app.use('/api/categories', categories);
app.use('/api/listings', listings);
app.use('/api/users', users);
app.use('/api/orders', orders);
app.use('/api/payments', payments);
app.use('/api/reviews', reviews);
app.use('/api/seller-applications', sellerApplications);
app.use('/api/notifications', notifications);
app.use('/api/dashboard', dashboard);
app.use('/api/ai', ai);
// NOTE: no Stripe webhook route — verification is done via POST /api/payments/verify.

app.use((req, res) => fail(res, 404, 'Route not found'));
app.use(errorHandler);
export default app;

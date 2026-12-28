# ReLoop — Reuse. Resell. Repeat.

**Community Buy & Sell Marketplace for Pre-Owned Goods** — a full-stack, role-based marketplace where verified sellers list pre-loved products, buyers discover them through advanced search, pay securely via Stripe, and review sellers after delivery. Every listing and seller account is moderated by an admin.

- **Live URL:**[ _to be deployed (placeholder)_](https://reloop-frontend-eta.vercel.app/)
- **Client repo:** https://github.com/noushinfatema/reloop-client
- **Server repo:** https://github.com/noushinfatema/reloop-server

## Purpose
Buying/selling through social-media groups is chaotic and unsafe: no seller verification, no structured search, no secure payment, no accountability. ReLoop centralizes this with verified (admin-approved) sellers, moderated listings, server-side search/filter/sort/pagination, secure Stripe payments with backend verification, buyer reviews, wishlist/cart, notifications, an AI shopping assistant, and full admin oversight/analytics.

## Key Features
- **Roles & RBAC** — `admin` / `user` (buyer) / `seller`; seller accounts start **pending** and require admin approval before listing. Enforced on the backend (JWT verification + role middleware), not just the UI.
- **Auth** — BetterAuth (MongoDB adapter, JWT plugin) email/password (+ optional Google). Passwords: ≥6 chars, upper + lower case. Sessions survive refreshes and Stripe redirects.
- **Marketplace** — categories, listings (pending → approved/rejected/sold, featured, views), listing details (login-gated), seller listing CRUD that preserves order history.
- **Advanced search** — server-side MongoDB queries: keyword (title/description), category, price range, condition, location; sort by price/newest/popularity; pagination metadata; filters synced to the URL.
- **Cart** — add to cart from cards/details (navbar badge count), cart page with subtotals, one Stripe checkout for the cart total creating one order per seller.
- **Payments (Stripe, no webhooks)** — dynamic DB pricing in **BDT**, Checkout Session with metadata (`orderId(s)`, `listingId(s)`, `buyerId`, `sellerId`, `buyerEmail`, amount, currency) + `client_reference_id`. After return, the backend re-retrieves the session from Stripe and validates paid status/amount/currency/buyer before marking orders paid — idempotent, retry-safe, cancel-safe (session never cleared).
- **Orders lifecycle** — pending → confirmed → shipped → delivered / cancelled / refunded with validated transitions; buyer marks delivered, leaves a one-per-order review (1–5★, delivered orders only), downloads receipt.
- **Dashboards** — buyer, seller, and admin dashboards with MongoDB **aggregation** analytics (`$match/$group/$project/$lookup/$sort`): totals, revenue, monthly trends, status distribution, popular categories, pending-seller counts.
- **Admin tools** — user search/ban/promote, seller applications approve/reject, listing approve/feature/remove, category CRUD (deletion blocked while in use), orders/refunds, transactions, review moderation.
- **AI Assistant** — floating chat on every page; backend searches real approved listings first, then asks Google Gemini (server-side key only) — never invents products/prices; graceful fallback answer.
- **Image upload** — listing photos, profile photos and category images upload through a server route to **ImgBB** (`IMGBB_API_KEY` stays server-side).
- **Extras** — wishlist, notifications (listing/seller/order/payment events), toasts, confirm dialogs, skeleton loaders, empty states, 404/403 pages, fully responsive.

Created by `npm run seed` in `app/` (both servers must be running; override with `SEED_PASSWORD` / `SEED_*_EMAIL`).

## Tech Stack & NPM Packages
| Area | Packages |
|---|---|
| Frontend (`web/`) | `next` 16 (App Router), `react` 19, `typescript`, `tailwindcss` 4, `better-auth` + `@better-auth/mongo-adapter`, `@stripe/stripe-js`, `lucide-react`, shadcn-style UI (`@base-ui/react`, `class-variance-authority`) |
| Backend (`app/`) | `express` 5, `mongodb`, `stripe`, `jose` (JWKS JWT verification), `cors`, `dotenv` |
| Auth | BetterAuth + MongoDB adapter + JWT plugin (JWKS verified in Express) |
| Payments | Stripe Checkout (card, BDT) with server-side session verification — **no webhook route** |
| AI | Google Gemini REST API (key server-side only) |
| Images | ImgBB (via server route) |

## Folder Structure
```
project-root/
├── app/                  # Express.js backend
│   └── src/
│       ├── config/db.js
│       ├── middleware/auth.js        (JWT JWKS verify + RBAC)
│       ├── services/                 (payments.js Stripe-without-webhooks, notifications.js)
│       ├── modules/                  (users, categories, listings, orders, payments,
│       │                              reviews, sellerApplications, notifications,
│       │                              dashboard [aggregation], aiAssistant)
│       ├── utils/http.js
│       ├── app.js / server.js / seed.js
│   └── .env.example
├── web/                  # Next.js frontend
│   ├── app/                          (public pages, /cart, dashboard/{user,seller,admin})
│   ├── components/ (Navbar, Footer, Logo, ListingCard, AiAssistant, ImageUpload…)
│   ├── lib/ (auth.ts, auth-client.ts, api.ts, useMe.tsx)
│   └── .env.example
├── README.md
└── .gitignore
```

## Setup & Environment
```bash
# Backend
cd app && npm install
cp .env.example .env   # MONGODB_URI, CLIENT_URL=http://localhost:3000, STRIPE_SECRET_KEY, STRIPE_CURRENCY=bdt, GEMINI_API_KEY
npm run dev            # http://localhost:8000 (GET /health)

# Frontend (second terminal)
cd web && npm install
cp .env.example .env.local  # BETTER_AUTH_SECRET, BETTER_AUTH_URL=http://localhost:3000,
                            # MONGODB_URI (same DB), NEXT_PUBLIC_SERVER_URL=http://localhost:8000, IMGBB_API_KEY
npm run dev            # http://localhost:3000

# Seed demo accounts/categories/listings (both servers running)
cd app && npm run seed
```
Production: `npm start` in each folder. Never commit `.env` files; `app/.env.example` and `web/.env.example` document placeholders only. Secret keys (Stripe, Gemini, ImgBB, MongoDB) live only in server-side env — ImgBB/Gemini/Stripe secrets are never in the browser bundle.

## API Overview
`GET /health` · `GET /api/categories` · `GET /api/listings?search&category&minPrice&maxPrice&condition&location&sort&page&limit&featured` · `GET /api/listings/featured` · `GET /api/listings/:id`

🔒 JWT: `GET/PATCH /api/users/me` · wishlist & cart `GET/POST/DELETE /api/users/me/wishlist|cart[/:listingId]` · seller listings `GET /api/listings/mine`, `POST/PATCH/DELETE /api/listings` · `POST /api/payments/create-checkout`, `POST /api/payments/create-cart-checkout`, `POST /api/payments/verify`, `POST /api/payments/retry/:orderId`, `GET /api/payments/status/:orderId` · `GET /api/orders`, `GET /api/orders/:id`, `PATCH /api/orders/:id/status` · `POST /api/reviews`, `GET /api/reviews/mine` · `POST/GET /api/seller-applications[/mine]` · `GET /api/notifications` · `GET /api/dashboard/user|seller|admin` · `POST /api/ai/chat`

🔒 Admin: `/api/users/admin/all`, `PATCH /api/users/:id/admin`, `/api/listings/admin/all`, `PATCH /api/listings/:id/admin-status`, categories CRUD, `/api/orders/admin/all`, `/api/notifications/transactions/admin`, `/api/reviews/admin/all`, `PATCH /api/seller-applications/:id`

## Stripe Flow (no webhooks)
Buy Now / cart checkout sends only IDs + shipping address → backend authenticates, loads listings from MongoDB, validates approved/available/not-own, prices from DB (**BDT**), creates pending order(s) + payment(s), creates a Stripe Checkout Session → buyer pays → frontend calls `POST /api/payments/verify` → backend re-retrieves the session from Stripe, checks order(s)/buyer/amount/currency/`payment_status === paid`, then conditionally updates payments→paid, orders→confirmed, listings→sold, clears purchased cart items and notifies sellers + buyer. Repeats are idempotent; cancellation leaves orders retryable and the login session untouched.

## Deployment
Deploy `app/` (Render/Railway: `npm start`, set `CLIENT_URL` to the web origin) and `web/` (Vercel: `BETTER_AUTH_URL`, `NEXT_PUBLIC_SERVER_URL` to the API URL, same `MONGODB_URI`, server-side `IMGBB_API_KEY`). CORS allowlist = `CLIENT_URL` + `FRONTEND_URLS`. Stripe return URLs derive from `CLIENT_URL` — no localhost assumptions in production. Live URL placeholder above until deployed.

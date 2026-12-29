# EcoSort — Smart Waste Collection & Recycling Platform (Server API)

Backend REST API for **EcoSort**, built with Node.js, Express.js, MongoDB + Mongoose, Better Auth JWT verification, Stripe Checkout, Cloudinary image hosting, and Google Gemini AI recycling assistant.

## Important Features

- **Three-Role RBAC (`admin`, `operator`, `customer`)**: Strict server-side JWT verification and role middleware on every protected route.
- **Complete Collection Lifecycle**: `REQUESTED` → `APPROVED` → `SCHEDULED` → `COLLECTED` → `AWAITING_PAYMENT` → `PAID` → `COMPLETED` (with `REJECTED` & `CANCELLED` paths).
- **Automated Final Fee Engine**: Backend computes `Final Fee = Sum(Actual Weight × Saved Price per KG)` directly from recorded weights and locked category unit prices.
- **Waste Sorting & Recycling**: Operators record `recyclableWeight + nonRecyclableWeight = actualWeight` per category with optional recycling center selection.
- **Stripe Server-Side Verification**: Checkout sessions created on backend; verified via Stripe API (`checkout.sessions.retrieve`) and Stripe webhook (`express.raw`) with idempotent duplicate payment protection.
- **MongoDB Aggregation Analytics**: Real-time metrics for waste by category, recyclable vs non-recyclable totals, monthly collections & revenue, area stats, recycling center performance, and status distribution.
- **Gemini AI Recycling Assistant**: Dedicated `/api/ai/chat` endpoint with system instructions, error handling, and strict guardrails against inventing DB/payment stats.
- **In-App Notifications**: Stored in MongoDB per user for every lifecycle milestone.

## Technology Stack

- **Runtime**: Node.js (>= 18)
- **Framework**: Express.js 4
- **Database**: MongoDB + Mongoose 8
- **Auth Integration**: JWT (`jsonwebtoken`) + Better Auth session validation
- **Payments**: Stripe Checkout (Test Mode + Server Verification & Webhook)
- **AI**: Google Gemini API
- **Image Hosting**: Cloudinary (signed API)
- **Deployment**: Vercel Serverless Functions (`sin1` region)

## Repositories & Live Links

- **Server Repository**: https://github.com/khatunajannatruhi/Assignment10_Server
- **Client Repository**: https://github.com/khatunajannatruhi/Assignment10_Client
- **Live Backend URL**: *(Deploy to Vercel and add URL here)*
- **Live Frontend URL**: *(Deploy to Vercel and add URL here)*

## Installation & Running Locally

```bash
git clone https://github.com/khatunajannatruhi/Assignment10_Server.git
cd Assignment10_Server
npm install
cp .env.example .env
# Fill in MongoDB URI, Stripe, Gemini, and Cloudinary credentials
npm run seed
npm run dev
```

## Demo Credentials (Seeded via `npm run seed`)

- **Admin**: `admin@ecosort.com` / `Admin@12345`
- **Operator**: `operator1@ecosort.com` / `Operator@12345`
- **Customer**: `customer@ecosort.com` / `Customer@12345`

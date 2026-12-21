> **VS Code quick start: see `START-HERE-VSCODE.md`** (`npm run setup` then `npm run dev` from this root folder).

# Thamirabarani Guardian: Part 1 Foundation

## Status checklist
- [x] Monorepo layout (backend / frontend / shared), `.env.example`
- [x] Full relational schema for all four parts (users, permissions, profiles, groups, members, invitations, requests, organizations, reports, locations, campaigns, reservations, participants, attendance, certificates, notifications, audit logs)
- [x] Auth API: register, login, admin login, logout, me, forgot/reset password (hashed, expiring, single-use tokens)
- [x] Server-side RBAC (role re-read from DB per request), rate limiting, helmet, CORS allow-list, Zod validation, central error handler
- [x] User APIs: live dashboard stats, profile update, notifications; admin overview API
- [x] Seed script for first administrator
- [ ] Not verified: migrations and runtime tests (sandbox could not download Prisma engines)
- [ ] Not built yet: Next.js user app, admin dashboard shell, UI components, landing page

## Setup
1. `cp .env.example backend/.env` and fill in values (set a strong `JWT_SECRET`).
2. Start PostgreSQL, then:
   `npm install && cd backend && npx prisma migrate dev --name init && npm run seed && npm run dev`
3. Check `GET http://localhost:4000/api/health` returns `{"ok":true,"db":"up"}`.
4. Try: POST `/api/auth/register`, `/api/auth/login`, GET `/api/auth/me`, POST `/api/auth/logout`; `/api/admin/overview` returns 403 for non-admins.

## Conventions
UUID ids, `createdAt`/`updatedAt` on mutable tables, indexes on foreign keys and filter columns. Parts 2-4 extend these models; do not add parallel tables.

## What this is
Express + Prisma + PostgreSQL API (`backend/`) with a working browser client served from `backend/public` (same origin, so the httpOnly session cookie just works). Uses Leaflet/OpenStreetMap.

## Setup
1. `cp .env.example backend/.env`; set `DATABASE_URL`, a long random `JWT_SECRET`, `SEED_ADMIN_*`.
2. `npm install && cd backend && npx prisma migrate dev --name init && npm run seed && npm run dev`
3. Open http://localhost:4000 (health: `/api/health`). Admin: log in with the seed account; the Admin tab appears.
4. Tests: with the API running, `API_URL=http://localhost:4000 SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... npm test -w backend`. It walks the registration, group, campaign, attendance, completion, certificate and verification flow and asserts the permission rules.

## API map (all under /api)
auth (register, login, admin/login, logout, me, forgot/reset) · users (me/stats, me/profile, me/notifications, me/preferences, me/device-token) · reports (create, mine, map feed, status) · groups (CRUD, requests, members, invitations, dashboard) · invitations/:token · campaigns (publish, listings, reservations, join, requests, attendance, completion) · certificates (template, eligible, decisions, pdf, revoke, mine) · verify/:serial (public) · admin (stats, users, groups, organizations, reports, duplicates, merge, campaigns edit/suspend/reopen, attendance/completions pending, analytics, recurrences, export csv/pdf, audit-logs, settings, broadcast).

## Security summary
bcrypt(12) passwords; httpOnly SameSite cookie; role re-read from DB per request; per-route ownership checks; Zod validation on every body/query; Prisma parameterized queries (raw SQL only via tagged templates, no user input); uploads checked by magic bytes, 5 MB cap; helmet, CORS allow-list, rate limit on auth; CSV export neutralizes formula injection; audit log on sensitive actions; self-attendance and self-certificate approval blocked server-side.

## Deployment
Build `npm run build -w backend`, then `npm run deploy -w backend` (applies migrations, starts API) from `backend/` so `public/` and `uploads/` resolve. Set `COOKIE_SECURE=true` behind HTTPS and `NODE_ENV=production`. Put a reverse proxy (TLS) in front; mount a persistent volume for `UPLOAD_DIR` or replace `lib/upload.ts` with object storage.
**Backups:** nightly `pg_dump -Fc` to off-host storage, retain 30 days, restore-test monthly; also back up `UPLOAD_DIR`.

## Known limitations (honest status)
- **Nothing here has been executed.** The build sandbox could not download Prisma engines, so migrations, type-checking and the test suite were never run. Expect small fixes on first run.
- The client is a lightweight single-page app, not Next.js/Tailwind. Group leaders can reserve, scan attendance, submit completion and approve certificates through the API (covered by the test) but the browser client has no screens for those four actions yet.
- Admin screens cover overview, report review, reservations, completion and analytics/exports; user/group management, hotspot, template editor and audit views exist as API only.
- Heatmap is weighted circles, not a density layer. Push notifications store device tokens only (no FCM sender). Password-reset email is logged in dev only (no mail provider). Uploads are on local disk.
- Reminders run on an in-process hourly timer (use a job runner when running multiple instances).

## Update: live camera report + new UI
- **Report page**: "Open live camera" uses the device camera (rear by default, with a switch button). Capturing a photo grabs a fresh high-accuracy GPS fix, pins it on the map (with accuracy circle, draggable) and stamps the coordinates and time on the photo. Gallery upload remains as a fallback. The camera needs HTTPS or `localhost`.
- **Client** is now `public/index.html` + `styles.css` + `app.js` (+ `verify.html`/`verify.js`), with a responsive design and a mobile bottom tab bar.
- **Fixes**: helmet's default CSP blocked inline scripts, CDN scripts and map tiles, so a CSP allow-list and a `Permissions-Policy` for camera/geolocation were added in `src/index.ts`; a syntax error in the Groups screen was fixed; `.env` is now loaded via `dotenv`; the `start` script path and a duplicate `groupId` type error in `campaigns.ts` were corrected.
- Run `npm install` again (new dependency: `dotenv`), then `cd backend && npx prisma generate`.

## LiveProof (live camera + GPS field evidence)
- **Volunteer**: `#liveproof` (history, Pending/Verified/Rejected tabs, details) and `#lpnew` (Identify, Capture, Locate, Verify, Submit). Live camera only (no gallery), best-accuracy GPS lock at capture, red accuracy circle on a map, watermark overlay, confirmation step, duplicate protection via a per-capture key.
- **Admin**: `#lpadmin` "LiveProof Verification": search, status/category/date/location filters, original + evidence images, map, report context, Under review / Verify / Reject with remarks. Decisions record admin identity and time in `LiveEvidence` and the audit log. The admin report list has an "Evidence" button per report.
- **API** `/api/liveproof`: `POST /`, `GET /mine`, `GET /config`, `GET /:id`, `GET /:id/image/:original|evidence` (owner/admin only), `GET /admin`, `PATCH /:id/review`.
- **Storage**: images go to `EVIDENCE_DIR` (default `backend/private-evidence`), outside the public `/uploads` mount, and are streamed only after an auth check. Server stamps `serverTimestamp`; the capture time, coordinates and watermark are client-supplied and are validated (range, accuracy limit `LIVEPROOF_MAX_ACCURACY_M`, capture age) but are evidence for review, not proof of presence.
- **Map**: a user's own submitted reports and LiveProof locations are drawn as red circles (previously unverified reports were hidden from the reporter). After submitting a report the app opens the map on that location.
- **Database**: new `LiveEvidence` model and `LiveStatus` enum (additive). Run `npx prisma migrate dev --name liveproof`.

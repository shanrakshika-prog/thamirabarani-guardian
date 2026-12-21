import { BACKEND_ROOT } from "../lib/config";
import { Router } from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole, HttpError } from "../middleware/auth";
import { bbox, km } from "../lib/geo";
import { audit } from "../lib/audit";
import { notify, adminIds, notifyMany } from "../lib/notify";

export const liveRouter = Router();
// Private evidence storage: NOT under the public /uploads static mount. Files are streamed only through authorised routes.
const EVIDENCE_DIR = path.resolve(BACKEND_ROOT, process.env.EVIDENCE_DIR ?? "private-evidence");
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
export const MAX_ACCURACY_M = Number(process.env.LIVEPROOF_MAX_ACCURACY_M ?? 50);
const MAX_AGE_MS = Number(process.env.LIVEPROOF_MAX_CAPTURE_AGE_MIN ?? 15) * 60_000;
const up = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 2 } });
const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const CATS = ["PLASTIC", "FOOD", "TEXTILE", "RELIGIOUS", "MEDICAL", "HAZARDOUS", "MIXED", "OTHER"] as const;
const body = z.object({
  latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180),
  accuracy: z.coerce.number().positive().max(100000), capturedAt: z.string().datetime(),
  activityType: z.enum(CATS), description: z.string().max(1000).optional(),
  reportId: z.string().uuid().optional(), campaignId: z.string().uuid().optional(), clientKey: z.string().min(8).max(64),
});
const view = (e: any) => ({ id: e.id, ref: e.ref, activityType: e.activityType, latitude: e.latitude, longitude: e.longitude, gpsAccuracy: e.gpsAccuracy,
  captureTimestamp: e.captureTimestamp, serverTimestamp: e.serverTimestamp, description: e.description, status: e.status, adminRemarks: e.adminRemarks,
  verifiedAt: e.verifiedAt, reportId: e.reportId, campaignId: e.campaignId, volunteer: e.volunteer ? { id: e.volunteer.id, name: e.volunteer.profile?.fullName ?? e.volunteer.email } : undefined,
  verifiedBy: e.verifiedBy ? (e.verifiedBy.profile?.fullName ?? e.verifiedBy.email) : null, report: e.report ? { id: e.report.id, status: e.report.status, category: e.report.category, address: e.report.address, description: e.report.description } : null });
const inc = { volunteer: { include: { profile: true } }, verifiedBy: { include: { profile: true } }, report: true };

liveRouter.get("/config", requireAuth, (_req, res) => res.json({ maxAccuracyM: MAX_ACCURACY_M, maxCaptureAgeMin: MAX_AGE_MS / 60000 }));

liveRouter.post("/", requireAuth, up.fields([{ name: "original", maxCount: 1 }, { name: "evidence", maxCount: 1 }]), async (req, res, next) => {
  try {
    const d = body.parse(req.body), f = req.files as Record<string, Express.Multer.File[]>;
    const o = f?.original?.[0], w = f?.evidence?.[0];
    if (!o || !w) throw new HttpError(400, "Both the original and evidence images are required");
    if (!isJpeg(o.buffer) || !isJpeg(w.buffer)) throw new HttpError(415, "Evidence must be live-captured JPEG images");
    // Duplicate-submission protection: same volunteer + client key returns the existing record.
    const dup = await prisma.liveEvidence.findUnique({ where: { volunteerId_clientKey: { volunteerId: req.user!.id, clientKey: d.clientKey } }, include: inc });
    if (dup) return res.status(200).json({ evidence: view(dup), duplicate: true });
    if (d.accuracy > MAX_ACCURACY_M) throw new HttpError(422, `GPS accuracy ±${Math.round(d.accuracy)} m is worse than the allowed ±${MAX_ACCURACY_M} m. Move to open sky and retry.`);
    const cap = new Date(d.capturedAt), now = Date.now();
    if (cap.getTime() > now + 120_000) throw new HttpError(422, "Capture time is in the future. Check your device clock.");
    if (now - cap.getTime() > MAX_AGE_MS) throw new HttpError(422, "This capture is too old. Take a fresh live photo.");
    if (d.reportId) {
      const r = await prisma.pollutionReport.findUnique({ where: { id: d.reportId } });
      if (!r || (r.reporterId !== req.user!.id && req.user!.role !== "ADMINISTRATOR")) throw new HttpError(404, "Report not found");
    }
    if (d.campaignId && !(await prisma.campaign.findUnique({ where: { id: d.campaignId }, select: { id: true } }))) throw new HttpError(404, "Campaign not found");
    const id = crypto.randomUUID(), ref = `LP-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const of = `${id}-original.jpg`, ef = `${id}-evidence.jpg`;
    await fs.promises.writeFile(path.join(EVIDENCE_DIR, of), o.buffer);
    await fs.promises.writeFile(path.join(EVIDENCE_DIR, ef), w.buffer);
    const e = await prisma.liveEvidence.create({ data: { id, ref, volunteerId: req.user!.id, reportId: d.reportId, campaignId: d.campaignId, activityType: d.activityType, originalFile: of, evidenceFile: ef,
      latitude: d.latitude, longitude: d.longitude, gpsAccuracy: d.accuracy, captureTimestamp: cap, description: d.description, clientKey: d.clientKey }, include: inc });
    await audit(req.user!.id, "liveproof.submit", "LiveEvidence", e.id, { ref, accuracy: d.accuracy });
    await notifyMany(await adminIds(), "LiveProof submitted", `New field evidence ${ref} awaits review.`);
    res.status(201).json({ evidence: view(e) });
  } catch (e) { next(e); }
});

liveRouter.get("/mine", requireAuth, async (req, res, next) => {
  try { res.json({ items: (await prisma.liveEvidence.findMany({ where: { volunteerId: req.user!.id }, include: inc, orderBy: { serverTimestamp: "desc" }, take: 500 })).map(view) }); } catch (e) { next(e); }
});

// Admin list with search / filters.
liveRouter.get("/admin", requireAuth, requireRole("ADMINISTRATOR"), async (req, res, next) => {
  try {
    const q = z.object({ q: z.string().max(100).optional(), status: z.enum(["SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED"]).optional(), category: z.enum(CATS).optional(),
      from: z.string().optional(), to: z.string().optional(), reportId: z.string().uuid().optional(), lat: z.coerce.number().optional(), lng: z.coerce.number().optional(), km: z.coerce.number().positive().max(500).optional() }).parse(req.query);
    const where: any = {};
    if (q.reportId) where.reportId = q.reportId;
    if (q.status) where.status = q.status; if (q.category) where.activityType = q.category;
    if (q.from || q.to) where.serverTimestamp = { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(new Date(q.to).getTime() + 864e5 - 1) } : {}) };
    if (q.q) where.OR = [{ ref: { contains: q.q, mode: "insensitive" } }, { volunteer: { profile: { fullName: { contains: q.q, mode: "insensitive" } } } }, { volunteer: { email: { contains: q.q, mode: "insensitive" } } }];
    if (q.lat != null && q.lng != null) { const b = bbox(q.lat, q.lng, q.km ?? 5); where.latitude = b.lat; where.longitude = b.lng; }
    let items = await prisma.liveEvidence.findMany({ where, include: inc, orderBy: { serverTimestamp: "desc" }, take: 500 });
    if (q.lat != null && q.lng != null) items = items.filter((e) => km(q.lat!, q.lng!, e.latitude, e.longitude) <= (q.km ?? 5));
    res.json({ items: items.map(view) });
  } catch (e) { next(e); }
});

const guard = async (id: string, user: { id: string; role: string }) => {
  const e = await prisma.liveEvidence.findUnique({ where: { id }, include: inc });
  if (!e || (e.volunteerId !== user.id && user.role !== "ADMINISTRATOR")) throw new HttpError(404, "Evidence not found");
  return e;
};
liveRouter.get("/:id", requireAuth, async (req, res, next) => { try { res.json({ evidence: view(await guard(req.params.id, req.user!)) }); } catch (e) { next(e); } });

// Authorised image streaming (owner or administrator only). Never publicly reachable.
liveRouter.get("/:id/image/:kind", requireAuth, async (req, res, next) => {
  try {
    const e = await guard(req.params.id, req.user!);
    const file = req.params.kind === "original" ? e.originalFile : req.params.kind === "evidence" ? e.evidenceFile : null;
    if (!file) throw new HttpError(404, "Image not found");
    res.setHeader("Cache-Control", "private, max-age=300"); res.type("image/jpeg").sendFile(path.join(EVIDENCE_DIR, file));
  } catch (e) { next(e); }
});

liveRouter.patch("/:id/review", requireAuth, requireRole("ADMINISTRATOR"), async (req, res, next) => {
  try {
    const d = z.object({ status: z.enum(["UNDER_REVIEW", "VERIFIED", "REJECTED"]), remarks: z.string().max(1000).optional() }).parse(req.body);
    if (d.status === "REJECTED" && !d.remarks?.trim()) throw new HttpError(400, "Remarks are required when rejecting evidence");
    const cur = await prisma.liveEvidence.findUnique({ where: { id: req.params.id } });
    if (!cur) throw new HttpError(404, "Evidence not found");
    const e = await prisma.liveEvidence.update({ where: { id: cur.id }, data: { status: d.status, adminRemarks: d.remarks, verifiedById: req.user!.id, verifiedAt: new Date() }, include: inc });
    await audit(req.user!.id, "liveproof.review", "LiveEvidence", e.id, { status: d.status, remarks: d.remarks });
    await notify(e.volunteerId, "LiveProof update", `Evidence ${e.ref} is now ${d.status.replace("_", " ").toLowerCase()}.`);
    res.json({ evidence: view(e) });
  } catch (e) { next(e); }
});

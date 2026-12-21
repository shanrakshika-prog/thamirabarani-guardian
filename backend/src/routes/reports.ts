import { Router } from "express";
import { z } from "zod";
import { ReportStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole, HttpError } from "../middleware/auth";
import { upload, saveImage } from "../lib/upload";
import { bbox, km } from "../lib/geo";
import { score } from "../lib/priority";
import { audit } from "../lib/audit";
import { notifyMany, adminIds } from "../lib/notify";

export const reportRouter = Router();
const body = z.object({
  latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180),
  category: z.enum(["PLASTIC", "FOOD", "TEXTILE", "RELIGIOUS", "MEDICAL", "HAZARDOUS", "MIXED", "OTHER"]),
  description: z.string().max(1000).optional(), address: z.string().max(300).optional(),
  wasteVolume: z.coerce.number().int().min(1).max(5).default(1), confirmDuplicate: z.coerce.boolean().optional(),
});

reportRouter.post("/", requireAuth, upload.single("photo"), async (req, res, next) => {
  try {
    const d = body.parse(req.body);
    const b = bbox(d.latitude, d.longitude, 0.05);
    const recent = await prisma.pollutionReport.findMany({ where: { category: d.category, createdAt: { gte: new Date(Date.now() - 7 * 864e5) }, location: { latitude: b.lat, longitude: b.lng } }, include: { location: true } });
    const dup = recent.find((r) => km(d.latitude, d.longitude, r.location.latitude, r.location.longitude) <= 0.03);
    if (dup && !d.confirmDuplicate) return res.status(409).json({ error: "A similar report exists within 30 m in the last 7 days", duplicateOf: dup.id });
    const url = await saveImage(req.file);
    const loc = await prisma.pollutionLocation.create({ data: { latitude: d.latitude, longitude: d.longitude, label: d.address } });
    const report = await prisma.pollutionReport.create({ data: { reporterId: req.user!.id, locationId: loc.id, description: d.description ?? "", photoUrls: [url], category: d.category, address: d.address, wasteVolume: d.wasteVolume, priority: await score({ ...d }) } });
    // Recurrence: a new report near a location cleaned by a completed campaign.
    const prev = await prisma.campaign.findFirst({ where: { status: "COMPLETED", location: { latitude: b.lat, longitude: b.lng } }, include: { location: true } });
    if (prev && km(d.latitude, d.longitude, prev.location.latitude, prev.location.longitude) <= 0.05) {
      await prisma.pollutionReport.update({ where: { id: report.id }, data: { recurrence: true, recurrenceCampaignId: prev.id } });
      await notifyMany(await adminIds(), "Recurring pollution", `New report near a location cleaned by "${prev.title}". Consider a follow-up inspection.`);
    }
    await audit(req.user!.id, "report.create", "PollutionReport", report.id);
    res.status(201).json({ report });
  } catch (e) { next(e); }
});

reportRouter.get("/mine", requireAuth, async (req, res, next) => {
  try { res.json({ items: await prisma.pollutionReport.findMany({ where: { reporterId: req.user!.id }, include: { location: true }, orderBy: { createdAt: "desc" } }) }); } catch (e) { next(e); }
});
reportRouter.get("/:id", requireAuth, async (req, res, next) => {
  try {
    const r = await prisma.pollutionReport.findUnique({ where: { id: req.params.id }, include: { location: true } });
    if (!r || (r.reporterId !== req.user!.id && req.user!.role !== "ADMINISTRATOR" && r.status === "SUBMITTED")) throw new HttpError(404, "Report not found");
    res.json({ report: r });
  } catch (e) { next(e); }
});

// Map feed: verified+ reports for everyone logged in; unverified only for admins ("where authorized").
reportRouter.get("/", requireAuth, async (req, res, next) => {
  try {
    const admin = req.user!.role === "ADMINISTRATOR";
    const q = z.object({ category: z.string().optional(), status: z.string().optional() }).parse(req.query);
    const hidden: ReportStatus[] = ["SUBMITTED", "UNDER_VERIFICATION"];
    const items = await prisma.pollutionReport.findMany({ where: { ...(admin ? {} : { OR: [{ status: { notIn: hidden } }, { reporterId: req.user!.id }] }), ...(q.category ? { category: q.category as any } : {}), ...(q.status ? { status: q.status as any } : {}) }, include: { location: true }, take: 1000 });
    const cfg = await prisma.priorityConfig.upsert({ where: { id: 1 }, update: {}, create: {} });
    res.json({ items: items.map((r) => ({ id: r.id, lat: r.location.latitude, lng: r.location.longitude, category: r.category, status: r.status, priority: r.priority, hotspot: r.priority >= cfg.hotspotThreshold, weight: r.priority, mine: r.reporterId === req.user!.id })) });
  } catch (e) { next(e); }
});

reportRouter.patch("/:id/status", requireAuth, requireRole("ADMINISTRATOR"), async (req, res, next) => {
  try {
    const { status } = z.object({ status: z.nativeEnum(ReportStatus) }).parse(req.body);
    const r = await prisma.pollutionReport.update({ where: { id: req.params.id }, data: { status } });
    await prisma.notification.create({ data: { userId: r.reporterId, title: "Report update", body: `Your report is now ${status.replace(/_/g, " ").toLowerCase()}.` } });
    await audit(req.user!.id, "report.status", "PollutionReport", r.id, { status });
    res.json({ report: r });
  } catch (e) { next(e); }
});

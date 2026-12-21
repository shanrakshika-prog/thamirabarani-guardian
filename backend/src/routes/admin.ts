import { Router, Response } from "express";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole, HttpError } from "../middleware/auth";
import { audit } from "../lib/audit";
import { notify, notifyMany } from "../lib/notify";
import { bbox, km } from "../lib/geo";

export const adminCenter = Router();
adminCenter.use(requireAuth, requireRole("ADMINISTRATOR"));
const ah = (fn: (req: any, res: Response) => Promise<unknown>) => (req: any, res: Response, next: any) => fn(req, res).catch(next);

adminCenter.get("/stats", ah(async (_q, res) => {
  const cfg = await prisma.priorityConfig.upsert({ where: { id: 1 }, update: {}, create: {} });
  const now = new Date(), vis = { in: ["VERIFIED", "PRIORITIZED", "CAMPAIGN_ASSIGNED", "CLEANING_IN_PROGRESS", "CLEANING_COMPLETED", "CLOSED"] as any };
  const [users, volunteers, groups, orgs, reports, verified, hotspots, active, upcoming, completed, hours, certs, waste] = await Promise.all([
    prisma.user.count(), prisma.participant.groupBy({ by: ["userId"] }).then((r) => r.length), prisma.group.count(), prisma.organization.count({ where: { verified: true } }),
    prisma.pollutionReport.count(), prisma.pollutionReport.count({ where: { status: vis } }), prisma.pollutionReport.count({ where: { status: vis, priority: { gte: cfg.hotspotThreshold } } }),
    prisma.campaign.count({ where: { status: { in: ["RESERVED", "ONGOING"] } } }), prisma.campaign.count({ where: { startsAt: { gt: now }, status: { in: ["PUBLISHED", "RESERVED"] } } }), prisma.campaign.count({ where: { status: "COMPLETED" } }),
    prisma.attendance.aggregate({ _sum: { hours: true }, where: { verified: true } }), prisma.certificate.count({ where: { status: "ISSUED" } }),
    prisma.completionReport.aggregate({ _sum: { wasteKg: true }, _count: { wasteKg: true }, where: { status: "VERIFIED" } })]);
  res.json({ users, individualVolunteers: volunteers, groups, verifiedOrganizations: orgs, reports, verifiedReports: verified, highPriorityHotspots: hotspots, activeCampaigns: active, upcomingCampaigns: upcoming,
    completedCampaigns: completed, volunteerParticipants: volunteers, verifiedVolunteerHours: hours._sum.hours ?? 0, certificatesIssued: certs,
    measuredWasteKg: { value: waste._sum.wasteKg ?? 0, basis: `measured on ${waste._count.wasteKg} verified completion reports; unmeasured campaigns are excluded, not estimated` } });
}));

// Users & groups
adminCenter.get("/users", ah(async (req, res) => {
  const { q, status } = z.object({ q: z.string().optional(), status: z.enum(["ACTIVE", "SUSPENDED"]).optional() }).parse(req.query);
  res.json({ items: await prisma.user.findMany({ where: { ...(status ? { status } : {}), ...(q ? { OR: [{ email: { contains: q, mode: "insensitive" } }, { profile: { fullName: { contains: q, mode: "insensitive" } } }] } : {}) },
    select: { id: true, email: true, role: true, status: true, createdAt: true, profile: { select: { fullName: true, district: true } }, _count: { select: { reports: true, memberships: true, participations: true, certificates: true } } }, orderBy: { createdAt: "desc" }, take: 100 }) });
}));
adminCenter.post("/users/:id/suspend", ah(async (req, res) => {
  const { suspend, reason } = z.object({ suspend: z.boolean(), reason: z.string().min(5) }).parse(req.body);
  const u = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!u || u.role === "ADMINISTRATOR") throw new HttpError(400, "Administrators cannot be suspended here");
  await prisma.user.update({ where: { id: u.id }, data: { status: suspend ? "SUSPENDED" : "ACTIVE", suspendedReason: suspend ? reason : null } });
  await audit(req.user.id, suspend ? "user.suspend" : "user.restore", "User", u.id, { reason }); res.json({ ok: true });
}));
adminCenter.get("/groups", ah(async (_q, res) => res.json({ items: await prisma.group.findMany({ include: { leader: { select: { email: true, profile: { select: { fullName: true } } } }, organization: true, _count: { select: { members: true, campaigns: true } } }, orderBy: { createdAt: "desc" }, take: 200 }) })));
adminCenter.post("/groups/:id/suspend", ah(async (req, res) => {
  const { suspend, reason } = z.object({ suspend: z.boolean(), reason: z.string().min(5) }).parse(req.body);
  const g = await prisma.group.update({ where: { id: req.params.id }, data: { suspended: suspend } });
  await notify(g.leaderId, suspend ? "Group suspended" : "Group restored", reason); await audit(req.user.id, suspend ? "group.suspend" : "group.restore", "Group", g.id, { reason }); res.json({ ok: true });
}));
adminCenter.post("/groups/:id/verify", ah(async (req, res) => {
  const g = await prisma.group.update({ where: { id: req.params.id }, data: { verified: true } });
  if (g.organizationId) await prisma.organization.update({ where: { id: g.organizationId }, data: { verified: true } });
  await audit(req.user.id, "group.verify", "Group", g.id); res.json({ ok: true });
}));
adminCenter.get("/organizations", ah(async (_q, res) => res.json({ items: await prisma.organization.findMany({ include: { _count: { select: { groups: true, profiles: true } } } }) })));
adminCenter.post("/organizations/:id/verify", ah(async (req, res) => { await prisma.organization.update({ where: { id: req.params.id }, data: { verified: true } }); await audit(req.user.id, "organization.verify", "Organization", req.params.id); res.json({ ok: true }); }));
adminCenter.get("/groups/:id/history", ah(async (req, res) => res.json({ campaigns: await prisma.campaign.findMany({ where: { groupId: req.params.id }, include: { completion: true, _count: { select: { participants: true, certificates: true } } }, orderBy: { startsAt: "desc" } }) })));

// Reports
adminCenter.get("/reports", ah(async (req, res) => {
  const q = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), category: z.string().optional(), status: z.string().optional(), minPriority: z.coerce.number().optional(), district: z.string().optional() }).parse(req.query);
  res.json({ items: await prisma.pollutionReport.findMany({ where: { mergedIntoId: null, ...(q.category ? { category: q.category as any } : {}), ...(q.status ? { status: q.status as any } : {}), ...(q.minPriority ? { priority: { gte: q.minPriority } } : {}),
    ...((q.from || q.to) ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}), ...(q.district ? { location: { district: q.district } } : {}) }, include: { location: true, reporter: { select: { email: true } } }, orderBy: { createdAt: "desc" }, take: 200 }) });
}));
adminCenter.patch("/reports/:id/priority", ah(async (req, res) => { const { priority } = z.object({ priority: z.number().min(0) }).parse(req.body); const r = await prisma.pollutionReport.update({ where: { id: req.params.id }, data: { priority } }); await audit(req.user.id, "report.priority", "PollutionReport", r.id, { priority }); res.json({ report: r }); }));
adminCenter.get("/reports/:id/duplicates", ah(async (req, res) => {
  const r = await prisma.pollutionReport.findUnique({ where: { id: req.params.id }, include: { location: true } }); if (!r) throw new HttpError(404, "Not found");
  const b = bbox(r.location.latitude, r.location.longitude, 0.05);
  const c = await prisma.pollutionReport.findMany({ where: { id: { not: r.id }, mergedIntoId: null, category: r.category, location: { latitude: b.lat, longitude: b.lng } }, include: { location: true } });
  res.json({ items: c.filter((x) => km(r.location.latitude, r.location.longitude, x.location.latitude, x.location.longitude) <= 0.05) });
}));
adminCenter.post("/reports/:id/merge", ah(async (req, res) => {
  const { intoId } = z.object({ intoId: z.string() }).parse(req.body); if (intoId === req.params.id) throw new HttpError(400, "Cannot merge a report into itself");
  await prisma.$transaction(async (tx) => {
    const [a, t] = await Promise.all([tx.pollutionReport.findUnique({ where: { id: req.params.id } }), tx.pollutionReport.findUnique({ where: { id: intoId } })]);
    if (!a || !t) throw new HttpError(404, "Report not found");
    await tx.pollutionReport.update({ where: { id: t.id }, data: { photoUrls: [...t.photoUrls, ...a.photoUrls], priority: t.priority + 1 } });
    await tx.pollutionReport.update({ where: { id: a.id }, data: { mergedIntoId: t.id, status: "CLOSED" } });
  });
  await audit(req.user.id, "report.merge", "PollutionReport", req.params.id, { intoId }); res.json({ ok: true });
}));

// Campaign control & safety
adminCenter.patch("/campaigns/:id", ah(async (req, res) => {
  const d = z.object({ title: z.string().min(5), description: z.string(), capacity: z.number().int().min(1), safetyInstructions: z.string().min(5), emergencyContact: z.string(), timeSlots: z.array(z.string()) }).partial().parse(req.body);
  const c = await prisma.campaign.update({ where: { id: req.params.id }, data: d }); await audit(req.user.id, "campaign.edit", "Campaign", c.id); res.json({ campaign: c });
}));
adminCenter.post("/campaigns/:id/suspend", ah(async (req, res) => {
  const { suspend, reason } = z.object({ suspend: z.boolean(), reason: z.string().min(5) }).parse(req.body);
  const c = await prisma.campaign.findUnique({ where: { id: req.params.id }, include: { participants: true, group: true } }); if (!c) throw new HttpError(404, "Not found");
  if (suspend && ["COMPLETED", "CANCELLED", "SUSPENDED"].includes(c.status)) throw new HttpError(409, "Campaign cannot be suspended in its current state");
  if (!suspend && c.status !== "SUSPENDED") throw new HttpError(409, "Campaign is not suspended");
  await prisma.campaign.update({ where: { id: c.id }, data: suspend ? { status: "SUSPENDED", statusBeforeSuspend: c.status, suspendedReason: reason } : { status: c.statusBeforeSuspend ?? "PUBLISHED", suspendedReason: null } });
  await notifyMany([...c.participants.map((p) => p.userId), ...(c.group ? [c.group.leaderId] : [])], suspend ? "Campaign suspended for safety" : "Campaign resumed", `${c.title}: ${reason}`);
  await audit(req.user.id, suspend ? "campaign.suspend" : "campaign.resume", "Campaign", c.id, { reason }); res.json({ ok: true });
}));
adminCenter.post("/campaigns/:id/reopen-location", ah(async (req, res) => { // follow-up cleaning: make reports available for a new campaign
  const c = await prisma.campaign.findUnique({ where: { id: req.params.id } }); if (!c || c.status !== "COMPLETED") throw new HttpError(409, "Only completed campaigns can be reopened for follow-up");
  const n = await prisma.pollutionReport.updateMany({ where: { campaignId: c.id }, data: { status: "VERIFIED", campaignId: null } });
  await audit(req.user.id, "campaign.reopen_location", "Campaign", c.id, { reports: n.count }); res.json({ reopened: n.count });
}));
adminCenter.get("/attendance/pending", ah(async (_q, res) => res.json({ items: await prisma.attendance.findMany({ where: { verified: false, checkOutAt: { not: null } }, include: { participant: { include: { campaign: { select: { title: true } }, user: { select: { profile: { select: { fullName: true } } } } } } }, take: 200 }) })));
adminCenter.get("/completions/pending", ah(async (_q, res) => res.json({ items: await prisma.completionReport.findMany({ where: { status: "SUBMITTED" }, include: { campaign: { select: { title: true, group: { select: { name: true } } } } } }) })));
adminCenter.get("/certificates", ah(async (_q, res) => res.json({ items: await prisma.certificate.findMany({ include: { user: { select: { profile: { select: { fullName: true } } } }, campaign: { select: { title: true } } }, orderBy: { issuedAt: "desc" }, take: 200 }) })));
adminCenter.get("/participation-requests", ah(async (_q, res) => res.json({ items: await prisma.participationRequest.findMany({ include: { campaign: { select: { title: true } } }, orderBy: { createdAt: "desc" }, take: 200 }) })));

// Analytics: only counts and measured sums are reported; nothing is estimated.
adminCenter.get("/analytics", ah(async (_q, res) => {
  const [monthly, weekly, district, groupWise, categories, rec, completions] = await Promise.all([
    prisma.$queryRaw`SELECT to_char(date_trunc('month',"createdAt"),'YYYY-MM') m, count(*)::int n FROM "PollutionReport" GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`SELECT to_char(date_trunc('week',"startsAt"),'YYYY-MM-DD') w, count(*)::int n FROM "Campaign" WHERE status<>'DRAFT' GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`SELECT coalesce(l.district,'Unspecified') district, count(*)::int reports FROM "PollutionReport" r JOIN "PollutionLocation" l ON l.id=r."locationId" GROUP BY 1 ORDER BY 2 DESC`,
    prisma.$queryRaw`SELECT g.name, count(DISTINCT c.id)::int campaigns, count(DISTINCT cert.id)::int certificates, coalesce(sum(a.hours) FILTER (WHERE a.verified),0)::float verified_hours FROM "Group" g LEFT JOIN "Campaign" c ON c."groupId"=g.id AND c.status='COMPLETED' LEFT JOIN "Certificate" cert ON cert."campaignId"=c.id LEFT JOIN "Participant" p ON p."campaignId"=c.id LEFT JOIN "Attendance" a ON a."participantId"=p.id GROUP BY g.id ORDER BY 3 DESC LIMIT 50`,
    prisma.pollutionReport.groupBy({ by: ["category"], _count: true }),
    prisma.pollutionReport.count({ where: { recurrence: true } }),
    prisma.completionReport.findMany({ where: { status: "VERIFIED" }, select: { campaignId: true, wasteKg: true, beforePhotos: true, afterPhotos: true, actualDate: true, campaign: { select: { title: true } } } })]);
  const done = await prisma.campaign.count({ where: { status: "COMPLETED" } }), all = await prisma.campaign.count({ where: { status: { in: ["COMPLETED", "CANCELLED", "SUSPENDED", "COMPLETION_SUBMITTED", "ONGOING"] } } });
  res.json({ monthlyReports: monthly, weeklyCampaigns: weekly, districtActivity: district, groupContributions: groupWise, categoryDistribution: categories.map((c) => ({ category: c.category, count: c._count })),
    recurringIncidents: rec, completionRate: all ? done / all : null, beforeAfter: completions, note: "wasteKg values are measured by group leaders and verified by an administrator; null means not measured." });
}));
adminCenter.get("/recurrences", ah(async (_q, res) => res.json({ items: await prisma.pollutionReport.findMany({ where: { recurrence: true }, include: { location: true }, orderBy: { createdAt: "desc" } }) })));

// Exports
const csv = (rows: Record<string, unknown>[]) => { if (!rows.length) return ""; const k = Object.keys(rows[0]); const e = (v: unknown) => { let s = v instanceof Date ? v.toISOString() : String(v ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; }; return [k.join(","), ...rows.map((r) => k.map((c) => e(r[c])).join(","))].join("\n"); };
adminCenter.get("/export/:kind.csv", ah(async (req, res) => {
  let rows: Record<string, unknown>[] = [];
  if (req.params.kind === "reports") rows = (await prisma.pollutionReport.findMany({ include: { location: true } })).map((r) => ({ id: r.id, category: r.category, status: r.status, priority: r.priority, lat: r.location.latitude, lng: r.location.longitude, createdAt: r.createdAt }));
  else if (req.params.kind === "campaigns") rows = (await prisma.campaign.findMany({ include: { group: true, completion: true } })).map((c) => ({ id: c.id, title: c.title, status: c.status, group: c.group?.name, startsAt: c.startsAt, measuredWasteKg: c.completion?.wasteKg ?? "" }));
  else if (req.params.kind === "certificates") rows = (await prisma.certificate.findMany()).map((c) => ({ serial: c.serial, status: c.status, hours: c.hours, issuedAt: c.issuedAt }));
  else throw new HttpError(404, "Unknown export");
  await audit(req.user.id, "export", req.params.kind); res.type("text/csv").attachment(`${req.params.kind}.csv`).send(csv(rows));
}));
adminCenter.get("/export/summary.pdf", ah(async (req, res) => {
  const s = await prisma.$transaction([prisma.pollutionReport.count(), prisma.campaign.count({ where: { status: "COMPLETED" } }), prisma.certificate.count({ where: { status: "ISSUED" } }), prisma.completionReport.aggregate({ _sum: { wasteKg: true }, where: { status: "VERIFIED" } })]);
  const d = new PDFDocument({ margin: 50 }); res.type("pdf").attachment("summary.pdf"); d.pipe(res);
  d.fontSize(20).text("Thamirabarani Guardian: Impact Summary").fontSize(11).text(`Generated ${new Date().toISOString()}`).moveDown();
  d.text(`Reports: ${s[0]}\nCompleted campaigns: ${s[1]}\nCertificates issued: ${s[2]}\nMeasured waste collected (verified, measured only): ${s[3]._sum.wasteKg ?? 0} kg`); d.end();
}));

adminCenter.get("/audit-logs", ah(async (req, res) => {
  const q = z.object({ action: z.string().optional(), actorId: z.string().optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
  res.json({ items: await prisma.auditLog.findMany({ where: { ...(q.action ? { action: { contains: q.action } } : {}), ...(q.actorId ? { actorId: q.actorId } : {}) }, orderBy: { createdAt: "desc" }, take: 50, skip: (q.page - 1) * 50, include: { actor: { select: { email: true } } } }) });
}));
adminCenter.get("/settings", ah(async (_q, res) => res.json({ priority: await prisma.priorityConfig.upsert({ where: { id: 1 }, update: {}, create: {} }) })));
adminCenter.put("/settings", ah(async (req, res) => {
  const d = z.object({ wReports: z.number(), wVolume: z.number(), wHazard: z.number(), wImpact: z.number(), wRepeat: z.number(), hotspotThreshold: z.number() }).parse(req.body);
  const p = await prisma.priorityConfig.upsert({ where: { id: 1 }, update: d, create: d }); await audit(req.user.id, "settings.priority", "PriorityConfig", "1", d); res.json({ priority: p });
}));
adminCenter.post("/broadcast", ah(async (req, res) => {
  const { title, body, role } = z.object({ title: z.string().min(3), body: z.string().min(3), role: z.enum(["PUBLIC_USER", "VOLUNTEER", "GROUP_LEADER", "ADMINISTRATOR"]).optional() }).parse(req.body);
  const ids = (await prisma.user.findMany({ where: { status: "ACTIVE", ...(role ? { role } : {}) }, select: { id: true } })).map((u) => u.id); await notifyMany(ids, title, body); await audit(req.user.id, "broadcast", "Notification", undefined, { count: ids.length }); res.json({ sent: ids.length });
}));

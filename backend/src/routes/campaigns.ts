import { Router } from "express";
import multer from "multer";
import QRCode from "qrcode";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole, HttpError } from "../middleware/auth";
import { saveImage } from "../lib/upload";
import { notify, notifyMany, adminIds } from "../lib/notify";
import { audit } from "../lib/audit";

export const campaignRouter = Router();
campaignRouter.use(requireAuth);
const admin = requireRole("ADMINISTRATOR");
const SER = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

async function leaderOrAdmin(userId: string, role: string, campaignId: string) {
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { group: true } });
  if (!c) throw new HttpError(404, "Campaign not found");
  if (role !== "ADMINISTRATOR" && c.group?.leaderId !== userId) throw new HttpError(403, "Only the organizing leader can do this");
  return c;
}
const overlap = (locationId: string, s: Date, e: Date, exceptId?: string) => prisma.campaign.findFirst({ where: { locationId, groupId: { not: null }, status: { in: ["RESERVED", "ONGOING"] }, startsAt: { lt: e }, endsAt: { gt: s }, ...(exceptId ? { id: { not: exceptId } } : {}) } });

// ---- Admin: publish a campaign from verified reports ----
campaignRouter.post("/", admin, async (req, res, next) => {
  try {
    const d = z.object({ title: z.string().min(5), description: z.string().optional(), reportIds: z.array(z.string()).min(1), startsAt: z.coerce.date(), endsAt: z.coerce.date(),
      capacity: z.number().int().min(1), safetyInstructions: z.string().min(5), timeSlots: z.array(z.string()).min(1), allowWeekday: z.boolean().default(false) }).parse(req.body);
    const day = d.startsAt.getDay();
    if (!d.allowWeekday && day !== 0 && day !== 6) throw new HttpError(400, "Primary cleaning days are Saturday and Sunday. Set allowWeekday for an additional date.");
    if (d.endsAt <= d.startsAt) throw new HttpError(400, "End must be after start");
    const reports = await prisma.pollutionReport.findMany({ where: { id: { in: d.reportIds }, status: { in: ["VERIFIED", "PRIORITIZED"] } } });
    if (!reports.length) throw new HttpError(400, "Only verified or prioritized reports can be published as a campaign");
    const top = reports.reduce((a, b) => (b.priority > a.priority ? b : a));
    const cfg = await prisma.priorityConfig.upsert({ where: { id: 1 }, update: {}, create: {} });
    const campaign = await prisma.$transaction(async (tx) => {
      const c = await tx.campaign.create({ data: { title: d.title, description: d.description, locationId: top.locationId, startsAt: d.startsAt, endsAt: d.endsAt, capacity: d.capacity,
        safetyInstructions: d.safetyInstructions, timeSlots: d.timeSlots, wasteCategory: top.category, priorityLevel: top.priority >= cfg.hotspotThreshold ? "HIGH" : "NORMAL", status: "PUBLISHED", createdById: req.user!.id } });
      await tx.pollutionReport.updateMany({ where: { id: { in: reports.map((r) => r.id) } }, data: { campaignId: c.id, status: "CAMPAIGN_ASSIGNED" } });
      return c;
    });
    const leaders = await prisma.user.findMany({ where: { role: "GROUP_LEADER" }, select: { id: true } });
    await notifyMany(leaders.map((l) => l.id), "New campaign available", `${campaign.title} is open for group reservation.`);
    await audit(req.user!.id, "campaign.publish", "Campaign", campaign.id);
    res.status(201).json({ campaign });
  } catch (e) { next(e); }
});

// ---- Admin: review reservations ----
campaignRouter.get("/reservations/pending", admin, async (_req, res, next) => {
  try { res.json({ items: await prisma.campaignReservation.findMany({ where: { status: "PENDING" }, include: { campaign: true, group: true }, orderBy: { createdAt: "asc" } }) }); } catch (e) { next(e); }
});
campaignRouter.post("/reservations/:rid/decision", admin, async (req, res, next) => {
  try {
    const { decision, note } = z.object({ decision: z.enum(["APPROVE", "REJECT", "RESCHEDULE"]), note: z.string().optional() }).parse(req.body);
    const r = await prisma.$transaction(async (tx) => {
      const r = await tx.campaignReservation.findUnique({ where: { id: req.params.rid }, include: { campaign: true, group: true } });
      if (!r || r.status !== "PENDING") throw new HttpError(404, "Pending reservation not found");
      if (decision === "APPROVE") {
        if (r.campaign.status !== "PUBLISHED") throw new HttpError(409, "Campaign is no longer available");
        const s = r.preferredStart ?? r.campaign.startsAt, e = r.preferredEnd ?? r.campaign.endsAt;
        const clash = await tx.campaign.findFirst({ where: { locationId: r.campaign.locationId, groupId: { not: null }, status: { in: ["RESERVED", "ONGOING"] }, startsAt: { lt: e }, endsAt: { gt: s } } });
        if (clash) throw new HttpError(409, "This location is already assigned for an overlapping time");
        await tx.campaign.update({ where: { id: r.campaignId }, data: { groupId: r.groupId, startsAt: s, endsAt: e, status: "RESERVED" } });
        await tx.campaignReservation.updateMany({ where: { campaignId: r.campaignId, id: { not: r.id }, status: "PENDING" }, data: { status: "REJECTED", adminNote: "Another group was approved" } });
      }
      return tx.campaignReservation.update({ where: { id: r.id }, data: { status: decision === "APPROVE" ? "APPROVED" : decision === "REJECT" ? "REJECTED" : "RESCHEDULE_REQUESTED", adminNote: note } });
    }, SER);
    const g = await prisma.group.findUniqueOrThrow({ where: { id: r.groupId } });
    await notify(g.leaderId, "Reservation update", `Your reservation was ${r.status.replace(/_/g, " ").toLowerCase()}.${note ? " Note: " + note : ""}`);
    await audit(req.user!.id, `reservation.${decision.toLowerCase()}`, "CampaignReservation", r.id);
    res.json({ reservation: r });
  } catch (e) { next(e); }
});

// ---- Listings and details (all signed-in users) ----
campaignRouter.get("/", async (req, res, next) => {
  try {
    const view = z.enum(["week", "upcoming", "high", "available", "reserved", "ongoing", "completed"]).default("upcoming").parse(req.query.view ?? "upcoming");
    const now = new Date(), wk = new Date(Date.now() + 7 * 864e5);
    const where: Prisma.CampaignWhereInput = { status: { not: "DRAFT" }, ...({
      week: { startsAt: { gte: now, lte: wk }, status: { in: ["PUBLISHED", "RESERVED"] } }, upcoming: { startsAt: { gte: now }, status: { in: ["PUBLISHED", "RESERVED"] } },
      high: { priorityLevel: "HIGH", status: { in: ["PUBLISHED", "RESERVED"] } }, available: { status: "PUBLISHED" }, reserved: { status: "RESERVED" }, ongoing: { status: "ONGOING" },
      completed: { status: "COMPLETED" } } as Record<string, Prisma.CampaignWhereInput>)[view] };
    const items = await prisma.campaign.findMany({ where, orderBy: { startsAt: "asc" }, take: 100, include: { location: true, group: { select: { name: true, leader: { select: { profile: { select: { fullName: true } } } } } }, _count: { select: { participants: true } } } });
    res.json({ items: items.map((c) => ({ id: c.id, title: c.title, status: c.status, priority: c.priorityLevel, startsAt: c.startsAt, endsAt: c.endsAt, timeSlots: c.timeSlots, lat: c.location.latitude, lng: c.location.longitude,
      group: c.group?.name ?? null, leader: c.group?.leader.profile?.fullName ?? null, slotsLeft: Math.max(0, (c.capacity ?? 0) - c._count.participants) })) });
  } catch (e) { next(e); }
});
campaignRouter.get("/mine", async (req, res, next) => {
  try {
    const items = await prisma.campaign.findMany({ where: { group: { leaderId: req.user!.id } }, orderBy: { startsAt: "asc" }, include: { _count: { select: { participants: true, requests: { where: { status: "PENDING" } } } } } });
    res.json({ items });
  } catch (e) { next(e); }
});
campaignRouter.get("/participations/mine", async (req, res, next) => {
  try { res.json({ items: await prisma.participationRequest.findMany({ where: { userId: req.user!.id }, include: { campaign: { select: { id: true, title: true, startsAt: true, status: true } } }, orderBy: { createdAt: "desc" } }),
    tickets: await prisma.participant.findMany({ where: { userId: req.user!.id }, select: { campaignId: true, qrToken: true, attendance: true } }) }); } catch (e) { next(e); }
});
campaignRouter.get("/:id", async (req, res, next) => {
  try {
    const c = await prisma.campaign.findUnique({ where: { id: req.params.id }, include: { location: true, reservations: { where: { group: { leaderId: req.user!.id } } }, group: { select: { name: true, location: true, leader: { select: { profile: { select: { fullName: true } } } } } }, _count: { select: { participants: true } } } });
    if (!c || c.status === "DRAFT") throw new HttpError(404, "Campaign not found");
    const mine = await prisma.participationRequest.findUnique({ where: { campaignId_userId: { campaignId: c.id, userId: req.user!.id } } });
    res.json({ campaign: c, slotsLeft: Math.max(0, (c.capacity ?? 0) - c._count.participants), myRequest: mine?.status ?? null });
  } catch (e) { next(e); }
});
campaignRouter.get("/:id/qr", async (req, res, next) => {
  try { await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id); res.type("png").send(await QRCode.toBuffer(`${process.env.CLIENT_ORIGIN}/campaigns/${req.params.id}`, { width: 400 })); } catch (e) { next(e); }
});

// ---- Group leader: reserve ----
campaignRouter.post("/:id/reservations", async (req, res, next) => {
  try {
    const d = z.object({ groupId: z.string(), preferredStart: z.coerce.date(), preferredEnd: z.coerce.date(), slot: z.string(), expectedVolunteers: z.number().int().min(1) }).parse(req.body);
    const [c, g] = await Promise.all([prisma.campaign.findUnique({ where: { id: req.params.id } }), prisma.group.findUnique({ where: { id: d.groupId } })]);
    if (!c || c.status !== "PUBLISHED") throw new HttpError(409, "Campaign is not available for reservation");
    if (g?.suspended) throw new HttpError(403, "This group is suspended");
    if (!g || g.leaderId !== req.user!.id) throw new HttpError(403, "You can only reserve for a group you lead");
    if (d.preferredEnd <= d.preferredStart) throw new HttpError(400, "End must be after start");
    if (await overlap(c.locationId, d.preferredStart, d.preferredEnd)) throw new HttpError(409, "This location is already assigned for an overlapping time");
    const r = await prisma.campaignReservation.upsert({ where: { campaignId_groupId: { campaignId: c.id, groupId: g.id } }, update: { ...d, status: "PENDING", reservedById: req.user!.id }, create: { ...d, campaignId: c.id, groupId: g.id, reservedById: req.user!.id } });
    await notifyMany(await adminIds(), "Reservation to review", `${g.name} requested ${c.title}.`);
    res.status(201).json({ reservation: r });
  } catch (e) { next(e); }
});

// ---- Participation: independent of group membership ----
campaignRouter.post("/:id/join", async (req, res, next) => {
  try {
    const out = await prisma.$transaction(async (tx) => {
      const c = await tx.campaign.findUnique({ where: { id: req.params.id }, include: { group: true } });
      if (!c || !c.group || !["RESERVED", "ONGOING"].includes(c.status)) throw new HttpError(409, "This campaign is not open for participation");
      const ex = await tx.participationRequest.findUnique({ where: { campaignId_userId: { campaignId: c.id, userId: req.user!.id } } });
      if (ex && ["PENDING", "ACCEPTED", "WAITLISTED"].includes(ex.status)) throw new HttpError(409, "You already have an active request");
      const full = (await tx.participant.count({ where: { campaignId: c.id } })) >= (c.capacity ?? 0);
      const status = full ? "WAITLISTED" : "PENDING";
      await tx.participationRequest.upsert({ where: { campaignId_userId: { campaignId: c.id, userId: req.user!.id } }, update: { status }, create: { campaignId: c.id, userId: req.user!.id, status } });
      return { c, status };
    }, SER);
    await notify(out.c.group!.leaderId, "Participation request", `A volunteer asked to join ${out.c.title}.`);
    res.status(201).json({ status: out.status });
  } catch (e) { next(e); }
});
campaignRouter.delete("/:id/join", async (req, res, next) => {
  try {
    const promoted = await prisma.$transaction(async (tx) => {
      const r = await tx.participationRequest.findUnique({ where: { campaignId_userId: { campaignId: req.params.id, userId: req.user!.id } }, include: { campaign: true } });
      if (!r || ["CANCELLED", "REJECTED"].includes(r.status)) throw new HttpError(404, "No active request");
      const p = await tx.participant.findUnique({ where: { campaignId_userId: { campaignId: r.campaignId, userId: r.userId } }, include: { attendance: true } });
      if (p?.attendance) throw new HttpError(409, "Attendance already recorded");
      if (p) await tx.participant.delete({ where: { id: p.id } });
      await tx.participationRequest.update({ where: { id: r.id }, data: { status: "CANCELLED" } });
      const next = await tx.participationRequest.findFirst({ where: { campaignId: r.campaignId, status: "WAITLISTED" }, orderBy: { createdAt: "asc" } });
      if (p && next) { await tx.participationRequest.update({ where: { id: next.id }, data: { status: "ACCEPTED" } }); await tx.participant.create({ data: { campaignId: r.campaignId, userId: next.userId } }); return { uid: next.userId, title: r.campaign.title }; }
      return null;
    }, SER);
    if (promoted) await notify(promoted.uid, "You are in", `A place opened up and you are confirmed for ${promoted.title}.`);
    res.json({ ok: true });
  } catch (e) { next(e); }
});
campaignRouter.get("/:id/requests", async (req, res, next) => {
  try {
    await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    const status = z.nativeEnum((await import("@prisma/client")).ParticipationStatus).default("PENDING").parse(req.query.status ?? "PENDING");
    res.json({ items: await prisma.participationRequest.findMany({ where: { campaignId: req.params.id, status }, include: { user: { select: { profile: { select: { fullName: true, district: true } } } } }, orderBy: { createdAt: "asc" } }) });
  } catch (e) { next(e); }
});
campaignRouter.post("/:id/requests/decision", async (req, res, next) => { // individual or bulk
  try {
    const c = await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    const { userIds, approve } = z.object({ userIds: z.array(z.string()).min(1), approve: z.boolean() }).parse(req.body);
    const results = await prisma.$transaction(async (tx) => {
      const out: { userId: string; status: string }[] = [];
      for (const userId of userIds) {
        const r = await tx.participationRequest.findUnique({ where: { campaignId_userId: { campaignId: c.id, userId } } });
        if (!r || !["PENDING", "WAITLISTED"].includes(r.status)) continue;
        let status: "ACCEPTED" | "REJECTED" | "WAITLISTED" = approve ? "ACCEPTED" : "REJECTED";
        if (approve && (await tx.participant.count({ where: { campaignId: c.id } })) >= (c.capacity ?? 0)) status = "WAITLISTED";
        await tx.participationRequest.update({ where: { id: r.id }, data: { status } });
        if (status === "ACCEPTED") await tx.participant.upsert({ where: { campaignId_userId: { campaignId: c.id, userId } }, update: {}, create: { campaignId: c.id, userId } }); // never touches GroupMember
        out.push({ userId, status });
      }
      return out;
    }, SER);
    for (const r of results) await notify(r.userId, "Participation update", r.status === "ACCEPTED" ? `You are confirmed for ${c.title} on ${c.startsAt.toDateString()}.` : r.status === "WAITLISTED" ? `${c.title} is full; you are on the waitlist.` : `Your request for ${c.title} was declined.`);
    res.json({ results });
  } catch (e) { next(e); }
});
campaignRouter.get("/:id/participants", async (req, res, next) => {
  try { await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    res.json({ items: await prisma.participant.findMany({ where: { campaignId: req.params.id }, include: { attendance: true, user: { select: { profile: { select: { fullName: true } } } } } }) }); } catch (e) { next(e); }
});

// ---- QR attendance: only the organizing leader or an admin can record it ----
campaignRouter.post("/:id/attendance/scan", async (req, res, next) => {
  try {
    const c = await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    const { qrToken, action } = z.object({ qrToken: z.string(), action: z.enum(["CHECK_IN", "CHECK_OUT"]) }).parse(req.body);
    if (!["RESERVED", "ONGOING"].includes(c.status)) throw new HttpError(409, "Attendance is closed for this campaign");
    const p = await prisma.participant.findFirst({ where: { qrToken, campaignId: c.id }, include: { attendance: true } });
    if (!p) throw new HttpError(404, "QR code is not valid for this campaign");
    if (p.userId === req.user!.id && req.user!.role !== "ADMINISTRATOR") throw new HttpError(403, "You cannot record your own attendance");
    if (action === "CHECK_IN") {
      if (p.attendance) throw new HttpError(409, "Already checked in");
      await prisma.attendance.create({ data: { participantId: p.id } });
      if (c.status === "RESERVED") { await prisma.campaign.update({ where: { id: c.id }, data: { status: "ONGOING" } }); await prisma.pollutionReport.updateMany({ where: { campaignId: c.id }, data: { status: "CLEANING_IN_PROGRESS" } }); }
    } else {
      if (!p.attendance) throw new HttpError(409, "Not checked in yet");
      if (p.attendance.checkOutAt) throw new HttpError(409, "Already checked out");
      const out = new Date();
      await prisma.attendance.update({ where: { id: p.attendance.id }, data: { checkOutAt: out, hours: Math.round(((+out - +p.attendance.checkInAt) / 36e5) * 100) / 100 } });
    }
    await notify(p.userId, "Attendance recorded", action === "CHECK_IN" ? "You are checked in." : "You are checked out.");
    await audit(req.user!.id, `attendance.${action.toLowerCase()}`, "Participant", p.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});
// Manual entry / correction: reason mandatory, change audited with before/after.
campaignRouter.put("/:id/attendance/:userId", async (req, res, next) => {
  try {
    const c = await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    const d = z.object({ checkInAt: z.coerce.date(), checkOutAt: z.coerce.date(), reason: z.string().min(5) }).parse(req.body);
    if (req.params.userId === req.user!.id && req.user!.role !== "ADMINISTRATOR") throw new HttpError(403, "You cannot edit your own attendance");
    if (d.checkOutAt <= d.checkInAt) throw new HttpError(400, "Check-out must be after check-in");
    const p = await prisma.participant.findUnique({ where: { campaignId_userId: { campaignId: c.id, userId: req.params.userId } }, include: { attendance: true } });
    if (!p) throw new HttpError(404, "Not an accepted participant");
    const data = { checkInAt: d.checkInAt, checkOutAt: d.checkOutAt, hours: Math.round(((+d.checkOutAt - +d.checkInAt) / 36e5) * 100) / 100, verified: false };
    await prisma.attendance.upsert({ where: { participantId: p.id }, update: data, create: { participantId: p.id, ...data } });
    await audit(req.user!.id, "attendance.correct", "Participant", p.id, { reason: d.reason, before: p.attendance });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
campaignRouter.post("/:id/attendance/verify", async (req, res, next) => {
  try {
    const c = await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    const { userIds } = z.object({ userIds: z.array(z.string()).optional() }).parse(req.body);
    const n = await prisma.attendance.updateMany({ where: { checkOutAt: { not: null }, participant: { campaignId: c.id, ...(userIds ? { userId: { in: userIds } } : {}) } }, data: { verified: true } });
    await audit(req.user!.id, "attendance.verify", "Campaign", c.id, { count: n.count });
    res.json({ verified: n.count });
  } catch (e) { next(e); }
});

// ---- Completion evidence ----
const evidence = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 12 } }).fields([{ name: "before", maxCount: 6 }, { name: "after", maxCount: 6 }]);
campaignRouter.post("/:id/completion", evidence, async (req, res, next) => {
  try {
    const c = await leaderOrAdmin(req.user!.id, req.user!.role, req.params.id);
    if (c.status !== "ONGOING") throw new HttpError(409, "Completion can be submitted only for an ongoing campaign");
    const d = z.object({ description: z.string().min(10), actualDate: z.coerce.date(), durationHours: z.coerce.number().positive().max(24), wasteKg: z.coerce.number().nonnegative().optional() }).parse(req.body);
    const f = req.files as Record<string, Express.Multer.File[]>;
    if (!f?.before?.length || !f?.after?.length) throw new HttpError(400, "At least one before and one after photograph are required");
    const before = await Promise.all(f.before.map(saveImage)), after = await Promise.all(f.after.map(saveImage));
    const report = await prisma.$transaction(async (tx) => {
      const r = await tx.completionReport.upsert({ where: { campaignId: c.id }, update: { ...d, beforePhotos: before, afterPhotos: after, status: "SUBMITTED", adminNote: null }, create: { campaignId: c.id, submittedById: req.user!.id, ...d, beforePhotos: before, afterPhotos: after } });
      await tx.campaign.update({ where: { id: c.id }, data: { status: "COMPLETION_SUBMITTED" } });
      return r;
    });
    await notifyMany(await adminIds(), "Completion to verify", `${c.title} submitted completion evidence.`);
    res.status(201).json({ report });
  } catch (e) { next(e); }
});
campaignRouter.post("/:id/completion/verify", admin, async (req, res, next) => {
  try {
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().optional() }).parse(req.body);
    const c = await prisma.campaign.findUnique({ where: { id: req.params.id }, include: { group: true, completion: true } });
    if (!c?.completion || c.status !== "COMPLETION_SUBMITTED") throw new HttpError(409, "No completion evidence awaiting verification");
    await prisma.$transaction([
      prisma.completionReport.update({ where: { id: c.completion.id }, data: { status: approve ? "VERIFIED" : "REJECTED", verifiedById: req.user!.id, adminNote: note } }),
      prisma.campaign.update({ where: { id: c.id }, data: { status: approve ? "COMPLETED" : "ONGOING" } }),
      ...(approve ? [prisma.pollutionReport.updateMany({ where: { campaignId: c.id }, data: { status: "CLEANING_COMPLETED" } })] : []),
    ]);
    await notify(c.group!.leaderId, approve ? "Completion approved" : "Completion needs changes", approve ? `${c.title} is verified. You can now approve certificates.` : note ?? "Please resubmit evidence.");
    await audit(req.user!.id, approve ? "completion.verify" : "completion.reject", "Campaign", c.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

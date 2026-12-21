import { Router } from "express";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, HttpError } from "../middleware/auth";
import { audit } from "../lib/audit";

export const groupRouter = Router();
groupRouter.use(requireAuth);
const TYPES = ["NCC", "NSS", "SCHOOL", "COLLEGE", "NGO", "YOUTH_CLUB", "ENVIRONMENTAL_ORG", "INDEPENDENT", "OTHER"] as const;
const form = z.object({ name: z.string().trim().min(3).max(80), type: z.enum(TYPES), description: z.string().max(1000).optional(),
  logoUrl: z.string().url().optional(), location: z.string().max(120).optional(), contactEmail: z.string().email().optional(),
  contactPhone: z.string().regex(/^[0-9+\-\s]{8,15}$/).optional(), privacy: z.enum(["PUBLIC", "PRIVATE"]).default("PUBLIC") });

// Ownership is enforced server-side on every leader action; leaderId is never accepted from the client.
async function ownGroup(userId: string, id: string) {
  const g = await prisma.group.findUnique({ where: { id } });
  if (!g) throw new HttpError(404, "Group not found");
  if (g.leaderId !== userId) throw new HttpError(403, "Only the group leader can do this");
  return g;
}
const MAX_LED = Number(process.env.MAX_GROUPS_PER_LEADER ?? 3);

groupRouter.post("/", async (req, res, next) => {
  try {
    const d = form.parse(req.body), uid = req.user!.id;
    if ((await prisma.group.count({ where: { leaderId: uid } })) >= MAX_LED) throw new HttpError(403, `Leaders may run at most ${MAX_LED} groups`);
    const group = await prisma.$transaction(async (tx) => {
      const g = await tx.group.create({ data: { ...d, leaderId: uid, members: { create: { userId: uid, role: "LEADER" } } } });
      if (req.user!.role === "PUBLIC_USER" || req.user!.role === "VOLUNTEER") await tx.user.update({ where: { id: uid }, data: { role: "GROUP_LEADER" } });
      return g;
    });
    await audit(uid, "group.create", "Group", group.id);
    res.status(201).json({ group });
  } catch (e) { next(e); }
});

groupRouter.get("/", async (req, res, next) => {
  try {
    const { q, type } = z.object({ q: z.string().optional(), type: z.enum(TYPES).optional() }).parse(req.query);
    const items = await prisma.group.findMany({ where: { privacy: "PUBLIC", ...(type ? { type } : {}), ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { location: { contains: q, mode: "insensitive" } }] } : {}) },
      select: { id: true, name: true, logoUrl: true, type: true, location: true, description: true, leader: { select: { profile: { select: { fullName: true } } } }, _count: { select: { members: true } } }, orderBy: { createdAt: "desc" }, take: 50 });
    res.json({ items });
  } catch (e) { next(e); }
});
groupRouter.get("/mine", async (req, res, next) => {
  try { res.json({ items: await prisma.groupMember.findMany({ where: { userId: req.user!.id }, include: { group: true } }) }); } catch (e) { next(e); }
});
groupRouter.get("/:id", async (req, res, next) => {
  try {
    const g = await prisma.group.findUnique({ where: { id: req.params.id }, include: { _count: { select: { members: true } }, leader: { select: { profile: { select: { fullName: true } } } } } });
    if (!g) throw new HttpError(404, "Group not found");
    const member = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: g.id, userId: req.user!.id } } });
    if (g.privacy === "PRIVATE" && !member) throw new HttpError(404, "Group not found");
    const { contactEmail, contactPhone, ...pub } = g;
    res.json({ group: member ? g : pub, isMember: !!member, isLeader: g.leaderId === req.user!.id });
  } catch (e) { next(e); }
});
groupRouter.patch("/:id", async (req, res, next) => {
  try { await ownGroup(req.user!.id, req.params.id); res.json({ group: await prisma.group.update({ where: { id: req.params.id }, data: form.partial().parse(req.body) }) }); } catch (e) { next(e); }
});

// Membership requests
groupRouter.post("/:id/requests", async (req, res, next) => {
  try {
    const g = await prisma.group.findUnique({ where: { id: req.params.id } });
    if (!g || g.privacy === "PRIVATE") throw new HttpError(404, "Group not found");
    await joinRequest(req.user!.id, g.id, g.leaderId);
    res.status(201).json({ ok: true });
  } catch (e) { next(e); }
});
async function joinRequest(userId: string, groupId: string, leaderId: string) {
  if (await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId } } })) throw new HttpError(409, "Already a member");
  const existing = await prisma.membershipRequest.findUnique({ where: { groupId_userId: { groupId, userId } } });
  if (existing?.status === "PENDING") throw new HttpError(409, "Request already pending");
  await prisma.membershipRequest.upsert({ where: { groupId_userId: { groupId, userId } }, update: { status: "PENDING" }, create: { groupId, userId } });
  await prisma.notification.create({ data: { userId: leaderId, title: "New membership request", body: "A volunteer asked to join your group." } });
}
groupRouter.get("/:id/requests", async (req, res, next) => {
  try {
    await ownGroup(req.user!.id, req.params.id);
    const status = z.enum(["PENDING", "APPROVED", "REJECTED"]).default("PENDING").parse(req.query.status);
    res.json({ items: await prisma.membershipRequest.findMany({ where: { groupId: req.params.id, status }, include: { user: { select: { email: true, profile: { select: { fullName: true } } } } }, orderBy: { createdAt: "desc" } }) });
  } catch (e) { next(e); }
});
groupRouter.post("/:id/requests/:rid/decision", async (req, res, next) => {
  try {
    await ownGroup(req.user!.id, req.params.id);
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    const r = await prisma.membershipRequest.findFirst({ where: { id: req.params.rid, groupId: req.params.id, status: "PENDING" } });
    if (!r) throw new HttpError(404, "Pending request not found");
    await prisma.$transaction([
      prisma.membershipRequest.update({ where: { id: r.id }, data: { status: approve ? "APPROVED" : "REJECTED" } }),
      ...(approve ? [prisma.groupMember.upsert({ where: { groupId_userId: { groupId: r.groupId, userId: r.userId } }, update: {}, create: { groupId: r.groupId, userId: r.userId } })] : []),
      prisma.notification.create({ data: { userId: r.userId, title: "Membership update", body: approve ? "Your request to join the group was accepted." : "Your request to join the group was declined." } }),
    ]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Members
groupRouter.get("/:id/members", async (req, res, next) => {
  try {
    const m = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: req.params.id, userId: req.user!.id } } });
    if (!m) throw new HttpError(403, "Members only");
    res.json({ items: await prisma.groupMember.findMany({ where: { groupId: req.params.id }, include: { user: { select: { profile: { select: { fullName: true } } } } } }) });
  } catch (e) { next(e); }
});
groupRouter.delete("/:id/members/:userId", async (req, res, next) => {
  try {
    const g = await prisma.group.findUnique({ where: { id: req.params.id } });
    if (!g) throw new HttpError(404, "Group not found");
    const self = req.params.userId === req.user!.id;
    if (!self && g.leaderId !== req.user!.id) throw new HttpError(403, "Only the group leader can remove members");
    if (req.params.userId === g.leaderId) throw new HttpError(400, "The leader cannot be removed");
    await prisma.groupMember.delete({ where: { groupId_userId: { groupId: g.id, userId: req.params.userId } } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Invitations: unique token, expiry, revocation, usage cap.
groupRouter.post("/:id/invitations", async (req, res, next) => {
  try {
    await ownGroup(req.user!.id, req.params.id);
    const { days, maxUses } = z.object({ days: z.number().int().min(1).max(90).default(7), maxUses: z.number().int().min(1).optional() }).parse(req.body);
    const inv = await prisma.invitation.create({ data: { groupId: req.params.id, createdById: req.user!.id, token: crypto.randomBytes(24).toString("base64url"), expiresAt: new Date(Date.now() + days * 864e5), maxUses } });
    const url = `${process.env.CLIENT_ORIGIN}/join/${inv.token}`;
    res.status(201).json({ invitation: inv, url, whatsapp: `https://wa.me/?text=${encodeURIComponent("Join our river-cleaning group on Thamirabarani Guardian: " + url)}` });
  } catch (e) { next(e); }
});
groupRouter.get("/:id/invitations", async (req, res, next) => {
  try { await ownGroup(req.user!.id, req.params.id); res.json({ items: await prisma.invitation.findMany({ where: { groupId: req.params.id }, orderBy: { createdAt: "desc" } }) }); } catch (e) { next(e); }
});
groupRouter.delete("/:id/invitations/:iid", async (req, res, next) => {
  try { await ownGroup(req.user!.id, req.params.id); await prisma.invitation.updateMany({ where: { id: req.params.iid, groupId: req.params.id }, data: { revokedAt: new Date() } }); res.json({ ok: true }); } catch (e) { next(e); }
});

export const inviteRouter = Router();
inviteRouter.use(requireAuth);
async function valid(token: string) {
  const i = await prisma.invitation.findUnique({ where: { token }, include: { group: { select: { id: true, name: true, logoUrl: true, type: true, location: true, description: true, leaderId: true } } } });
  if (!i || i.revokedAt || (i.expiresAt && i.expiresAt < new Date()) || (i.maxUses && i.uses >= i.maxUses)) throw new HttpError(410, "This invitation is invalid, expired or revoked");
  return i;
}
inviteRouter.get("/:token", async (req, res, next) => { try { res.json({ group: (await valid(req.params.token)).group }); } catch (e) { next(e); } });
inviteRouter.post("/:token/request", async (req, res, next) => {
  try { const i = await valid(req.params.token); await joinRequest(req.user!.id, i.groupId, i.group.leaderId); await prisma.invitation.update({ where: { id: i.id }, data: { uses: { increment: 1 } } }); res.status(201).json({ ok: true }); } catch (e) { next(e); }
});

// Leader dashboard: live counts. Campaign figures read the Part 1 models Part 3 will populate.
groupRouter.get("/:id/dashboard", async (req, res, next) => {
  try {
    await ownGroup(req.user!.id, req.params.id);
    const gid = req.params.id, now = new Date();
    const [members, pending, total, upcoming, completed, certs] = await Promise.all([
      prisma.groupMember.count({ where: { groupId: gid } }), prisma.membershipRequest.count({ where: { groupId: gid, status: "PENDING" } }),
      prisma.campaignReservation.count({ where: { groupId: gid } }),
      prisma.campaignReservation.count({ where: { groupId: gid, campaign: { startsAt: { gt: now } } } }),
      prisma.campaignReservation.count({ where: { groupId: gid, campaign: { status: "COMPLETED" } } }),
      prisma.certificate.count({ where: { user: { memberships: { some: { groupId: gid } } } } }),
    ]);
    res.json({ members, pending, campaigns: total, upcoming, completed, certificates: certs });
  } catch (e) { next(e); }
});

import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole } from "../middleware/auth";

export const userRouter = Router();
userRouter.use(requireAuth);

// Dashboard stats are always computed from live data, never hardcoded.
userRouter.get("/me/stats", async (req, res, next) => {
  try {
    const id = req.user!.id;
    const [reports, groups, campaigns, certificates, hours] = await Promise.all([
      prisma.pollutionReport.count({ where: { reporterId: id } }),
      prisma.groupMember.count({ where: { userId: id } }),
      prisma.participant.count({ where: { userId: id, attendance: { isNot: null } } }),
      prisma.certificate.count({ where: { userId: id } }),
      prisma.attendance.aggregate({ _sum: { hours: true }, where: { participant: { userId: id } } }),
    ]);
    res.json({ reports, groups, campaigns, certificates, volunteerHours: hours._sum.hours ?? 0 });
  } catch (e) { next(e); }
});

const profileSchema = z.object({ fullName: z.string().trim().min(2).optional(), mobile: z.string().regex(/^[0-9+\-\s]{8,15}$/).optional(),
  district: z.string().optional(), imageUrl: z.string().url().optional() });
userRouter.patch("/me/profile", async (req, res, next) => {
  try {
    const profile = await prisma.profile.update({ where: { userId: req.user!.id }, data: profileSchema.parse(req.body) });
    res.json({ profile });
  } catch (e) { next(e); }
});

userRouter.get("/me/notifications", async (req, res, next) => {
  try { res.json({ items: await prisma.notification.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: "desc" }, take: 50 }) }); }
  catch (e) { next(e); }
});
userRouter.post("/me/notifications/:id/read", async (req, res, next) => {
  try {
    await prisma.notification.updateMany({ where: { id: req.params.id, userId: req.user!.id }, data: { readAt: new Date() } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

userRouter.get("/me/preferences", async (req, res, next) => { try { const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { notifPrefs: true } }); res.json({ prefs: u.notifPrefs ?? { inApp: true, reminders: true, push: false } }); } catch (e) { next(e); } });
userRouter.put("/me/preferences", async (req, res, next) => {
  try { const prefs = z.object({ inApp: z.boolean(), reminders: z.boolean(), push: z.boolean() }).parse(req.body); await prisma.user.update({ where: { id: req.user!.id }, data: { notifPrefs: prefs } }); res.json({ prefs }); } catch (e) { next(e); }
});
userRouter.post("/me/device-token", async (req, res, next) => {
  try { const { token } = z.object({ token: z.string().min(10) }).parse(req.body); await prisma.deviceToken.upsert({ where: { token }, update: { userId: req.user!.id }, create: { token, userId: req.user!.id } }); res.json({ ok: true }); } catch (e) { next(e); }
});
export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole("ADMINISTRATOR"));
adminRouter.get("/overview", async (_req, res, next) => {
  try {
    const [users, groups, reports, campaigns, certificates] = await Promise.all([
      prisma.user.count(), prisma.group.count(), prisma.pollutionReport.count(), prisma.campaign.count(), prisma.certificate.count() ]);
    res.json({ users, groups, reports, campaigns, certificates });
  } catch (e) { next(e); }
});

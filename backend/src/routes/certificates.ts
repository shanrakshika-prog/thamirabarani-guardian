import { Router } from "express";
import crypto from "crypto";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole, HttpError } from "../middleware/auth";
import { notify } from "../lib/notify";
import { audit } from "../lib/audit";

export const certRouter = Router();
export const verifyRouter = Router();
const verifyUrl = (serial: string) => `${process.env.CLIENT_ORIGIN}/verify/${serial}`;

// Public: reveals only what is printed on the certificate. No email, phone or account id.
verifyRouter.get("/:serial", async (req, res, next) => {
  try {
    const c = await prisma.certificate.findUnique({ where: { serial: req.params.serial }, include: { campaign: { include: { group: true } }, user: { select: { profile: { select: { fullName: true } } } } } });
    if (!c) return res.status(404).json({ valid: false });
    res.json({ valid: c.status === "ISSUED", status: c.status, serial: c.serial, volunteer: c.user.profile?.fullName, campaign: c.campaign.title, group: c.campaign.group?.name, date: c.campaign.startsAt, hours: c.hours, issuedAt: c.issuedAt });
  } catch (e) { next(e); }
});

certRouter.use(requireAuth);
const needLeader = async (userId: string, role: string, campaignId: string) => {
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { group: true, completion: true } });
  if (!c) throw new HttpError(404, "Campaign not found");
  if (c.group?.leaderId !== userId) throw new HttpError(403, "Only the organizing group leader controls certificate approvals");
  return c;
};

// One template for the whole platform, managed by admins only.
certRouter.get("/template", async (_req, res, next) => { try { res.json({ template: await prisma.certificateTemplate.upsert({ where: { id: 1 }, update: {}, create: {} }) }); } catch (e) { next(e); } });
certRouter.put("/template", requireRole("ADMINISTRATOR"), async (req, res, next) => {
  try {
    const d = z.object({ heading: z.string().min(3), body: z.string().min(10), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/), signatory: z.string().min(2) }).parse(req.body);
    const t = await prisma.certificateTemplate.upsert({ where: { id: 1 }, update: d, create: d });
    await audit(req.user!.id, "certificate.template", "CertificateTemplate", "1"); res.json({ template: t });
  } catch (e) { next(e); }
});

certRouter.get("/mine", async (req, res, next) => {
  try { res.json({ items: await prisma.certificate.findMany({ where: { userId: req.user!.id }, include: { campaign: { select: { title: true, startsAt: true } } }, orderBy: { issuedAt: "desc" } }) }); } catch (e) { next(e); }
});

// Eligible = verified attendance with a checkout, on a campaign whose completion the admin verified.
certRouter.get("/campaign/:id/eligible", async (req, res, next) => {
  try {
    const c = await needLeader(req.user!.id, req.user!.role, req.params.id);
    if (c.status !== "COMPLETED") throw new HttpError(409, "Certificates open after the administrator verifies completion");
    const ps = await prisma.participant.findMany({ where: { campaignId: c.id, attendance: { verified: true, checkOutAt: { not: null } } }, include: { attendance: true, user: { select: { profile: { select: { fullName: true } } } } } });
    const ap = await prisma.certificateApproval.findMany({ where: { campaignId: c.id } });
    res.json({ items: ps.map((p) => ({ userId: p.userId, name: p.user.profile?.fullName, hours: Math.min(p.attendance!.hours ?? 0, c.completion!.durationHours), decision: ap.find((a) => a.userId === p.userId)?.approved ?? null })) });
  } catch (e) { next(e); }
});
certRouter.post("/campaign/:id/decisions", async (req, res, next) => {
  try {
    const c = await needLeader(req.user!.id, req.user!.role, req.params.id);
    if (c.status !== "COMPLETED") throw new HttpError(409, "Campaign completion is not verified");
    const { decisions } = z.object({ decisions: z.array(z.object({ userId: z.string(), approve: z.boolean() })).min(1) }).parse(req.body);
    const issued: string[] = [];
    await prisma.$transaction(async (tx) => {
      for (const d of decisions) {
        if (d.userId === req.user!.id) throw new HttpError(403, "Leaders cannot approve their own certificate");
        const p = await tx.participant.findUnique({ where: { campaignId_userId: { campaignId: c.id, userId: d.userId } }, include: { attendance: true } });
        if (!p?.attendance?.verified || !p.attendance.checkOutAt) throw new HttpError(422, "Only volunteers with verified attendance are eligible");
        await tx.certificateApproval.upsert({ where: { campaignId_userId: { campaignId: c.id, userId: d.userId } }, update: { approved: d.approve, decidedById: req.user!.id, decidedAt: new Date() }, create: { campaignId: c.id, userId: d.userId, approved: d.approve, decidedById: req.user!.id } });
        if (d.approve) {
          const hours = Math.min(p.attendance.hours ?? 0, c.completion!.durationHours);
          await tx.certificate.upsert({ where: { userId_campaignId: { userId: d.userId, campaignId: c.id } }, update: {}, create: { userId: d.userId, campaignId: c.id, hours, approvedById: req.user!.id, serial: "TG-" + crypto.randomBytes(5).toString("hex").toUpperCase() } });
          issued.push(d.userId);
        }
      }
    });
    for (const d of decisions) await notify(d.userId, d.approve ? "Certificate available" : "Certificate not approved", d.approve ? `Your certificate for ${c.title} is ready to download.` : `A certificate was not approved for ${c.title}.`);
    await audit(req.user!.id, "certificate.decide", "Campaign", c.id, { count: decisions.length });
    res.json({ issued: issued.length });
  } catch (e) { next(e); }
});

certRouter.post("/:id/revoke", requireRole("ADMINISTRATOR"), async (req, res, next) => {
  try { const c = await prisma.certificate.update({ where: { id: req.params.id }, data: { status: "REVOKED", revokedAt: new Date() } }); await audit(req.user!.id, "certificate.revoke", "Certificate", c.id); res.json({ ok: true }); } catch (e) { next(e); }
});

// PDF is rendered on demand from the single shared template; only the dynamic fields change.
certRouter.get("/:id/pdf", async (req, res, next) => {
  try {
    const c = await prisma.certificate.findUnique({ where: { id: req.params.id }, include: { user: { select: { profile: { select: { fullName: true } } } }, campaign: { include: { group: { include: { leader: { select: { profile: { select: { fullName: true } } } } } } } } } });
    if (!c || (c.userId !== req.user!.id && req.user!.role !== "ADMINISTRATOR")) throw new HttpError(404, "Certificate not found");
    if (c.status === "REVOKED") throw new HttpError(410, "This certificate has been revoked");
    const t = await prisma.certificateTemplate.upsert({ where: { id: 1 }, update: {}, create: {} });
    const qr = await QRCode.toBuffer(verifyUrl(c.serial), { width: 220, margin: 1 });
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 50 });
    res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `attachment; filename="${c.serial}.pdf"`);
    doc.pipe(res);
    const W = doc.page.width;
    doc.rect(25, 25, W - 50, doc.page.height - 50).lineWidth(3).stroke(t.accent);
    doc.fillColor(t.accent).font("Times-Bold").fontSize(34).text("THAMIRABARANI GUARDIAN", 0, 70, { align: "center" });
    doc.fillColor("#27313a").font("Times-Roman").fontSize(22).text(t.heading, { align: "center" });
    doc.moveDown(1).fontSize(14).text("This is to certify that", { align: "center" });
    doc.font("Times-Bold").fontSize(32).fillColor(t.accent).text(c.user.profile?.fullName ?? "Volunteer", { align: "center" });
    doc.font("Times-Roman").fontSize(14).fillColor("#27313a").text(t.body, 120, doc.y + 6, { align: "center", width: W - 240 });
    doc.font("Times-Bold").fontSize(18).text(c.campaign.title, { align: "center" });
    doc.font("Times-Roman").fontSize(13).text(`Organized by ${c.campaign.group?.name ?? ""} · Group Leader: ${c.campaign.group?.leader.profile?.fullName ?? ""}`, { align: "center" });
    doc.text(`Campaign date: ${c.campaign.startsAt.toDateString()} · Verified hours: ${c.hours}`, { align: "center" });
    doc.image(qr, 60, 400, { width: 90 });
    doc.fontSize(9).text(`Certificate ID: ${c.serial}\nIssued: ${c.issuedAt.toDateString()}\nVerify: ${verifyUrl(c.serial)}`, 160, 415, { width: 300 });
    doc.fontSize(12).text(t.signatory, W - 300, 440, { width: 240, align: "center" });
    doc.end();
  } catch (e) { next(e); }
});

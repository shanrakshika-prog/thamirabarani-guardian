import "../src/lib/config";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
const prisma = new PrismaClient();
(async () => {
  const email = process.env.SEED_ADMIN_EMAIL!, pw = process.env.SEED_ADMIN_PASSWORD!;
  if (!email || !pw) throw new Error("Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD");
  await prisma.user.upsert({ where: { email }, update: { role: "ADMINISTRATOR" },
    create: { email, role: "ADMINISTRATOR", passwordHash: await bcrypt.hash(pw, 12), profile: { create: { fullName: "Platform Administrator" } } } });
  const perms = ["report.verify", "campaign.manage", "user.manage", "certificate.issue"];
  for (const key of perms) await prisma.permission.upsert({ where: { key }, update: {}, create: { key } });
  console.log("Seeded admin and permissions");
})().finally(() => prisma.$disconnect());

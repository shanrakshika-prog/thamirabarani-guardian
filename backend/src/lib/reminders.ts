import { prisma } from "./prisma";
import { notifyMany } from "./notify";
// Hourly job: remind accepted volunteers and the leader about campaigns starting within 24 hours.
export async function sendReminders() {
  const due = await prisma.campaign.findMany({ where: { status: "RESERVED", reminderSent: false, startsAt: { gt: new Date(), lte: new Date(Date.now() + 864e5) } }, include: { participants: true, group: true } });
  for (const c of due) {
    await notifyMany([...c.participants.map((p) => p.userId), ...(c.group ? [c.group.leaderId] : [])], "Campaign reminder", `${c.title} starts within 24 hours.`);
    await prisma.campaign.update({ where: { id: c.id }, data: { reminderSent: true } });
  }
}

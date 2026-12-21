import { prisma } from "./prisma";
const wants = async (userId: string, title: string) => { const u = await prisma.user.findUnique({ where: { id: userId }, select: { notifPrefs: true } }); const p = (u?.notifPrefs ?? {}) as any; return !(title.startsWith("Campaign reminder") && p.reminders === false) && p.inApp !== false; };
// Push (FCM) is not wired: device tokens are stored; add a sender here when FCM credentials exist.
export const notify = async (userId: string, title: string, body: string) => { if (await wants(userId, title)) await prisma.notification.create({ data: { userId, title, body } }); };
export const notifyMany = async (ids: string[], title: string, body: string) => { for (const id of ids) await notify(id, title, body); };
export const adminIds = async () => (await prisma.user.findMany({ where: { role: "ADMINISTRATOR" }, select: { id: true } })).map((u) => u.id);

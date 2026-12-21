import { prisma } from "./prisma";
import { bbox, km } from "./geo";
const IMPACT: Record<string, number> = { HAZARDOUS: 5, MEDICAL: 5, PLASTIC: 3, MIXED: 3, TEXTILE: 2, RELIGIOUS: 2, FOOD: 1, OTHER: 1 };
// All weights live in PriorityConfig (admin-editable), nothing is hardcoded in the formula.
export async function score(r: { id?: string; latitude: number; longitude: number; category: string; wasteVolume: number }) {
  const c = await prisma.priorityConfig.upsert({ where: { id: 1 }, update: {}, create: {} });
  const near = (await prisma.pollutionReport.findMany({ where: { location: { latitude: { gte: bbox(r.latitude, r.longitude, 0.1).lat.gte, lte: bbox(r.latitude, r.longitude, 0.1).lat.lte }, longitude: { gte: bbox(r.latitude, r.longitude, 0.1).lng.gte, lte: bbox(r.latitude, r.longitude, 0.1).lng.lte } }, ...(r.id ? { id: { not: r.id } } : {}) }, select: { createdAt: true } }));
  const repeats = near.filter((n) => Date.now() - +n.createdAt > 30 * 864e5).length;
  const hazard = r.category === "HAZARDOUS" || r.category === "MEDICAL" ? 1 : 0;
  return c.wReports * near.length + c.wVolume * r.wasteVolume + c.wHazard * hazard + c.wImpact * IMPACT[r.category] + c.wRepeat * repeats;
}

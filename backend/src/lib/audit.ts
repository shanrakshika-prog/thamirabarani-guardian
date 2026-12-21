import { prisma } from "./prisma";
export const audit = (actorId: string | null, action: string, entity?: string, entityId?: string, meta?: object) =>
  prisma.auditLog.create({ data: { actorId, action, entity, entityId, meta } }).catch(() => undefined);

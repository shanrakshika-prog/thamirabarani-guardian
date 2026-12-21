import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { Role } from "@prisma/client";
import { config } from "../lib/config";
import { prisma } from "../lib/prisma";

export interface AuthUser { id: string; role: Role }
declare global { namespace Express { interface Request { user?: AuthUser } } }

export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.tg_token ?? req.headers.authorization?.replace("Bearer ", "");
    if (!token) throw new HttpError(401, "Authentication required");
    const p = jwt.verify(token, config.jwtSecret) as { sub: string };
    // Role is read from the database on every request so demotions/suspensions apply immediately.
    const u = await prisma.user.findUnique({ where: { id: p.sub }, select: { id: true, role: true, status: true } });
    if (!u || u.status !== "ACTIVE") throw new HttpError(401, "Account unavailable");
    req.user = { id: u.id, role: u.role };
    next();
  } catch (e) { next(e instanceof HttpError ? e : new HttpError(401, "Invalid or expired session")); }
}
export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : next(new HttpError(403, "Insufficient permissions"));

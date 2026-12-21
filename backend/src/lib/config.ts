import fs from "fs";
import path from "path";
import dotenv from "dotenv";

// Find the backend folder (the one that has package.json) whether we run from src/ (tsx) or dist/src/ (built).
function findBackendRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "prisma"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}
export const BACKEND_ROOT = findBackendRoot();
// backend/.env first, then the repo-root .env, so it works no matter where `npm run` is started from.
dotenv.config({ path: path.join(BACKEND_ROOT, ".env") });
dotenv.config({ path: path.join(BACKEND_ROOT, "..", ".env") });

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}. Copy .env.example to backend/.env`); return v; };
export const config = {
  jwtSecret: need("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  cookieSecure: process.env.COOKIE_SECURE === "true",
  origins: [process.env.CLIENT_ORIGIN, process.env.ADMIN_ORIGIN].filter(Boolean) as string[],
  port: Number(process.env.PORT ?? 4000),
};

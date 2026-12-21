import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { ZodError } from "zod";
import { config, BACKEND_ROOT } from "./lib/config";
import { prisma } from "./lib/prisma";
import { HttpError } from "./middleware/auth";
import { authRouter } from "./routes/auth";
import { userRouter, adminRouter } from "./routes/users";
import { reportRouter } from "./routes/reports";
import { groupRouter, inviteRouter } from "./routes/groups";
import { campaignRouter } from "./routes/campaigns";
import { certRouter, verifyRouter } from "./routes/certificates";
import { sendReminders } from "./lib/reminders";
import { liveRouter } from "./routes/liveproof";
import { adminCenter } from "./routes/admin";
import path from "path";
import { UPLOAD_DIR } from "./lib/upload";

const app = express();
// Vercel runs behind a proxy: needed for correct client IPs (rate limiting).
app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          "https://cdnjs.cloudflare.com",
          "https://cdn.jsdelivr.net/npm/leaflet.gridlayer.googlemutant@0.16.0/",
          "https://*.googleapis.com",
          "https://*.gstatic.com",
          "*.google.com",
          "https://*.ggpht.com",
          "*.googleusercontent.com",
          "blob:",
        ],
        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          "https://cdnjs.cloudflare.com",
          "https://fonts.googleapis.com",
        ],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc: [
          "'self'",
          "data:",
          "blob:",
          "https://cdnjs.cloudflare.com",
          "https://tile.openstreetmap.org",
          "https://*.tile.openstreetmap.org",
          "https://*.googleapis.com",
          "https://*.gstatic.com",
          "*.google.com",
          "*.googleusercontent.com",
        ],
        mediaSrc: ["'self'", "blob:"],
        connectSrc: [
          "'self'",
          "https://*.googleapis.com",
          "*.google.com",
          "https://*.gstatic.com",
          "data:",
          "blob:",
        ],
        frameSrc: ["*.google.com"],
        workerSrc: ["blob:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  }),
);
// Allow the live camera and GPS for our own pages only.
app.use((_req, res, next) => {
  res.setHeader(
    "Permissions-Policy",
    "camera=(self), geolocation=(self), microphone=()",
  );
  next();
});
app.use(cors({ origin: config.origins, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, db: "up" });
  } catch {
    res.status(503).json({ ok: false, db: "down" });
  }
});
// Hands the browser Maps key (from .env) to the frontend. It is public by design: restrict it in Google Cloud.
app.get("/maps-config.js", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res
    .type("application/javascript")
    .send(
      `window.GOOGLE_MAPS_API_KEY=${JSON.stringify(process.env.GOOGLE_MAPS_API_KEY || "")};`,
    );
});
app.use("/api/auth", authRouter);
app.use("/api/users", userRouter);
app.use("/api/admin", adminRouter);
app.use("/api/admin", adminCenter);
app.use("/api/reports", reportRouter);
app.use("/api/groups", groupRouter);
app.use("/api/invitations", inviteRouter);
app.use("/api/campaigns", campaignRouter);
app.use("/api/liveproof", liveRouter);
app.use("/api/certificates", certRouter);
app.use("/api/verify", verifyRouter);
app.use(express.static(path.join(BACKEND_ROOT, "public")));
app.use(
  "/uploads",
  express.static(UPLOAD_DIR, { dotfiles: "deny", index: false }),
);

app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (e instanceof ZodError)
    return res
      .status(400)
      .json({ error: "Validation failed", fields: e.flatten().fieldErrors });
  if (e instanceof HttpError)
    return res.status(e.status).json({ error: e.message });
  console.error(e);
  res.status(500).json({ error: "Internal server error" });
});
if (require.main === module) {
  app.listen(config.port, "0.0.0.0", () =>
    console.log(
      `\nThamirabarani Guardian running\n  Open: http://localhost:${config.port}\n  Health: http://localhost:${config.port}/api/health\n`,
    ),
  );
  setInterval(() => sendReminders().catch(console.error), 3600_000);
}

export default app;
// Vercel needs the module itself to be the Express app, not { app, default }.
// This line must stay last.
module.exports = app;

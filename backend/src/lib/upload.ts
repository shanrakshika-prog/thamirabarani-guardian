import multer from "multer";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { HttpError } from "../middleware/auth";
import { BACKEND_ROOT } from "./config";

// On Vercel only the temp folder is writable.
export const UPLOAD_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), "uploads")
  : path.resolve(BACKEND_ROOT, process.env.UPLOAD_DIR ?? "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

const sig = (b: Buffer) =>
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    ? "jpg"
    : b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      ? "png"
      : b.subarray(0, 4).toString() === "RIFF" &&
          b.subarray(8, 12).toString() === "WEBP"
        ? "webp"
        : null;

// Validates real file content (magic bytes), not the client-supplied MIME type. Swap for Cloudinary via the same signature.
export async function saveImage(file?: Express.Multer.File): Promise<string> {
  if (!file) throw new HttpError(400, "Image is required");
  const ext = sig(file.buffer);
  if (!ext)
    throw new HttpError(415, "Only JPEG, PNG or WebP images are allowed");
  const name = `${crypto.randomUUID()}.${ext}`;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), file.buffer);
  return `/uploads/${name}`;
}

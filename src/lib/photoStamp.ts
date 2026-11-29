import fs from "fs";
import path from "path";
import sharp from "sharp";
import opentype from "opentype.js";

// Stamps absen/patroli photos as they arrive (lib/securitySubmit.ts): a
// dark strip along the bottom with the date and time the photo was taken
// (WIB) and who/what it's for, like a timestamp camera — makes reused or
// staged photos easier to spot. Done here rather than in the app so it
// needs no new APK and covers every phone.
//
// The text is drawn as vector paths from a bundled font (Inter, via
// opentype.js), not with <text>: the server has no system fonts, so SVG
// text could render as nothing. The font files are traced into the
// deployment via outputFileTracingIncludes in next.config.ts.

const TZ = "Asia/Jakarta";
const FONT_DIR = path.join(process.cwd(), "node_modules/@fontsource/inter/files");

let fonts: { bold: opentype.Font; semi: opentype.Font } | null = null;
function loadFonts() {
  if (!fonts) {
    const read = (file: string) => {
      const buf = fs.readFileSync(path.join(FONT_DIR, file));
      return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    };
    fonts = {
      bold: read("inter-latin-700-normal.woff"),
      semi: read("inter-latin-600-normal.woff"),
    };
  }
  return fonts;
}

// "22/11/2026  22.37 WIB" for when the photo was taken (phone clock),
// falling back to now.
export function stampTime(capturedAt: string | null): string {
  const d = capturedAt ? new Date(capturedAt) : new Date();
  const date = d.toLocaleDateString("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
  const time = d
    .toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false })
    .replace(":", ".");
  return `${date}  ${time} WIB`;
}

// Returns the stamped JPEG, or null if anything goes wrong — the caller
// then stores the original, since losing an absen would be worse than an
// unstamped photo.
export async function stampPhoto(photo: File, line1: string, line2: string): Promise<Buffer | null> {
  try {
    const { bold, semi } = loadFonts();
    // Apply the camera's rotation first so the strip ends up at the bottom.
    const base = await sharp(Buffer.from(await photo.arrayBuffer()))
      .rotate()
      .jpeg({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    const w = base.info.width;
    const h = base.info.height;
    const short = Math.min(w, h);
    const size1 = Math.round(short * 0.055);
    const size2 = Math.round(short * 0.04);
    const pad = Math.round(short * 0.03);
    const barH = Math.round(pad * 2 + size1 + size2 * 1.35);
    const top = h - barH;
    const d1 = bold.getPath(line1, pad, top + pad + size1 * 0.85, size1).toPathData(1);
    const d2 = semi.getPath(line2, pad, top + pad + size1 + size2 * 1.15, size2).toPathData(1);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
<rect x="0" y="${top}" width="${w}" height="${barH}" fill="#000" fill-opacity="0.55"/>
<path d="${d1}" fill="#ffffff"/>
<path d="${d2}" fill="#fde047"/>
</svg>`;
    return await sharp(base.data)
      .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch (e) {
    console.error("stampPhoto failed", e);
    return null;
  }
}

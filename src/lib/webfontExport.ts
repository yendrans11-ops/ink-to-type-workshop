import JSZip from "jszip";
import { deflate } from "pako";
import { compileProject } from "./typecraft/compile";
import { prepareDownload } from "./typecraft/download";
import { fileBaseName, type FontMeta } from "./typecraft/font";
import type { ProjectData } from "./typecraft/store";
import { isTamilCp } from "./typecraft/tamil";

const WOFF_SIGNATURE = 0x774f4646; // 'wOFF'
const WOFF_HEADER_SIZE = 44;
const WOFF_DIR_ENTRY_SIZE = 20;
const SFNT_HEADER_SIZE = 12;
const SFNT_DIR_ENTRY_SIZE = 16;

export type ExportPackFormats = {
  otf: boolean;
  ttf: boolean;
  woff2: boolean;
  woff: boolean;
  css: boolean;
};

export const DEFAULT_EXPORT_PACK_FORMATS: ExportPackFormats = {
  otf: true,
  ttf: true,
  woff2: true,
  woff: true,
  css: true,
};

export type WebfontCssEntry = {
  fileBaseName: string;
  familyName: string;
  weightClass: number;
  italic: boolean;
};

export type FamilyPackMember = {
  id: string;
  label: string;
  project: ProjectData;
};

function toUint8Array(buf: ArrayBuffer | Uint8Array): Uint8Array {
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

/** Converts a compiled SFNT (TTF/OTF) binary into WOFF2 using `woff2-encoder`. */
export async function sfntToWoff2(sfntBuffer: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const { compress } = await import("woff2-encoder");
  const bytes = toUint8Array(sfntBuffer);
  const out = await compress(bytes);
  return new Uint8Array(out);
}

/**
 * Converts a compiled SFNT (TTF/OTF) buffer into a valid WOFF 1.0 binary using `pako.deflate`.
 * Tables are zlib-compressed only when smaller than the raw SFNT table, and padded to 4-byte boundaries.
 */
export function sfntToWoff(sfntBuffer: ArrayBuffer | Uint8Array): Uint8Array {
  const src = toUint8Array(sfntBuffer);
  if (src.byteLength < SFNT_HEADER_SIZE) {
    throw new Error("Invalid SFNT font buffer");
  }
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const flavor = dv.getUint32(0);
  const numTables = dv.getUint16(4);
  if (numTables === 0 || src.byteLength < SFNT_HEADER_SIZE + numTables * SFNT_DIR_ENTRY_SIZE) {
    throw new Error("Invalid SFNT table directory");
  }

  type SfntRec = {
    tagBytes: [number, number, number, number];
    tag: string;
    checksum: number;
    offset: number;
    length: number;
  };

  const rawTables: SfntRec[] = [];
  for (let i = 0; i < numTables; i++) {
    const r = SFNT_HEADER_SIZE + i * SFNT_DIR_ENTRY_SIZE;
    const b0 = src[r]!;
    const b1 = src[r + 1]!;
    const b2 = src[r + 2]!;
    const b3 = src[r + 3]!;
    const tag = String.fromCharCode(b0, b1, b2, b3);
    const checksum = dv.getUint32(r + 4);
    const offset = dv.getUint32(r + 8);
    const length = dv.getUint32(r + 12);
    if (offset + length > src.byteLength) {
      throw new Error(`SFNT table ${tag} exceeds buffer bounds`);
    }
    rawTables.push({ tagBytes: [b0, b1, b2, b3], tag, checksum, offset, length });
  }

  // WOFF 1.0 directory entries must be sorted in ascending 4-byte tag order.
  rawTables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  let totalSfntSize = SFNT_HEADER_SIZE + numTables * SFNT_DIR_ENTRY_SIZE;
  const prepared = rawTables.map((t) => {
    totalSfntSize += (t.length + 3) & ~3;
    const orig = src.subarray(t.offset, t.offset + t.length);
    const deflated = deflate(orig);
    const stored = deflated.length < orig.length ? deflated : orig;
    const paddedLength = (stored.length + 3) & ~3;
    return {
      ...t,
      stored,
      compLength: stored.length,
      paddedLength,
    };
  });

  const dataStart = WOFF_HEADER_SIZE + numTables * WOFF_DIR_ENTRY_SIZE;
  const totalWoffSize = prepared.reduce((sum, t) => sum + t.paddedLength, dataStart);

  const out = new Uint8Array(totalWoffSize);
  const wv = new DataView(out.buffer);

  // WOFF 1.0 44-byte header
  wv.setUint32(0, WOFF_SIGNATURE);
  wv.setUint32(4, flavor);
  wv.setUint32(8, totalWoffSize);
  wv.setUint16(12, numTables);
  wv.setUint16(14, 0); // reserved
  wv.setUint32(16, totalSfntSize);
  wv.setUint16(20, 1); // majorVersion
  wv.setUint16(22, 0); // minorVersion
  // metaOffset, metaLength, metaOrigLength, privOffset, privLength stay 0

  let dataOffset = dataStart;
  prepared.forEach((t, i) => {
    const dirAt = WOFF_HEADER_SIZE + i * WOFF_DIR_ENTRY_SIZE;
    out[dirAt] = t.tagBytes[0];
    out[dirAt + 1] = t.tagBytes[1];
    out[dirAt + 2] = t.tagBytes[2];
    out[dirAt + 3] = t.tagBytes[3];
    wv.setUint32(dirAt + 4, dataOffset);
    wv.setUint32(dirAt + 8, t.compLength);
    wv.setUint32(dirAt + 12, t.length);
    wv.setUint32(dirAt + 16, t.checksum);

    out.set(t.stored, dataOffset);
    dataOffset += t.paddedLength;
  });

  return out;
}

/** Generates `@font-face` CSS rules referencing `./web/<name>.woff2` and `./web/<name>.woff`. */
export function generateWebfontCss(
  entries: WebfontCssEntry[],
  opts: { woff2?: boolean; woff?: boolean; pathPrefix?: string } = {},
): string {
  const includeWoff2 = opts.woff2 ?? true;
  const includeWoff = opts.woff ?? true;
  const useWoff2 = includeWoff2 || (!includeWoff2 && !includeWoff);
  const useWoff = includeWoff || (!includeWoff2 && !includeWoff);
  const prefix = opts.pathPrefix ?? "./web/";

  return entries
    .map((entry) => {
      const escapedFamily = (entry.familyName.trim() || "My Handwriting").replace(/"/g, '\\"');
      const sources: string[] = [];
      if (useWoff2) sources.push(`url("${prefix}${entry.fileBaseName}.woff2") format("woff2")`);
      if (useWoff) sources.push(`url("${prefix}${entry.fileBaseName}.woff") format("woff")`);
      return [
        "@font-face {",
        `  font-family: "${escapedFamily}";`,
        `  src: ${sources.join(",\n       ")};`,
        `  font-weight: ${Math.round(entry.weightClass || 400)};`,
        `  font-style: ${entry.italic ? "italic" : "normal"};`,
        "  font-display: swap;",
        "}",
      ].join("\n");
    })
    .join("\n\n");
}

export function sanitizeArchiveName(familyName: string): string {
  return (familyName.trim() || "TypeCraftHand").replace(/[^A-Za-z0-9_-]+/g, "") || "TypeCraftHand";
}

export type ReadmeLicenseInput = {
  meta: FontMeta;
  glyphCount: number;
  project: ProjectData;
  desktopFiles: string[];
  webFiles: string[];
};

/** Generates a dynamic `README-LICENSE.txt` file for the root of the exported font pack ZIP. */
export function generateReadmeLicense({
  meta,
  glyphCount,
  project,
  desktopFiles,
  webFiles,
}: ReadmeLicenseInput): string {
  const familyName = meta.familyName.trim() || "My Handwriting";
  const author = meta.manufacturer.trim() || meta.designer.trim() || "TypeCraft Studio";
  const version = (meta.version.trim() || "1.000").replace(/^v/i, "");
  const licenseLink = meta.licenseURL.trim() || "https://creativemarket.com/licenses/fonts";
  const supportUrl = meta.designerURL.trim() || meta.manufacturerURL.trim();
  const copyrightLine =
    meta.copyright.trim() || `Copyright (c) ${new Date().getFullYear()} ${author}. All rights reserved.`;

  const drawnCps = Object.values(project.glyphs)
    .filter((g) => g.traced?.length && !g.empty)
    .map((g) => g.unicode);
  const hasUpper = drawnCps.some((cp) => cp >= 0x41 && cp <= 0x5a);
  const hasLower = drawnCps.some((cp) => cp >= 0x61 && cp <= 0x7a);
  const hasDigits = drawnCps.some((cp) => cp >= 0x30 && cp <= 0x39);
  const hasPunct = drawnCps.some(
    (cp) => (cp >= 0x21 && cp <= 0x2f) || (cp >= 0x3a && cp <= 0x40) || (cp >= 0x5b && cp <= 0x60) || (cp >= 0x7b && cp <= 0x7e),
  );
  const hasTamil = drawnCps.some((cp) => isTamilCp(cp));
  const hasLatin = hasUpper || hasLower;

  const tagline =
    meta.description.trim() ||
    (hasTamil && hasLatin
      ? "Bilingual Tamil & English Typeface"
      : hasTamil
        ? "Tamil Hand-Drawn Typeface"
        : "Hand-Drawn Typeface");

  const scriptSummary =
    hasTamil && hasLatin
      ? "both Tamil and English (Latin) scripts"
      : hasTamil
        ? "Tamil script"
        : "English (Latin) script";

  const coverageBullets: string[] = [];
  if (hasUpper && hasLower) coverageBullets.push("- English uppercase & lowercase (A–Z, a–z)");
  else if (hasUpper) coverageBullets.push("- English uppercase (A–Z)");
  else if (hasLower) coverageBullets.push("- English lowercase (a–z)");
  if (hasDigits || hasPunct) {
    const parts = [hasDigits ? "Figures (0–9)" : "", hasPunct ? "punctuation" : ""].filter(Boolean);
    coverageBullets.push(`- ${parts.join(" & ")}`);
  }
  if (hasTamil) coverageBullets.push("- Tamil vowels, consonants, vowel signs, and joined syllables");
  if (!coverageBullets.length) coverageBullets.push(`- ${glyphCount} exported glyphs`);

  const annotateFile = (fileName: string): string => {
    if (fileName.endsWith(".otf")) return "  - " + fileName.padEnd(28) + " (Recommended for Adobe Illustrator, Photoshop, Figma, & Procreate)";
    if (fileName.endsWith(".ttf")) return "  - " + fileName.padEnd(28) + " (Wide compatibility for Windows, Mac, Office & desktop apps)";
    if (fileName.endsWith(".woff2")) return "  - " + fileName.padEnd(28) + " (Modern compressed webfont)";
    if (fileName.endsWith(".woff")) return "  - " + fileName.padEnd(28) + " (Legacy browser fallback)";
    if (fileName === "webfont.css") return "  - " + fileName.padEnd(28) + " (Ready-to-use @font-face snippet)";
    return `  - ${fileName}`;
  };

  const includedLines: string[] = [];
  if (desktopFiles.length) {
    includedLines.push("/desktop/", ...desktopFiles.map(annotateFile));
  }
  if (webFiles.length) {
    if (includedLines.length) includedLines.push("");
    includedLines.push("/web/", ...webFiles.map(annotateFile));
  }

  const licenseBody =
    meta.license.trim() ||
    [
      "This font is licensed through Creative Market. Your permitted",
      "uses (Desktop, Webfont, E-Pub, or App) depend on the specific",
      "license tier selected at checkout.",
    ].join("\n");

  const bar = "================================================================";
  const rule = "----------------------------------------------------------------";

  return [
    bar,
    `${familyName.toUpperCase()} — ${tagline}`,
    `Created with ${author} | Version ${version}`,
    bar,
    "",
    `Thank you for using ${familyName}!`,
    "",
    `This package includes a hand-drawn typeface featuring coverage`,
    `for ${scriptSummary} — ${glyphCount} ${glyphCount === 1 ? "glyph" : "glyphs"} in total, including:`,
    ...coverageBullets,
    "",
    rule,
    "WHAT'S INCLUDED",
    rule,
    ...includedLines,
    "",
    rule,
    "HOW TO INSTALL",
    rule,
    "macOS:",
    '  Double-click the .otf or .ttf file and select "Install Font."',
    "",
    "Windows:",
    '  Right-click the .otf or .ttf file and choose "Install" or',
    '  "Install for all users."',
    "",
    "iPadOS (Procreate / GoodNotes / Creative Cloud):",
    "  Save the .otf file to Files, then install via a font manager",
    "  such as iFont or Adobe Creative Cloud. Restart the app if the",
    "  font does not appear immediately.",
    "",
    "Websites:",
    "  Upload the /web/ folder to your host and link webfont.css in",
    "  your HTML <head>, or copy the @font-face rule into your main",
    "  stylesheet. Note: Web usage requires a Webfont license.",
    "",
    rule,
    "LICENSE & USAGE",
    rule,
    licenseBody,
    "",
    "Full license terms:",
    licenseLink,
    "",
    "You MAY:",
    "- Use the font in personal and commercial design projects",
    "  covered by your purchased license tier.",
    "- Embed the font in flattened graphics, PDFs, and finished",
    "  products in accordance with your license tier.",
    "",
    "You MAY NOT:",
    "- Resell, redistribute, sublicense, or share the raw font files",
    "  (.otf, .ttf, .woff, .woff2) with third parties or on free font",
    "  sites.",
    "- Rename, modify, or repackage this font as a new font product.",
    "",
    rule,
    "SUPPORT & UPDATES",
    rule,
    supportUrl
      ? `Questions, custom licensing, or technical help? Visit:\n${supportUrl}`
      : "Questions, custom licensing, or technical help? Reach out directly",
    ...(supportUrl ? [] : ["through the foundry shop page and we will gladly assist."]),
    "",
    copyrightLine,
    "",
  ].join("\n");
}

/**
 * Compiles selected family members into requested desktop (`otf`, `ttf`) and web (`woff2`, `woff`, `webfont.css`)
 * files and packages them into `<FamilyName>-Font-Pack.zip` with `README-LICENSE.txt` at the root.
 */
export async function buildFontPackZip(
  members: FamilyPackMember[],
  formats: ExportPackFormats,
  options: { full?: boolean; allowWarnings?: boolean } = {},
): Promise<{ bytes: Uint8Array; fileName: string; fileCount: number; paths: string[] }> {
  if (!members.length) throw new Error("Select at least one font family member to export");
  if (!formats.otf && !formats.ttf && !formats.woff2 && !formats.woff && !formats.css) {
    throw new Error("Select at least one export format");
  }

  const full = options.full ?? true;
  const allowWarnings = options.allowWarnings ?? false;
  const zip = new JSZip();
  const usedBaseNames = new Set<string>();
  const cssEntries: WebfontCssEntry[] = [];
  const writtenPaths: string[] = [];
  const desktopFiles: string[] = [];
  const webFiles: string[] = [];
  let primaryProject = members[0]!.project;
  let primaryGlyphCount = 0;

  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx]!;
    const prepared = prepareDownload(member.project, full);
    if (prepared.check.errors.length) {
      throw new Error(`${member.label}: ${prepared.check.errors.map((e) => e.title).join("; ")}`);
    }
    if (prepared.check.warnings.length && !allowWarnings) {
      throw new Error("Confirm the font warnings before downloading");
    }

    const compiled = compileProject(prepared.project);
    if (idx === 0) {
      primaryProject = prepared.project;
      primaryGlyphCount = compiled.drawnCount;
    }

    let baseName = fileBaseName(prepared.project.meta);
    if (usedBaseNames.has(baseName)) {
      let n = 2;
      while (usedBaseNames.has(`${baseName}-${n}`)) n++;
      baseName = `${baseName}-${n}`;
    }
    usedBaseNames.add(baseName);

    if (formats.otf) {
      const otfBytes = compiled.build("otf");
      const fileName = `${baseName}.otf`;
      const path = `desktop/${fileName}`;
      zip.file(path, otfBytes);
      desktopFiles.push(fileName);
      writtenPaths.push(path);
    }

    if (formats.ttf || formats.woff2 || formats.woff) {
      const ttfBytes = compiled.build("ttf");
      if (formats.ttf) {
        const fileName = `${baseName}.ttf`;
        const path = `desktop/${fileName}`;
        zip.file(path, ttfBytes);
        desktopFiles.push(fileName);
        writtenPaths.push(path);
      }
      if (formats.woff2) {
        const woff2Bytes = await sfntToWoff2(ttfBytes);
        const fileName = `${baseName}.woff2`;
        const path = `web/${fileName}`;
        zip.file(path, woff2Bytes);
        webFiles.push(fileName);
        writtenPaths.push(path);
      }
      if (formats.woff) {
        const woffBytes = sfntToWoff(ttfBytes);
        const fileName = `${baseName}.woff`;
        const path = `web/${fileName}`;
        zip.file(path, woffBytes);
        webFiles.push(fileName);
        writtenPaths.push(path);
      }
    }

    cssEntries.push({
      fileBaseName: baseName,
      familyName: prepared.project.meta.familyName,
      weightClass: prepared.project.meta.weightClass,
      italic: prepared.project.meta.italic,
    });
  }

  if (formats.css && cssEntries.length) {
    const css = generateWebfontCss(cssEntries, {
      woff2: formats.woff2,
      woff: formats.woff,
      pathPrefix: "./web/",
    });
    const cssPath = "web/webfont.css";
    zip.file(cssPath, css);
    webFiles.push("webfont.css");
    writtenPaths.push(cssPath);
  }

  const readme = generateReadmeLicense({
    meta: primaryProject.meta,
    glyphCount: primaryGlyphCount,
    project: primaryProject,
    desktopFiles,
    webFiles,
  });
  zip.file("README-LICENSE.txt", readme);
  writtenPaths.push("README-LICENSE.txt");

  const archiveBase = sanitizeArchiveName(primaryProject.meta.familyName);
  const bytes = await zip.generateAsync({ type: "uint8array" });
  return {
    bytes,
    fileName: `${archiveBase}-Font-Pack.zip`,
    fileCount: writtenPaths.length,
    paths: writtenPaths,
  };
}

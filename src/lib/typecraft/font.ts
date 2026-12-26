// Font assembly: project glyphs → opentype.js Font → OTF (CFF) or TTF (glyf) binaries.
import { Font, Glyph, Path } from "opentype.js";
import { bboxOf, mapContours, type Contour, type P } from "./contours";
import { buildGpos, type BaseRecordInput, type MarkRecordInput } from "./gpos";
import { buildGdef, buildGsub, type CaltRule, type LigatureRule } from "./gsub";
import { analyzeBaseAttachment, computePulliPlacement, DEFAULT_MARK_GAP } from "./matraSnapping";
import { applyAlternateToFontContours, variantTransformFor } from "./caltGenerator";
import { listSyllables, syllableKerning, type CpPair } from "./syllables";
import { layoutGlyph, type GlyphParams } from "./layout";
import { resolveNames, type ResolvedNames } from "./naming";
import { buildNameTable, readSfnt, writeSfnt } from "./sfnt";
import { latinLigatureById } from "./ligatures";
import { isTamilConsonant, isTamilCp, isTamilSign, ligatureById, PULLI, VOWEL_U, VOWEL_UU, type LigatureKind } from "./tamil";
import { otfToTtf } from "./ttf";
import { UNITS_PER_EM } from "./trace";

export type Metrics = { ascender: number; capHeight: number; xHeight: number; descender: number };
/** Font details written to the OpenType name table (name IDs in comments), OS/2 and head tables. */
export type FontMeta = {
  familyName: string; // 1 / 16
  styleName: string; // 2 / 17
  weightClass: number; // OS/2 usWeightClass
  italic: boolean; // OS/2 fsSelection + head macStyle
  copyright: string; // 0
  trademark: string; // 7
  manufacturer: string; // 8
  designer: string; // 9
  description: string; // 10
  manufacturerURL: string; // 11
  designerURL: string; // 12
  license: string; // 13
  licenseURL: string; // 14
  sampleText: string; // 19
  version: string; // 5 + head.fontRevision
  postScriptName: string; // 6 — empty means automatic
  vendorId: string; // OS/2 achVendID
  embedding: "installable" | "editable" | "preview" | "restricted"; // OS/2 fsType
};

export const DEFAULT_META: FontMeta = {
  familyName: "My Handwriting",
  styleName: "Regular",
  weightClass: 400,
  italic: false,
  copyright: "",
  trademark: "",
  manufacturer: "",
  designer: "",
  description: "",
  manufacturerURL: "",
  designerURL: "",
  license: "",
  licenseURL: "",
  sampleText: "",
  version: "1.000",
  postScriptName: "",
  vendorId: "",
  embedding: "installable",
};
/** components: the character sequence a ligature glyph replaces (it has no unicode of its own). */
export type ExportGlyph = {
  name: string;
  unicode?: number;
  advance: number;
  contours: Contour[];
  components?: number[];
  ligatureKind?: LigatureKind | "latin";
  isMark?: boolean;
  /** Unencoded calt alternate: the base codepoint it alternates for, and its variant slot (1 or 2). */
  altOf?: number;
  altIndex?: number;
};
export type GlyphSource = {
  name: string;
  unicode: number;
  isMark: boolean;
  traced: Contour[] | null;
  params: GlyphParams;
  altOf?: number;
  altIndex?: number;
};

const rect = (x0: number, y0: number, x1: number, y1: number, ccw: boolean): Contour =>
  ccw
    ? { start: [x0, y0], segs: [{ t: "L", p: [x1, y0] }, { t: "L", p: [x1, y1] }, { t: "L", p: [x0, y1] }, { t: "L", p: [x0, y0] }] }
    : { start: [x0, y0], segs: [{ t: "L", p: [x0, y1] }, { t: "L", p: [x1, y1] }, { t: "L", p: [x1, y0] }, { t: "L", p: [x0, y0] }] };

export function notdefGlyph(m: Metrics): ExportGlyph {
  return { name: ".notdef", advance: 500, contours: [rect(50, 0, 450, m.capHeight, true), rect(100, 50, 400, m.capHeight - 50, false)] };
}

/** kerning: syllable gaps from the Studio, by codepoint (resolved to glyph ids when the font is written). */
export type CollectResult = { glyphs: ExportGlyph[]; skippedDuplicates: number[]; drawnCount: number; kerning: CpPair[] };
export type CollectOptions = { calt?: boolean };

/** Gap kept between a consonant's top and an automatically placed pulli dot (font units). */
export const PULLI_GAP = DEFAULT_MARK_GAP;

/** Consonant + pulli as one outline: the dot snapped magnetically over the consonant's top ridge, lifted clear of it. */
export function pulliComposite(cons: Contour[], pulli: Contour[], nudgeX = 0): Contour[] {
  return computePulliPlacement(cons, pulli, nudgeX, PULLI_GAP).contours;
}

/** Minimum positive horizontal side-bearing padding (font units) enforced on every non-combining drawn glyph. */
export const MIN_SIDE_BEARING = 10;

/**
 * Guarantees every non-combining glyph with contours has positive leftSideBearing and rightSideBearing
 * padding (`>= MIN_SIDE_BEARING`) around its actual bounding box, preventing clipping or overlap in CoreText/Procreate.
 */
export function ensurePositiveExportMetrics(glyph: ExportGlyph, minPadding = MIN_SIDE_BEARING): ExportGlyph {
  if (glyph.isMark || glyph.name === ".notdef" || !glyph.contours.length) return glyph;
  const bb = bboxOf(glyph.contours);
  if (!bb) return glyph;
  const rxMin = Math.round(bb.xMin);
  const rxMax = Math.round(bb.xMax);
  const shiftX = rxMin < minPadding ? minPadding - rxMin : 0;
  const contours = shiftX > 0 ? mapContours(glyph.contours, ([x, y]): P => [x + shiftX, y]) : glyph.contours;
  const finalXMax = rxMax + shiftX;
  const advance = Math.max(Math.round(glyph.advance) + shiftX, finalXMax + minPadding);
  if (shiftX === 0 && advance === glyph.advance) return glyph;
  return { ...glyph, contours, advance };
}

/**
 * Builds the export glyph list: .notdef, space, then every drawn glyph with a unique codepoint. Drawn Tamil
 * syllables become unencoded ligature glyphs. For Tamil it also adds consonant+pulli composites (dot snapped
 * magnetically over the consonant's top ridge) and blank stand-ins for vowel signs that were only drawn inside syllables.
 * When `options.calt` is true, appends unencoded `.alt1` and `.alt2` micro-variant glyphs for contextual alternation.
 */
export function collectExportGlyphs(
  sources: GlyphSource[],
  metrics: Metrics,
  spaceWidth: number,
  spacing: Record<string, number> = {},
  options: CollectOptions = {},
): CollectResult {
  const glyphs: ExportGlyph[] = [notdefGlyph(metrics), { name: "space", unicode: 0x20, advance: Math.round(spaceWidth), contours: [] }];
  const usedCp = new Set([0x20]);
  const usedNames = new Set([".notdef", "space"]);
  const uniqueName = (base: string) => {
    let name = base;
    for (let k = 1; usedNames.has(name); k++) name = `${base}.${k}`;
    usedNames.add(name);
    return name;
  };
  const skippedDuplicates: number[] = [];
  const pulliParams = new Map<number, GlyphParams>();
  const explicitAlts: GlyphSource[] = [];
  const baseForCalt: { source: GlyphSource; glyph: ExportGlyph }[] = [];

  for (const s of sources) {
    if (!s.traced?.length) continue;
    if (s.altOf !== undefined) {
      explicitAlts.push(s);
      continue;
    }
    if (usedCp.has(s.unicode)) { skippedDuplicates.push(s.unicode); continue; }
    usedCp.add(s.unicode);
    const latLig = latinLigatureById(s.unicode);
    if (latLig) {
      const laid = layoutGlyph(s.traced, s.params, false);
      glyphs.push(ensurePositiveExportMetrics({
        name: uniqueName(latLig.name),
        advance: laid.advance,
        contours: laid.contours,
        components: latLig.seq,
        ligatureKind: "latin",
      }));
      continue;
    }
    const lig = ligatureById(s.unicode);
    const mark = lig ? false : s.isMark;
    const laid = layoutGlyph(s.traced, s.params, mark);
    const rawGlyph: ExportGlyph = lig
      ? { name: uniqueName(s.name), advance: laid.advance, contours: laid.contours, components: lig.seq, ligatureKind: lig.kind }
      : { name: uniqueName(s.name), unicode: s.unicode, advance: laid.advance, contours: laid.contours, ...(mark ? { isMark: true } : null) };
    const g = ensurePositiveExportMetrics(rawGlyph);
    if (s.unicode === PULLI) pulliParams.set(PULLI, s.params);
    glyphs.push(g);
    if (!lig && !mark) baseForCalt.push({ source: s, glyph: g });
  }
  const drawnCount = glyphs.length - 2;

  const encoded = new Map(glyphs.filter((g) => g.unicode !== undefined).map((g) => [g.unicode!, g]));
  const hasSequence = new Set(glyphs.filter((g) => g.components).map((g) => g.components!.join(",")));

  // A syllable can only be reached if every character in it maps to a glyph; signs drawn only inside syllables get a blank.
  for (const g of glyphs.slice()) {
    if (!g.components || g.components.some((c) => !encoded.has(c) && !isTamilSign(c))) continue;
    for (const c of g.components) {
      if (encoded.has(c)) continue;
      const blank: ExportGlyph = { name: uniqueName(`uni${c.toString(16).toUpperCase().padStart(4, "0")}`), unicode: c, advance: 0, contours: [] };
      encoded.set(c, blank);
      glyphs.push(blank);
    }
  }

  const pulli = encoded.get(PULLI);
  const pb = pulli?.contours.length ? bboxOf(pulli.contours) : null;
  if (pulli && pb) {
    const nudgeX = pulliParams.get(PULLI)?.offsetX ?? 0;
    for (const cons of [...encoded.values()]) {
      if (!isTamilConsonant(cons.unicode!) || !cons.contours.length || hasSequence.has(`${cons.unicode},${PULLI}`)) continue;
      const extra = Math.round(spacing[String.fromCodePoint(cons.unicode!, PULLI)] ?? 0);
      glyphs.push(ensurePositiveExportMetrics({
        name: uniqueName(`${cons.name}_uni0BCD`),
        advance: Math.max(0, cons.advance + extra),
        contours: pulliComposite(cons.contours, pulli.contours, nudgeX),
        components: [cons.unicode!, PULLI],
        ligatureKind: "syllable",
      }));
    }
  }

  // Append unencoded contextual alternates (.alt1, .alt2) without colliding with Unicode mappings.
  const suppliedAlts = new Set<string>();
  for (const alt of explicitAlts) {
    if (!alt.traced?.length || alt.altOf === undefined) continue;
    const altIdx = alt.altIndex ?? 1;
    suppliedAlts.add(`${alt.altOf}:${altIdx}`);
    const laid = layoutGlyph(alt.traced, alt.params, alt.isMark);
    glyphs.push(ensurePositiveExportMetrics({
      name: uniqueName(alt.name),
      advance: laid.advance,
      contours: laid.contours,
      altOf: alt.altOf,
      altIndex: altIdx,
      ...(alt.isMark ? { isMark: true } : null),
    }));
  }
  if (options.calt) {
    for (const { source: s, glyph: g } of baseForCalt) {
      if (!s.traced?.length) continue;
      for (const altIndex of [1, 2] as const) {
        if (suppliedAlts.has(`${s.unicode}:${altIndex}`)) continue;
        const altTraced = applyAlternateToFontContours(s.traced, s.unicode, altIndex);
        const tf = variantTransformFor(s.unicode, altIndex);
        const altParams: GlyphParams = {
          ...s.params,
          lsb: Math.round(s.params.lsb * tf.scaleX),
          rsb: Math.round(s.params.rsb * tf.scaleX),
        };
        const laid = layoutGlyph(altTraced, altParams, false);
        glyphs.push(ensurePositiveExportMetrics({
          name: uniqueName(`${g.name}.alt${altIndex}`),
          advance: laid.advance,
          contours: laid.contours,
          altOf: s.unicode,
          altIndex,
        }));
      }
    }
  }

  const drawn = new Set(sources.filter((s) => s.traced?.length && s.altOf === undefined).map((s) => s.unicode));
  return { glyphs, skippedDuplicates, drawnCount, kerning: syllableKerning(listSyllables(drawn), spacing) };
}

/** GPOS pair adjustments plus Tamil magnetic mark/mkmk attachment anchors when Tamil marks are present. */
export function buildKerningGpos(glyphs: ExportGlyph[], kerning: CpPair[]): Uint8Array | null {
  const gid = new Map<number, number>();
  glyphs.forEach((g, i) => g.unicode !== undefined && gid.set(g.unicode, i));
  const pairs = kerning.flatMap((k) => {
    const left = gid.get(k.left), right = gid.get(k.right);
    return left === undefined || right === undefined ? [] : [{ left, right, value: k.value }];
  });

  // Compute GPOS mark (Lookup 4) and mkmk (Lookup 6) anchors for Tamil marks (e.g. pulli ் and post-base hooks ி/ீ).
  const marks: MarkRecordInput[] = [];
  const mkmkMarks: MarkRecordInput[] = [];
  const mkmkBases: BaseRecordInput[] = [];
  const bases: BaseRecordInput[] = [];

  const pulliGid = gid.get(PULLI);
  const pulliGlyph = pulliGid !== undefined ? glyphs[pulliGid] : undefined;
  const pulliBB = pulliGlyph?.contours.length ? bboxOf(pulliGlyph.contours) : null;
  if (pulliGid !== undefined && pulliBB) {
    const mx = Math.round((pulliBB.xMin + pulliBB.xMax) / 2);
    const my = Math.round(pulliBB.yMin);
    marks.push({ glyph: pulliGid, anchor: { x: mx, y: my }, markClass: 0 });
    mkmkMarks.push({ glyph: pulliGid, anchor: { x: mx, y: my }, markClass: 0 });
    mkmkBases.push({ glyph: pulliGid, anchors: [{ x: mx, y: Math.round(pulliBB.yMax + PULLI_GAP) }] });
  }

  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i]!;
    if (g.unicode === undefined || !g.contours.length) continue;
    if (g.isMark && g.unicode !== PULLI) {
      const bb = bboxOf(g.contours);
      if (bb) {
        const mx = Math.round((bb.xMin + bb.xMax) / 2);
        marks.push({ glyph: i, anchor: { x: mx, y: Math.round(bb.yMin) }, markClass: 0 });
        mkmkMarks.push({ glyph: i, anchor: { x: mx, y: Math.round(bb.yMin) }, markClass: 0 });
        mkmkBases.push({ glyph: i, anchors: [{ x: mx, y: Math.round(bb.yMax + PULLI_GAP) }] });
      }
      continue;
    }
    if (isTamilConsonant(g.unicode) || (g.unicode >= 0x0b85 && g.unicode <= 0x0b94)) {
      const att = analyzeBaseAttachment(g.contours, PULLI_GAP);
      if (att) {
        bases.push({
          glyph: i,
          anchors: [{ x: Math.round(att.xCenter), y: Math.round(att.restY) }],
        });
      }
    }
  }

  // Note: Spacing vowel signs (ி 0x0BBF, ீ 0x0BC0) must keep their positive horizontal advance and are
  // handled via GSUB joined syllables or GPOS 'kern' rather than MarkToBase (which zeroes mark advance in CoreText).
  const hasMarks = marks.length > 0 && bases.length > 0;
  return buildGpos(
    pairs,
    hasMarks
      ? {
          markToBase: { markClassCount: 1, marks, bases },
          ...(mkmkMarks.length && mkmkBases.length
            ? { markToMark: { markClassCount: 1, marks: mkmkMarks, bases: mkmkBases } }
            : {}),
        }
      : undefined,
  );
}

/** GDEF classification table: 1 = Base, 2 = Ligature, 3 = Mark. */
export function buildFontGdef(glyphs: ExportGlyph[]): Uint8Array | null {
  const hasClassifiable = glyphs.some(
    (g) => g.isMark || Boolean(g.components?.length) || (g.unicode !== undefined && isTamilCp(g.unicode)),
  );
  if (!hasClassifiable) return null;
  const classes = glyphs.map((g) => {
    if (g.isMark || g.unicode === PULLI || g.unicode === 0x0b82) return 3;
    if (g.components?.length) return 2;
    return 1;
  });
  return buildGdef(classes);
}

/** GSUB with Tamil ligatures (akhn, abvs, blws, psts, liga), Latin 'liga', and/or 'calt', or null when unneeded. */
export function buildTamilGsub(glyphs: ExportGlyph[]): Uint8Array | null {
  const hasTamil = glyphs.some((g) => (g.unicode !== undefined && isTamilCp(g.unicode)) || g.components);
  const gid = new Map<number, number>();
  glyphs.forEach((g, i) => g.unicode !== undefined && gid.set(g.unicode, i));
  const conjuncts: LigatureRule[] = [];
  const aboveSyllables: LigatureRule[] = [];
  const belowSyllables: LigatureRule[] = [];
  const syllables: LigatureRule[] = [];
  const latinLigatures: LigatureRule[] = [];
  const caltMap = new Map<number, { alt1?: number; alt2?: number }>();

  glyphs.forEach((g, i) => {
    if (g.altOf !== undefined) {
      const baseGid = gid.get(g.altOf);
      if (baseGid !== undefined) {
        const entry = caltMap.get(baseGid) ?? {};
        if (g.altIndex === 1) entry.alt1 = i;
        else if (g.altIndex === 2) entry.alt2 = i;
        caltMap.set(baseGid, entry);
      }
      return;
    }
    if (!g.components) return;
    const ids = g.components.map((c) => gid.get(c));
    if (ids.some((id) => id === undefined)) return;
    if (g.ligatureKind === "latin" || g.components.every((c) => !isTamilCp(c))) {
      latinLigatures.push({ components: ids as number[], glyph: i });
    } else if (g.ligatureKind === "conjunct") {
      conjuncts.push({ components: ids as number[], glyph: i });
    } else {
      const rule: LigatureRule = { components: ids as number[], glyph: i };
      syllables.push(rule);
      const sign = g.components[g.components.length - 1];
      if (sign === VOWEL_U || sign === VOWEL_UU) {
        belowSyllables.push(rule);
      } else {
        // Pulli (்) and above-base / post-base hook signs (ி, ீ)
        aboveSyllables.push(rule);
      }
    }
  });

  const calt: CaltRule[] = [];
  for (const [base, alts] of caltMap) {
    if (alts.alt1 !== undefined && alts.alt2 !== undefined) {
      calt.push({ base, alt1: alts.alt1, alt2: alts.alt2 });
    }
  }

  if (!hasTamil && !calt.length && !latinLigatures.length) return null;
  return buildGsub({ conjuncts, aboveSyllables, belowSyllables, syllables, ligatures: latinLigatures, calt });
}

export const buildFontGsub = buildTamilGsub;

function toOpentypePath(contours: Contour[]): Path {
  const path = new Path();
  const r = Math.round;
  for (const c of contours) {
    path.moveTo(r(c.start[0]), r(c.start[1]));
    for (const s of c.segs) {
      if (s.t === "L") path.lineTo(r(s.p[0]), r(s.p[1]));
      else path.curveTo(r(s.c1[0]), r(s.c1[1]), r(s.c2[0]), r(s.c2[1]), r(s.p[0]), r(s.p[1]));
    }
    path.close();
  }
  return path;
}

export function buildFont(glyphs: ExportGlyph[], meta: FontMeta, metrics: Metrics): Font {
  const n = resolveNames(meta);
  const otGlyphs = glyphs.map((raw) => {
    const g = ensurePositiveExportMetrics(raw);
    const bb = g.contours.length ? bboxOf(g.contours) : null;
    const lsb = bb ? Math.round(bb.xMin) : 0;
    return new Glyph({
      name: g.name,
      unicode: g.unicode,
      unicodes: g.unicode !== undefined ? [g.unicode] : [],
      advanceWidth: g.advance,
      leftSideBearing: lsb,
      path: toOpentypePath(g.contours),
    });
  });
  // The name table, weight and style bits opentype.js writes are replaced in finalizeSfnt; these feed the CFF top dict and preview.
  return new Font({
    familyName: n.legacyFamily,
    styleName: n.legacySubfamily,
    fullName: n.fullName,
    postScriptName: n.postScriptName,
    unitsPerEm: UNITS_PER_EM,
    ascender: metrics.ascender,
    descender: -Math.abs(metrics.descender),
    designer: meta.designer.trim() || undefined,
    version: n.versionString,
    description: meta.description.trim() || "Made with TypeCraft",
    license: meta.license.trim() || undefined,
    copyright: meta.copyright.trim() || undefined,
    glyphs: otGlyphs,
    tables: { os2: { sxHeight: Math.round(metrics.xHeight), sCapHeight: Math.round(metrics.capHeight) } },
  } as ConstructorParameters<typeof Font>[0]);
}

/** Writes our name table and the style/version/embedding fields opentype.js doesn't expose, with fresh checksums. */
export function finalizeSfnt(
  buf: ArrayBuffer,
  n: ResolvedNames,
  gsub: Uint8Array | null = null,
  gpos: Uint8Array | null = null,
  gdef: Uint8Array | null = null,
): ArrayBuffer {
  const sfnt = readSfnt(buf);
  sfnt.tables.delete("ltag");
  if (gsub) sfnt.tables.set("GSUB", gsub);
  if (gpos) sfnt.tables.set("GPOS", gpos);
  if (gdef) sfnt.tables.set("GDEF", gdef);
  sfnt.tables.set("name", buildNameTable(n.records));
  const head = sfnt.tables.get("head");
  if (head) {
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    dv.setInt32(4, Math.round(n.fontRevision * 65536)); // fontRevision (Fixed)
    dv.setUint16(44, n.macStyle);
  }
  const os2 = sfnt.tables.get("OS/2");
  if (os2) {
    const dv = new DataView(os2.buffer, os2.byteOffset, os2.byteLength);
    dv.setUint16(4, n.weightClass);
    dv.setUint16(8, n.fsType);
    for (let i = 0; i < 4; i++) dv.setUint8(58 + i, n.vendorId.charCodeAt(i));
    // Keep USE_TYPO_METRICS / WWS bits, replace the style-linking bits.
    dv.setUint16(62, (dv.getUint16(62) & ~0b1100001) | n.fsSelection);
  }
  return writeSfnt(sfnt);
}

export function buildOtf(glyphs: ExportGlyph[], meta: FontMeta, metrics: Metrics, kerning: CpPair[] = []): ArrayBuffer {
  const normalized = glyphs.map((g) => ensurePositiveExportMetrics(g));
  const raw = buildFont(normalized, meta, metrics).toArrayBuffer();
  return finalizeSfnt(
    raw,
    resolveNames(meta),
    buildTamilGsub(normalized),
    buildKerningGpos(normalized, kerning),
    buildFontGdef(normalized),
  );
}

export function buildTtf(glyphs: ExportGlyph[], meta: FontMeta, metrics: Metrics, kerning: CpPair[] = []): ArrayBuffer {
  const normalized = glyphs.map((g) => ensurePositiveExportMetrics(g));
  return otfToTtf(buildOtf(normalized, meta, metrics, kerning), normalized.map((g) => g.contours));
}

/** PostScript name (name ID 6): the custom one if valid, else ASCII-only "Family-Style". */
export function postScriptName(meta: FontMeta) {
  return resolveNames(meta).postScriptName;
}

export function fileBaseName(meta: FontMeta) {
  return postScriptName(meta);
}

// Real Indic shaping, rather than opentype.js's Latin-oriented stringToGlyphs.
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parse } from "opentype.js";
import * as hb from "harfbuzzjs";
import { buildOtf, buildTtf, collectExportGlyphs, DEFAULT_META, MIN_SIDE_BEARING, type GlyphSource } from "../font";
import { DEFAULT_PARAMS } from "../layout";
import { glyphNameFor } from "../charsets";
import { readSfnt } from "../sfnt";
import { ligatureByText, PULLI } from "../tamil";
import type { Contour } from "../contours";

const box: Contour = { start: [0, 0], segs: [{ t: "L", p: [300, 0] }, { t: "L", p: [300, 500] }, { t: "L", p: [0, 500] }, { t: "L", p: [0, 0] }] };
const source = (unicode: number): GlyphSource => ({ unicode, name: glyphNameFor(unicode), isMark: false, traced: [box], params: DEFAULT_PARAMS });
const metrics = { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 };
const joined = ["கி", "கீ", "கு", "கூ"].map((s) => {
  const lig = ligatureByText(s);
  if (!lig) throw new Error(`Missing ${s} mapping`);
  return lig.id;
});
const { glyphs } = collectExportGlyphs([0x0b95, 0x0bbe, 0x0bbf, 0x0bc0, 0x0bc1, 0x0bc2, 0x0bc6, 0x0bc7, 0x0bc8, 0x0bd7, ...joined].map(source), metrics, 250);
const cases: [string, string[]][] = [
  ["க", ["uni0B95"]], ["கா", ["uni0B95", "uni0BBE"]],
  ["கி", ["uni0B950BBF"]], ["கீ", ["uni0B950BC0"]],
  ["கு", ["uni0B950BC1"]], ["கூ", ["uni0B950BC2"]],
  ["கெ", ["uni0BC6", "uni0B95"]], ["கே", ["uni0BC7", "uni0B95"]],
  ["கை", ["uni0BC8", "uni0B95"]], ["கொ", ["uni0BC6", "uni0B95", "uni0BBE"]],
  ["கோ", ["uni0BC7", "uni0B95", "uni0BBE"]], ["கௌ", ["uni0BC6", "uni0B95", "uni0BD7"]],
];
for (const [format, build] of [["OTF", buildOtf], ["TTF", buildTtf]] as const) {
  describe(`${format} Tamil க vowel series`, () => {
    const font = new hb.Font(new hb.Face(new hb.Blob(build(glyphs, DEFAULT_META, metrics))));
    for (const [text, expected] of cases) {
      it(`shapes ${text} into the correct joined or visual-order glyphs`, () => {
        const buffer = new hb.Buffer();
        buffer.addText(text);
        buffer.guessSegmentProperties();
        hb.shape(font, buffer);
        const ids = buffer.getGlyphInfos().map((g) => g.codepoint);
        expect(ids).not.toContain(0);
        expect(ids.map((id) => glyphs[id]?.name)).toEqual(expected);
        expect(buffer.getGlyphPositions().every((p) => p.xAdvance > 0)).toBe(true);
      });
    }
  });
}

describe("CoreText / Procreate Tamil export guarantees (hmtx, GSUB taml/tml2, GDEF, marks)", () => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Contour => ({
    start: [x0, y0],
    segs: [
      { t: "L", p: [x1, y0] },
      { t: "L", p: [x1, y1] },
      { t: "L", p: [x0, y1] },
      { t: "L", p: [x0, y0] },
    ],
  });

  const tamilSources: GlyphSource[] = [
    // Consonants including ந (0x0BA8), த (0x0BA4), க (0x0B95), ள (0x0BB3), ன (0x0BA9)
    ...[0x0b95, 0x0ba4, 0x0ba8, 0x0ba9, 0x0bb3, 0x0bb7, 0x0bb8, 0x0bb0].map((cp) => ({
      unicode: cp,
      name: glyphNameFor(cp),
      isMark: false,
      traced: [rect(0, 0, 320, 500)],
      params: DEFAULT_PARAMS,
    })),
    // Pulli (combining mark)
    { unicode: PULLI, name: glyphNameFor(PULLI), isMark: true, traced: [rect(0, 560, 60, 620)], params: DEFAULT_PARAMS },
    // Spacing signs (ி, ீ) + u/uu signs
    ...[0x0bbf, 0x0bc0, 0x0bc1, 0x0bc2].map((cp) => ({
      unicode: cp,
      name: glyphNameFor(cp),
      isMark: false,
      traced: [rect(0, 0, 200, 500)],
      params: DEFAULT_PARAMS,
    })),
    // Joined syllables: கு, து, க்ஷ, ஸ்ரீ
    ...["கு", "து", "க்ஷ", "ஸ்ரீ"].map((s) => {
      const lig = ligatureByText(s)!;
      return {
        unicode: lig.id,
        name: glyphNameFor(lig.id),
        isMark: false,
        traced: [rect(0, 0, 360, 500)],
        params: DEFAULT_PARAMS,
      };
    }),
    // Glyph with extreme positive/negative offsetX and zero bearings that previously clipped/overlapped
    {
      unicode: 0x0041,
      name: "A",
      isMark: false,
      traced: [rect(0, 0, 300, 700)],
      params: { ...DEFAULT_PARAMS, lsb: 0, rsb: 0, offsetX: -45 },
    },
    {
      unicode: 0x0042,
      name: "B",
      isMark: false,
      traced: [rect(0, 0, 300, 700)],
      params: { ...DEFAULT_PARAMS, lsb: 20, rsb: 10, offsetX: 80 },
    },
  ];

  const { glyphs: procreateGlyphs, kerning } = collectExportGlyphs(tamilSources, metrics, 250);

  for (const [format, build] of [["OTF", buildOtf], ["TTF", buildTtf]] as const) {
    it(`${format}: registers abvs, blws, psts, and liga under taml & tml2 and shapes து, ந்து, கு, ள், ன்`, () => {
      const bytes = build(procreateGlyphs, DEFAULT_META, metrics, kerning);
      const parsed = parse(bytes);
      const sfnt = readSfnt(bytes);
      expect(sfnt.tables.has("GDEF")).toBe(true);

      const gsub = parsed.tables["gsub"] as unknown as {
        scripts: { tag: string; script: { defaultLangSys: { featureIndexes: number[] } } }[];
        features: { tag: string }[];
      };
      const scriptMap = new Map(
        gsub.scripts.map((s) => [s.tag, s.script.defaultLangSys.featureIndexes.map((idx) => gsub.features[idx]!.tag)]),
      );

      for (const scriptTag of ["taml", "tml2"]) {
        const tags = scriptMap.get(scriptTag) ?? [];
        expect(tags).toEqual(expect.arrayContaining(["abvs", "akhn", "blws", "liga", "psts"]));
      }

      // Verify hmtx positive padding for every non-combining drawn glyph (including A, B, து, கு, ள், ன்)
      for (let i = 0; i < parsed.glyphs.length; i++) {
        const g = procreateGlyphs[i]!;
        if (g.isMark || g.name === ".notdef" || !g.contours.length) continue;
        const otG = parsed.glyphs.get(i);
        const bb = otG.getBoundingBox();
        expect(otG.leftSideBearing).toBeGreaterThanOrEqual(MIN_SIDE_BEARING - 1);
        expect(otG.advanceWidth).toBeGreaterThanOrEqual(Math.round(bb.x2) + MIN_SIDE_BEARING - 1);
      }

      // Shape reported failing Tamil words/syllables and verify positive advances + zero negative shifts
      const hbFont = new hb.Font(new hb.Face(new hb.Blob(bytes)));
      for (const word of ["து", "ந்து", "கு", "ள்", "ன்", "கி", "கீ"]) {
        const buffer = new hb.Buffer();
        buffer.addText(word);
        buffer.guessSegmentProperties();
        hb.shape(hbFont, buffer);
        const infos = buffer.getGlyphInfos();
        const positions = buffer.getGlyphPositions();
        expect(infos.every((inf) => inf.codepoint !== 0)).toBe(true);
        expect(positions.every((pos) => pos.xAdvance > 0 && pos.xOffset >= 0)).toBe(true);
      }
    });
  }
});
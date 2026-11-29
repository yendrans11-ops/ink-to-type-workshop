// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parse } from "opentype.js";
import * as hb from "harfbuzzjs";
import { CHARSETS, displayLabel, formatCodepoint, glyphNameFor, parseCodepointInput } from "../charsets";
import type { Contour, P } from "../contours";
import { buildOtf, buildTtf, collectExportGlyphs, DEFAULT_META, type GlyphSource, type Metrics } from "../font";
import { compileCanvasFont, type CanvasGlyph } from "../fontCompiler";
import { buildGsub } from "../gsub";
import { DEFAULT_PARAMS } from "../layout";
import { ANTI_ROBOT_LIGATURES, LATIN_LIGATURE_BASE, latinLigatureByText } from "../ligatures";
import type { GlyphRecord } from "../store";
import { toCanvasGlyph } from "../useInstantFont";

const metrics: Metrics = { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 };

const boxContour = (x0: number, y0: number, x1: number, y1: number): Contour => ({
  start: [x0, y0],
  segs: [
    { t: "L", p: [x1, y0] },
    { t: "L", p: [x1, y1] },
    { t: "L", p: [x0, y1] },
    { t: "L", p: [x0, y0] },
  ],
});

const boxPoly = (x0: number, y0: number, x1: number, y1: number): P[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const shapeNames = (bytes: ArrayBuffer, text: string, glyphNameAt: (gid: number) => string | undefined, features?: hb.Feature[]) => {
  const font = new hb.Font(new hb.Face(new hb.Blob(bytes)));
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  hb.shape(font, buffer, features);
  return buffer.getGlyphInfos().map((g) => glyphNameAt(g.codepoint));
};

describe("Anti-Robot Latin ligatures preset & registry", () => {
  it("registers the Anti-Robot Ligatures preset and naming helpers", () => {
    const preset = CHARSETS.find((c) => c.id === "anti-robot-ligatures");
    expect(preset).toBeDefined();
    expect(preset!.script).toBe("Latin");
    expect(preset!.chars).toHaveLength(ANTI_ROBOT_LIGATURES.length);

    expect(glyphNameFor(LATIN_LIGATURE_BASE)).toBe("t_t");
    expect(displayLabel(LATIN_LIGATURE_BASE)).toBe("tt");
    expect(formatCodepoint(LATIN_LIGATURE_BASE)).toBe("liga: tt (U+0074 U+0074)");
    expect(parseCodepointInput("tt")).toBe(LATIN_LIGATURE_BASE);
    expect(parseCodepointInput("U+0074 U+0074")).toBe(LATIN_LIGATURE_BASE);
  });

  it("includes Latin ligatures in toCanvasGlyph for instant preview", () => {
    const rec: GlyphRecord = {
      id: "tt",
      name: "t_t",
      unicode: LATIN_LIGATURE_BASE,
      templateCp: LATIN_LIGATURE_BASE,
      isMark: false,
      source: null,
      traced: [boxContour(40, 0, 520, 620)],
      empty: false,
      params: { ...DEFAULT_PARAMS },
      strokes: [{ size: 60, smooth: 0.35, penStyle: "pen", pts: [0.2, 0.5, 0.5, 0.8, 0.5, 0.5] }],
    };
    const cg = toCanvasGlyph(rec);
    expect(cg).not.toBeNull();
    expect(cg!.name).toBe("t_t");
    expect(cg!.components).toEqual([0x74, 0x74]);
    expect(cg!.polygons?.length).toBe(1);
  });
});

describe("OpenType 'liga' GSUB & Compiler Round-Trip", () => {
  it("links 'liga' in both DFLT and latn scripts with LookupType 4 Format 1 mapping [t, t] -> t_t", () => {
    const tGid = 2;
    const ttGid = 3;
    const gsubBytes = buildGsub({
      ligatures: [{ components: [tGid, tGid], glyph: ttGid }],
    });
    expect(gsubBytes.length).toBeGreaterThan(10);

    // Wrap into a real font via compileCanvasFont and parse with opentype.js
    const canvasGlyphs: CanvasGlyph[] = [
      { unicode: 0x6c, name: "l", polygons: [boxPoly(40, 80, 120, 400)], lsb: 30, rsb: 30 }, // gid 2
      { unicode: 0x65, name: "e", polygons: [boxPoly(40, 150, 180, 400)], lsb: 35, rsb: 35 }, // gid 3
      { unicode: 0x74, name: "t", polygons: [boxPoly(40, 100, 160, 400)], lsb: 30, rsb: 30 }, // gid 4
      { unicode: 0x72, name: "r", polygons: [boxPoly(40, 150, 140, 400)], lsb: 30, rsb: 30 }, // gid 5
      {
        unicode: LATIN_LIGATURE_BASE + 0,
        name: "t_t",
        components: [0x74, 0x74],
        polygons: [boxPoly(20, 100, 260, 400)],
        lsb: 25,
        rsb: 25,
      },
      {
        unicode: LATIN_LIGATURE_BASE + 1,
        name: "l_l",
        components: [0x6c, 0x6c],
        polygons: [boxPoly(20, 80, 200, 400)],
        lsb: 25,
        rsb: 25,
      },
    ];

    const buf = compileCanvasFont(canvasGlyphs);
    const f = parse(buf);

    const gsub = f.tables["gsub"] as unknown as {
      scripts: { tag: string; script: { defaultLangSys: { featureIndexes: number[] } } }[];
      features: { tag: string; feature: { lookupListIndexes: number[] } }[];
      lookups: {
        lookupType: number;
        subtables: { substFormat: number; coverage: { glyphs: number[] }; ligatureSets: { glyphCount: number; ligGlyph: number; components: number[] }[][] }[];
      }[];
    };

    const scriptTags = gsub.scripts.map((s) => s.tag);
    expect(scriptTags).toContain("DFLT");
    expect(scriptTags).toContain("latn");

    const ligaFeatureIdx = gsub.features.findIndex((feat) => feat.tag === "liga");
    expect(ligaFeatureIdx).toBeGreaterThanOrEqual(0);

    const dfltScript = gsub.scripts.find((s) => s.tag === "DFLT")!;
    const latnScript = gsub.scripts.find((s) => s.tag === "latn")!;
    expect(dfltScript.script.defaultLangSys.featureIndexes).toContain(ligaFeatureIdx);
    expect(latnScript.script.defaultLangSys.featureIndexes).toContain(ligaFeatureIdx);

    const ligaLookupIdx = gsub.features[ligaFeatureIdx]!.feature.lookupListIndexes[0]!;
    const ligaLookup = gsub.lookups[ligaLookupIdx]!;
    expect(ligaLookup.lookupType).toBe(4);
    expect(ligaLookup.subtables[0]!.substFormat).toBe(1);

    // Inspect t_t and l_l in parsed opentype.js glyph table (CFF charset names, unencoded in cmap, proper advances)
    const parsedGlyphs = Array.from({ length: f.glyphs.length }, (_, i) => f.glyphs.get(i));
    const ttGlyph = parsedGlyphs.find((g) => g.name === "t_t")!;
    const llGlyph = parsedGlyphs.find((g) => g.name === "l_l")!;
    expect(ttGlyph).toBeDefined();
    expect(llGlyph).toBeDefined();
    expect(ttGlyph.name).toBe("t_t");
    expect(ttGlyph.unicodes).toEqual([]);
    expect(ttGlyph.advanceWidth).toBe(530); // lsb 25 + (260-20)*2=480 + rsb 25
    expect(llGlyph.name).toBe("l_l");
    expect(llGlyph.unicodes).toEqual([]);
    expect(llGlyph.advanceWidth).toBe(410); // lsb 25 + (200-20)*2=360 + rsb 25

    // Verify LookupType 4 maps [gid('t'), gid('t')] -> gid('t_t')
    const tGlyphId = f.charToGlyphIndex("t");
    const ttGlyphId = ttGlyph.index;
    const covIdx = ligaLookup.subtables[0]!.coverage.glyphs.indexOf(tGlyphId);
    expect(covIdx).toBeGreaterThanOrEqual(0);
    const tLigSet = ligaLookup.subtables[0]!.ligatureSets[covIdx]!;
    expect(tLigSet.some((entry) => entry.ligGlyph === ttGlyphId && entry.components.length === 1 && entry.components[0] === tGlyphId)).toBe(true);

    // Typing substitution via HarfBuzz shaper on instant compiled font
    expect(shapeNames(buf, "letter", (gid) => f.glyphs.get(gid)?.name ?? undefined)).toEqual(["l", "e", "t_t", "e", "r"]);
    expect(shapeNames(buf, "ll", (gid) => f.glyphs.get(gid)?.name ?? undefined)).toEqual(["l_l"]);
  });

  for (const [label, build] of [["OTF", buildOtf], ["TTF", buildTtf]] as const) {
    it(`${label}: full binary assembly substitutes double letters and connecting pairs in "little yellow coffee balloon on the street"`, () => {
      const baseLetters = ["l", "i", "t", "e", "y", "o", "w", "c", "f", "b", "a", "n", "h", "s", "r"];
      const ligTexts = ["tt", "ll", "ee", "oo", "st", "th"];

      const sources: GlyphSource[] = [
        ...baseLetters.map((ch) => {
          const cp = ch.codePointAt(0)!;
          return { name: glyphNameFor(cp), unicode: cp, isMark: false, traced: [boxContour(40, 0, 260, 550)], params: DEFAULT_PARAMS };
        }),
        ...ligTexts.map((txt) => {
          const def = latinLigatureByText(txt)!;
          return { name: def.name, unicode: def.id, isMark: false, traced: [boxContour(40, 0, 520, 550)], params: DEFAULT_PARAMS };
        }),
      ];

      const { glyphs } = collectExportGlyphs(sources, metrics, 250, {}, { calt: true });
      const bytes = build(glyphs, DEFAULT_META, metrics);

      const shapedLetter = shapeNames(bytes, "letter", (gid) => glyphs[gid]?.name);
      expect(shapedLetter).toEqual(["l", "e", "t_t", "e", "r"]);

      const sentence = "little yellow coffee balloon on the street";
      const shapedSentence = shapeNames(bytes, sentence, (gid) => glyphs[gid]?.name);
      expect(shapedSentence).toContain("t_t");
      expect(shapedSentence).toContain("l_l");
      expect(shapedSentence).toContain("e_e");
      expect(shapedSentence).toContain("o_o");
      expect(shapedSentence).toContain("s_t");
      expect(shapedSentence).toContain("t_h");
    });
  }
});

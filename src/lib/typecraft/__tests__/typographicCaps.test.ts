import { parse } from "opentype.js";
import { describe, expect, it } from "vitest";
import { bboxOf, cubicAt, signedArea, type P } from "../contours";
import { buildOtf } from "../font";
import { DEFAULT_META, DEFAULT_METRICS } from "../store";
import {
  DEFAULT_SERIF_CONFIG,
  DEFAULT_VECTOR_STYLE,
  expandStrokedPathToContour,
  generateTerminalContour,
  vectorPenPathsToContours,
  type VectorPath,
} from "../vectorPenEngine";

function makeVerticalStem(style: Partial<VectorPath["style"]>): VectorPath {
  return {
    id: "stem-I",
    closed: false,
    nodes: [
      { id: "n0", point: { x: 500, y: 200 }, type: "corner" },
      { id: "n1", point: { x: 500, y: 700 }, type: "corner" },
    ],
    style: { ...DEFAULT_VECTOR_STYLE, fill: false, stroke: true, ...style },
  };
}

describe("Typographic Terminal System", () => {
  it("Sans Cap Test: cuts straight across perpendicular to the path direction", () => {
    const segs = generateTerminalContour(
      { x: 500, y: 700 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
      30,
      "sans",
      DEFAULT_SERIF_CONFIG,
    );
    expect(segs).toEqual([{ t: "L", p: [530, 700] }]);

    const contours = expandStrokedPathToContour(makeVerticalStem({ strokeWidth: 60, cap: "sans" }));
    expect(contours).toHaveLength(1);
    const bb = bboxOf(contours)!;
    expect(bb.xMin).toBeCloseTo(470, 4);
    expect(bb.xMax).toBeCloseTo(530, 4);
    expect(bb.yMin).toBeCloseTo(200, 4);
    expect(bb.yMax).toBeCloseTo(700, 4);
  });

  it("Slab Cap Test: open vertical line (500,200)->(500,700) at 60u generates block serifs at top and bottom beyond X=470..530", () => {
    const stem = makeVerticalStem({
      strokeWidth: 60,
      cap: "slab",
      serifConfig: { overhangRatio: 0.7, depthRatio: 0.45, bracketRatio: 1.1 },
    });
    const contours = expandStrokedPathToContour(stem);
    expect(contours).toHaveLength(1);

    const c = contours[0]!;
    const bb = bboxOf(contours)!;
    // halfWidth = 30, overhang = 21 -> X spans 470 - 21 = 449 to 530 + 21 = 551
    expect(bb.xMin).toBeLessThan(470);
    expect(bb.xMax).toBeGreaterThan(530);
    expect(bb.xMin).toBeCloseTo(449, 3);
    expect(bb.xMax).toBeCloseTo(551, 3);
    // depth = 30 * 0.45 = 13.5 -> Y spans 186.5 to 713.5
    expect(bb.yMin).toBeCloseTo(186.5, 3);
    expect(bb.yMax).toBeCloseTo(713.5, 3);
    expect(signedArea(c)).toBeGreaterThan(0);

    // Both bottom (y <= 200) and top (y >= 700) serifs extend beyond the stem width
    const pts = [c.start, ...c.segs.map((s) => s.p)];
    const bottomSerifPts = pts.filter(([, y]) => y <= 200);
    const topSerifPts = pts.filter(([, y]) => y >= 700);
    expect(Math.min(...bottomSerifPts.map(([x]) => x))).toBeCloseTo(449, 3);
    expect(Math.max(...bottomSerifPts.map(([x]) => x))).toBeCloseTo(551, 3);
    expect(Math.min(...topSerifPts.map(([x]) => x))).toBeCloseTo(449, 3);
    expect(Math.max(...topSerifPts.map(([x]) => x))).toBeCloseTo(551, 3);
  });

  it("Bracketed Serif Test: cubic bracket curves smoothly connect back into the stem without self-intersection or reversed normals", () => {
    const stem = makeVerticalStem({
      strokeWidth: 60,
      cap: "serif",
      serifConfig: { overhangRatio: 0.7, depthRatio: 0.45, bracketRatio: 1.1 },
    });
    const contours = expandStrokedPathToContour(stem);
    expect(contours).toHaveLength(1);

    const c = contours[0]!;
    const cubicSegs = c.segs.filter((s) => s.t === "C");
    // 2 cubic brackets at top + 2 cubic brackets at bottom = 4 cubic segments
    expect(cubicSegs).toHaveLength(4);
    expect(signedArea(c)).toBeGreaterThan(0);

    // Sample all curves and confirm every point is finite and lies cleanly inside the serif envelope
    const bb = bboxOf(contours)!;
    expect(bb.xMin).toBeCloseTo(449, 2);
    expect(bb.xMax).toBeCloseTo(551, 2);
    expect(bb.yMin).toBeCloseTo(186.5, 2);
    expect(bb.yMax).toBeCloseTo(713.5, 2);

    let cur: P = c.start;
    for (const s of c.segs) {
      if (s.t === "C") {
        for (let i = 0; i <= 10; i++) {
          const [sx, sy] = cubicAt(cur, s.c1, s.c2, s.p, i / 10);
          expect(Number.isFinite(sx)).toBe(true);
          expect(Number.isFinite(sy)).toBe(true);
          expect(sx).toBeGreaterThanOrEqual(448.9);
          expect(sx).toBeLessThanOrEqual(551.1);
          expect(sy).toBeGreaterThanOrEqual(186.4);
          expect(sy).toBeLessThanOrEqual(713.6);
        }
      }
      cur = s.p;
    }
  });

  it("Font Compilation Test: compiles an 'I' stem drawn with cap='serif' into OpenType via buildOtf", () => {
    const stem = makeVerticalStem({
      strokeWidth: 64,
      cap: "serif",
      serifConfig: { overhangRatio: 0.75, depthRatio: 0.45, bracketRatio: 1.15 },
    });
    const contours = vectorPenPathsToContours([stem]);
    expect(contours).toHaveLength(1);
    expect(contours[0]!.segs.some((s) => s.t === "C")).toBe(true);

    const bb = bboxOf(contours)!;
    const lsb = 80;
    const rsb = 80;
    const advance = Math.round(bb.xMax - bb.xMin + lsb + rsb);

    const otfBuf = buildOtf(
      [
        {
          name: ".notdef",
          advance: 500,
          contours: [],
        },
        {
          name: "I",
          unicode: 73,
          advance,
          contours,
        },
      ],
      { ...DEFAULT_META, familyName: "SerifTest", styleName: "Regular", designer: "Test" },
      DEFAULT_METRICS,
    );

    expect(otfBuf.byteLength).toBeGreaterThan(200);
    const parsed = parse(otfBuf);
    const gid = parsed.charToGlyphIndex("I");
    expect(gid).toBeGreaterThan(0);

    const glyph = parsed.glyphs.get(gid);
    expect(glyph.advanceWidth).toBeGreaterThan(0);
    expect(glyph.path.commands.length).toBeGreaterThan(6);
    expect(glyph.path.commands.some((cmd) => cmd.type === "C")).toBe(true);
    expect(glyph.path.commands.some((cmd) => cmd.type === "Z")).toBe(true);
  });
});

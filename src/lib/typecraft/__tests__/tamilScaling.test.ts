// @vitest-environment jsdom
import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FittedGlyphGuide } from "@/components/typecraft/FittedGlyphGuide";
import { classifyTamilGlyph, getDrawPadReferenceFontSize, getTileReferenceFontSize } from "../tamilScaling";
import { getSlotTamilReferenceSize } from "../template";

describe("Tiered Optical Tamil Scaling & Uniform Baseline", () => {
  it("keeps standalone vowels, consonants, and pulli forms in 'single', separating 'medium' and 'wide'", () => {
    for (const ch of ["அ", "ஆ", "இ", "ஈ", "உ", "ஊ", "எ", "ஏ", "ஐ", "ஒ", "ஓ", "ஔ", "க", "ப", "ழ", "ஞ", "க்", "ன்"]) {
      expect(classifyTamilGlyph(ch)).toBe("single");
    }
    expect(classifyTamilGlyph("கி")).toBe("medium");
    expect(classifyTamilGlyph("கு")).toBe("medium");
    expect(classifyTamilGlyph("மொ")).toBe("wide");
    expect(classifyTamilGlyph("மோ")).toBe("wide");
    expect(classifyTamilGlyph("ணோ")).toBe("wide");
    expect(classifyTamilGlyph("ளௌ")).toBe("wide");
    expect(classifyTamilGlyph("க்ஷ")).toBe("wide");
    expect(classifyTamilGlyph("A")).toBe("single");
  });

  it("enforces uniform 820px DrawPad font size for all single Tamil letters while scaling compounds safely", () => {
    expect(getDrawPadReferenceFontSize("A", false)).toBe(960);
    for (const ch of ["அ", "ஆ", "ஐ", "ஓ", "ஔ", "க", "க்"]) {
      expect(getDrawPadReferenceFontSize(ch, true)).toBe(820);
    }
    expect(getDrawPadReferenceFontSize("கி", true)).toBe(800);
    expect(getDrawPadReferenceFontSize("மொ", true)).toBe(700);
  });

  it("FittedGlyphGuide strictly locks single Tamil letters to baseline with no vertical/height shrinking", () => {
    const origGetBBox = (SVGElement.prototype as unknown as { getBBox?: () => DOMRect }).getBBox;
    // Simulate tall/descender bbox like 'ஓ' or 'ஆ' that previously triggered vertical shrinking
    (SVGElement.prototype as unknown as { getBBox: () => Partial<DOMRect> }).getBBox = () => ({
      x: 200,
      y: -140, // high ascender above baseline
      width: 600,
      height: 1120, // deep descender below 960
    });
    try {
      const { container: singleC } = render(
        createElement("svg", null, createElement(FittedGlyphGuide, { text: "ஓ", baseline: 800, fontSize: 820, tamil: true })),
      );
      const singleTransform = singleC.querySelector("g")?.getAttribute("transform") ?? "";
      expect(singleTransform).toContain("translate(500 800)");
      expect(singleTransform).not.toContain("scale(");

      // Wide syllable > 880px triggers widthScale proportionally
      (SVGElement.prototype as unknown as { getBBox: () => Partial<DOMRect> }).getBBox = () => ({
        x: 50,
        y: 100,
        width: 1100,
        height: 600,
      });
      const { container: wideC } = render(
        createElement("svg", null, createElement(FittedGlyphGuide, { text: "மொ", baseline: 800, fontSize: 700, tamil: true })),
      );
      const wideTransform = wideC.querySelector("g")?.getAttribute("transform") ?? "";
      expect(wideTransform).toContain("scale(0.8)");
    } finally {
      if (origGetBBox) {
        (SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = origGetBBox;
      } else {
        delete (SVGElement.prototype as unknown as { getBBox?: () => DOMRect }).getBBox;
      }
    }
  });

  it("returns optical grid tile font sizes matching Latin for single Tamil glyphs", () => {
    expect(getTileReferenceFontSize("A", false)).toBe(600);
    expect(getTileReferenceFontSize("க", true)).toBe(600);
    expect(getTileReferenceFontSize("க்", true)).toBe(600);
    expect(getTileReferenceFontSize("கி", true)).toBe(530);
    expect(getTileReferenceFontSize("மொ", true)).toBe(450);
  });

  it("computes per-slot template reference sizes without shrinking single Tamil consonants to wide compound bounds", () => {
    const box = 150;
    const fakeMeasure = (label: string, size: number) => {
      if (label === "க") return { width: 0.83 * size, ascent: 0.57 * size, descent: 0.01 * size };
      if (label === "கி") return { width: 1.0 * size, ascent: 0.72 * size, descent: 0.01 * size };
      return { width: 2.5 * size, ascent: 0.86 * size, descent: 0.01 * size };
    };

    const singleSize = getSlotTamilReferenceSize(box, "க", fakeMeasure);
    const mediumSize = getSlotTamilReferenceSize(box, "கி", fakeMeasure);
    const wideSize = getSlotTamilReferenceSize(box, "மொ", fakeMeasure);

    expect(singleSize).toBeCloseTo(box * 0.72, 2);
    expect(mediumSize).toBeCloseTo(box * 0.62, 2);
    expect(wideSize).toBeLessThan(singleSize);
    expect(wideSize * 2.5).toBeLessThanOrEqual(box * 0.88 + 0.01);
  });
});

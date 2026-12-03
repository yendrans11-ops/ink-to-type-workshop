import { describe, expect, it } from "vitest";
import { commonTamilReferenceSize, BOX_GUIDES } from "../template";

describe("Tamil reference sizing", () => {
  const ink = [
    { width: 0.83, ascent: 0.57, descent: 0.01 }, // க
    { width: 1.1, ascent: 0.57, descent: 0.32 }, // கு
    { width: 2.5, ascent: 0.86, descent: 0.01 }, // கௌ
  ];
  it("keeps one scale for consonants and wide/tall syllables while fitting the grid", () => {
    const size = commonTamilReferenceSize(150, ink);
    expect(size).toBeCloseTo(52.8);
    for (const m of ink) {
      expect(m.width * size).toBeLessThanOrEqual(150 * 0.88);
      expect(150 * BOX_GUIDES.baseline - m.ascent * size).toBeGreaterThanOrEqual(150 * 0.06);
      expect(150 * BOX_GUIDES.baseline + m.descent * size).toBeLessThanOrEqual(150 * 0.94);
    }
  });
  it("uses identical relative sizes on paper and iPad", () => {
    expect(commonTamilReferenceSize(150, ink) / 150).toBeCloseTo(commonTamilReferenceSize(250, ink) / 250);
  });
});
import { describe, expect, it } from "vitest";
import { MIN_DRAW_ZOOM, MAX_DRAW_ZOOM } from "../DrawPad";

describe("whole drawing area zoom", () => {
  it("allows shrinking below full size and caps enlargement at 100%", () => {
    expect(MIN_DRAW_ZOOM).toBe(0.25);
    expect(MAX_DRAW_ZOOM).toBe(1);
  });
});
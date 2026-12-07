import { describe, expect, it, vi } from "vitest";
import type { Contour } from "../contours";
import { strokesToTile, type Stroke } from "../drawing";
import { emptyProject, newGlyphRecord, useProject } from "../store";
import { buildTemplateLayout } from "../template";
import { fromCloudData, toCloudData } from "../cloudData";
import { toCanvasGlyph } from "../useInstantFont";

vi.mock("../trace", () => ({
  TILE: 240, TILE_ASCENDER: 800, UNITS_PER_EM: 1000,
  traceTile: vi.fn(async () => ({ contours: [{ start: [600, 600], segs: [{ t: "L", p: [650, 600] }, { t: "L", p: [650, 650] }, { t: "L", p: [600, 600] }] }], empty: false })),
}));
import { retraceGlyph } from "../tracer";

const base: Contour[] = [{ start: [100, 0], segs: [{ t: "L", p: [200, 700] }, { t: "L", p: [300, 0] }, { t: "L", p: [100, 0] }] }];
const stroke: Stroke = { size: 30, smooth: 0.35, pts: [0.6, 0.2, 0.5, 0.65, 0.2, 0.5] };
const slot = buildTemplateLayout(["latin-upper"], "").slots[0]!;
function setup() {
  useProject.getState().loadProject({ ...emptyProject(), order: [slot.id], glyphs: { [slot.id]: { ...newGlyphRecord(slot, new Uint8Array(240 * 240).fill(255)), traced: structuredClone(base), empty: false } } });
}

describe("uploaded glyph touch-ups", () => {
  it("keeps the exact scanned outline and adds traced touch-up ink, also in instant preview", async () => {
    setup();
    useProject.getState().drawGlyph(slot, strokesToTile([stroke]), [stroke]);
    await retraceGlyph(slot.id);
    const g = useProject.getState().glyphs[slot.id]!;
    expect(g.scanOutline).toEqual(base);
    expect(g.traced?.slice(0, 1)).toEqual(base);
    expect(g.traced).toHaveLength(2);
    expect(toCanvasGlyph(g)?.contours).toHaveLength(2);
    expect(toCanvasGlyph(g)?.polygons).toBeUndefined();
  });
  it("undoing all touch-ups restores only the scan, without duplication on redraw", async () => {
    setup();
    useProject.getState().drawGlyph(slot, strokesToTile([stroke]), [stroke]);
    await retraceGlyph(slot.id);
    useProject.getState().drawGlyph(slot, strokesToTile([]), []);
    await retraceGlyph(slot.id);
    expect(useProject.getState().glyphs[slot.id]?.traced).toEqual(base);
    useProject.getState().drawGlyph(slot, strokesToTile([stroke]), [stroke]);
    await retraceGlyph(slot.id);
    expect(useProject.getState().glyphs[slot.id]?.traced).toHaveLength(2);
  });
  it("account save/reopen preserves the base and allows retracing without losing it", async () => {
    setup();
    useProject.getState().drawGlyph(slot, strokesToTile([stroke]), [stroke]);
    await retraceGlyph(slot.id);
    const restored = fromCloudData(JSON.parse(JSON.stringify(toCloudData(useProject.getState()))));
    useProject.getState().loadProject(restored);
    await retraceGlyph(slot.id);
    expect(useProject.getState().glyphs[slot.id]?.scanOutline).toEqual(base);
    expect(useProject.getState().glyphs[slot.id]?.traced).toHaveLength(2);
  });
  it("uploading a replacement scan discards the old base and touch-ups", () => {
    setup();
    useProject.getState().drawGlyph(slot, strokesToTile([stroke]), [stroke]);
    useProject.getState().ingestTiles([{ slot, source: new Uint8Array(240 * 240).fill(255) }]);
    expect(useProject.getState().glyphs[slot.id]?.scanOutline).toBeUndefined();
    expect(useProject.getState().glyphs[slot.id]?.strokes).toBeUndefined();
  });
});

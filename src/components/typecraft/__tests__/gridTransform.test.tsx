import { createElement } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GridGlyphTransform } from "../GridGlyphTransform";
import { glyphThumbPath } from "../GlyphTile";
import { DEFAULT_METRICS, newGlyphRecord, useProject, emptyProject } from "@/lib/typecraft/store";
import { buildTemplateLayout } from "@/lib/typecraft/template";
import { layoutGridGlyph, layoutGlyph } from "@/lib/typecraft/layout";
import { toCanvasGlyph } from "@/lib/typecraft/useInstantFont";
import { layoutCanvasGlyph } from "@/lib/typecraft/fontCompiler";
import { bboxOf, parseSvgPath, type Contour } from "@/lib/typecraft/contours";

const slot = buildTemplateLayout(["latin-upper"], "").slots[0]!;
const scan: Contour = { start: [100, 0], segs: [{ t: "L", p: [200, 700] }, { t: "L", p: [300, 0] }, { t: "L", p: [100, 0] }] };
const touchUp: Contour = { start: [320, 0], segs: [{ t: "L", p: [350, 50] }, { t: "L", p: [380, 0] }, { t: "L", p: [320, 0] }] };
const glyph = { ...newGlyphRecord(slot, new Uint8Array()), traced: [scan, touchUp], scanOutline: [scan], strokes: [{ size: 30, smooth: 0.35, pts: [0.32, 0.8, 0.5, 0.38, 0.8, 0.5] }] };
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Grid whole-letter adjustments", () => {
  it("moves an uploaded letter and its touch-ups together without rewriting editable originals", () => {
    useProject.getState().loadProject({ ...emptyProject(), glyphs: { [slot.id]: structuredClone(glyph) }, order: [slot.id] });
    useProject.getState().updateParams([slot.id], { offsetX: 80, offsetY: 40, scale: 1.5 });
    const edited = useProject.getState().glyphs[slot.id]!;
    expect(edited.strokes).toEqual(glyph.strokes);
    expect(edited.scanOutline).toEqual(glyph.scanOutline);
    expect(edited.traced).toEqual(glyph.traced);
    const original = layoutGlyph(glyph.traced, glyph.params, false);
    const transformed = layoutGlyph(edited.traced!, edited.params, false);
    expect(transformed.contours).toHaveLength(2);
    expect(transformed.bbox!.xMin - original.bbox!.xMin).toBe(80);
    expect(transformed.bbox!.yMin).toBe(40);
    expect(transformed.bbox!.yMax).toBe(1090);
  });
  it("updates thumbnail and live preview to match export layout", () => {
    const edited = { ...glyph, params: { ...glyph.params, scale: 1.5, offsetX: 80, offsetY: 40, rotation: 20 } };
    expect(glyphThumbPath(edited)).not.toBe(glyphThumbPath(glyph));
    const canvas = toCanvasGlyph(edited)!;
    const preview = layoutCanvasGlyph(canvas);
    const exported = layoutGlyph(edited.traced, edited.params, false);
    expect(preview.bbox!.xMin).toBeCloseTo(exported.bbox!.xMin);
    expect(preview.bbox!.yMin).toBeCloseTo(exported.bbox!.yMin);
    expect(preview.bbox!.yMax).toBeCloseTo(exported.bbox!.yMax);
    expect(preview.advanceWidth).toBe(exported.advance);
  });
  it("saves movement, undoes and redoes one adjustment, and reopens saved params", () => {
    const save = vi.fn();
    const props = { glyph, label: slot.label, metrics: DEFAULT_METRICS, onSave: save, onPrev: vi.fn(), onNext: vi.fn() };
    const ui = render(createElement(GridGlyphTransform, props));
    fireEvent.keyDown(ui.getByRole("img", { name: "Move and resize letter" }), { key: "ArrowRight", shiftKey: true });
    fireEvent.click(ui.getByRole("button", { name: "Undo transform" }));
    expect(ui.getByRole("button", { name: "Save adjustments" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(ui.getByRole("button", { name: "Redo transform" }));
    fireEvent.click(ui.getByRole("button", { name: "Save adjustments" }));
    expect(save).toHaveBeenCalledWith({ ...glyph.params, gridOffsetX: 10 });
    ui.unmount();
    const reopened = render(createElement(GridGlyphTransform, { ...props, glyph: { ...glyph, params: save.mock.calls[0]![0] } }));
    expect(reopened.getByText("10 u")).toBeTruthy();
  });
  it("keeps Studio bearings and preview/export unchanged when Grid moves horizontally", () => {
    const original = { ...glyph, params: { ...glyph.params, lsb: 65, rsb: 90, offsetX: 12 } };
    const edited = { ...original, params: { ...original.params, gridOffsetX: 140 } };
    const before = layoutGlyph(original.traced, original.params, false);
    const after = layoutGlyph(edited.traced, edited.params, false);
    expect(after).toEqual(before);
    expect(after.bbox!.xMin).toBe(77);
    expect(after.advance - after.bbox!.xMax).toBe(78);
    expect(toCanvasGlyph(edited)).toEqual(toCanvasGlyph(original));
    expect(edited.params.lsb).toBe(65);
    expect(edited.params.rsb).toBe(90);
    const grid = layoutGridGlyph(edited.traced, edited.params, false);
    expect((grid.bbox!.xMin + grid.bbox!.xMax) / 2).toBe(640);
  });
  it("centers scanned and drawn tiles while retaining their baseline height", () => {
    const { scanOutline: _scan, ...drawn } = glyph;
    for (const g of [glyph, { ...drawn, traced: null }]) {
      const bb = bboxOf(parseSvgPath(glyphThumbPath(g)))!;
      expect((bb.xMin + bb.xMax) / 2).toBe(500);
    }
    const laid = layoutGridGlyph(glyph.traced, glyph.params, false);
    expect(laid.bbox!.yMin).toBe(0);
    expect(laid.bbox!.yMax).toBe(700);
  });
  it("centers and resets without overwriting a pre-existing Studio shift or bearings", () => {
    const original = { ...glyph, params: { ...glyph.params, offsetX: 33, lsb: 60, rsb: 70, gridOffsetX: 100 } };
    const save = vi.fn();
    const ui = render(createElement(GridGlyphTransform, { glyph: original, label: slot.label, metrics: DEFAULT_METRICS, onSave: save, onPrev: vi.fn(), onNext: vi.fn() }));
    fireEvent.click(ui.getByRole("button", { name: "Center horizontally" }));
    fireEvent.click(ui.getByRole("button", { name: "Save adjustments" }));
    expect(save).toHaveBeenLastCalledWith({ ...original.params, gridOffsetX: 0 });
    fireEvent.keyDown(ui.getByRole("img", { name: "Move and resize letter" }), { key: "ArrowRight" });
    fireEvent.click(ui.getByRole("button", { name: "Reset transform" }));
    fireEvent.click(ui.getByRole("button", { name: "Save adjustments" }));
    expect(save).toHaveBeenLastCalledWith({ ...original.params, gridOffsetX: 0 });
  });
  it("resizes and rotates the whole letter using saved parameters, leaving its contours intact", () => {
    const save = vi.fn();
    const original = JSON.stringify(glyph);
    const ui = render(createElement(GridGlyphTransform, { glyph, label: slot.label, metrics: DEFAULT_METRICS, onSave: save, onPrev: vi.fn(), onNext: vi.fn() }));
    fireEvent.keyDown(ui.getByRole("slider", { name: "Size" }), { key: "ArrowRight" });
    fireEvent.keyDown(ui.getByRole("slider", { name: "Rotation" }), { key: "ArrowRight" });
    fireEvent.click(ui.getByRole("button", { name: "Save adjustments" }));
    expect(save).toHaveBeenCalledWith({ ...glyph.params, scale: 1.01, rotation: 1 });
    expect(JSON.stringify(glyph)).toBe(original);
  });
});

import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DrawPad } from "@/components/typecraft/DrawPad";
import { BRUSH_MAX, BRUSH_MIN, strokeOutline, strokesToTile, type Stroke } from "../drawing";
import { compileCanvasFont } from "../fontCompiler";
import { DEFAULT_PARAMS } from "../layout";
import { CALIPER_PRESETS, normalizePenSettings, normalizeToolSettings } from "../penSettings";
import {
  analyzeStrokeForSnap,
  fitEllipse,
  fitStraightLine,
  generateCaliperStroke,
  generateStyledQuickShapeStroke,
  HOLD_DELAY_MS,
  isHoldGesture,
  joinLineToStrokes,
  recognizeQuickShape,
  shapeToStrokePoints,
  updatePolylineCornerStyle,
  type StrokePoint,
} from "../quickShape";
import { toCanvasGlyph } from "../useInstantFont";

function makeLinePoints(x1: number, y1: number, x2: number, y2: number, wobble = 0, n = 20): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const wave = Math.sin(t * Math.PI * 3) * wobble;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    out.push({
      x: x1 + dx * t + nx * wave,
      y: y1 + dy * t + ny * wave,
      pressure: 0.5,
      time: i * 15,
    });
  }
  return out;
}

function makeEllipsePoints(cx: number, cy: number, rx: number, ry: number, endAngle = Math.PI * 2, jitter = 0, n = 40): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * endAngle;
    const rMod = 1 + Math.sin(t * 5) * jitter;
    out.push({
      x: cx + Math.cos(t) * rx * rMod,
      y: cy + Math.sin(t) * ry * rMod,
      pressure: 0.5,
      time: i * 15,
    });
  }
  return out;
}

describe("QuickShape geometry & Caliper Lock", () => {
  it("detects hold gestures only when stylus stays within 16px for >= 2000ms", () => {
    const stationary: StrokePoint[] = [
      { x: 10, y: 10, pressure: 0.5, time: 0 },
      { x: 100, y: 12, pressure: 0.5, time: 200 },
      { x: 103, y: 14, pressure: 0.5, time: 1200 },
      { x: 105, y: 11, pressure: 0.5, time: 2250 },
    ];
    expect(isHoldGesture(stationary, HOLD_DELAY_MS, 16)).toBe(true);

    const moving: StrokePoint[] = [
      { x: 0, y: 0, pressure: 0.5, time: 0 },
      { x: 50, y: 0, pressure: 0.5, time: 1000 },
      { x: 110, y: 0, pressure: 0.5, time: 2200 },
    ];
    expect(isHoldGesture(moving, HOLD_DELAY_MS, 16)).toBe(false);
  });

  it("analyzes lines, circles, ellipses and ignores open curves like C and M", () => {
    // Near-90 vertical line within ±8 deg -> orthogonal line
    const nearVertical = makeLinePoints(200, 100, 212, 400, 3);
    const vSnap = analyzeStrokeForSnap(nearVertical);
    expect(vSnap?.type).toBe("line");
    if (vSnap?.type === "line") {
      expect(vSnap.isOrthogonal).toBe(true);
      expect(vSnap.start.x).toBeCloseTo(vSnap.end.x, 5);
    }

    // Closed loop -> perfect circle -> converts back to StrokePoint[]
    const circle = makeEllipsePoints(250, 250, 90, 86, Math.PI * 1.96, 0.02);
    const cSnap = analyzeStrokeForSnap(circle);
    expect(cSnap?.type).toBe("circle");
    if (cSnap?.type === "circle") {
      expect(cSnap.radius).toBeGreaterThan(80);
      const converted = shapeToStrokePoints(cSnap, 32, 0.5);
      expect(converted).toHaveLength(33);
    }

    // Open 'C' arc should NOT snap to circle or line
    const cArc = makeEllipsePoints(250, 250, 90, 90, Math.PI * 1.25, 0, 24);
    expect(analyzeStrokeForSnap(cArc)).toBeNull();

    // Jagged 'M' stroke should NOT snap to line or circle
    const mLetter: StrokePoint[] = [
      { x: 100, y: 400, pressure: 0.5 },
      { x: 100, y: 250, pressure: 0.5 },
      { x: 100, y: 100, pressure: 0.5 },
      { x: 200, y: 260, pressure: 0.5 },
      { x: 300, y: 100, pressure: 0.5 },
      { x: 300, y: 250, pressure: 0.5 },
      { x: 300, y: 400, pressure: 0.5 },
    ];
    expect(analyzeStrokeForSnap(mLetter)).toBeNull();
  });

  it("fits rough horizontal, vertical, and 45° diagonal lines and snaps near-orthogonal strokes", () => {
    // Slightly tilted vertical stroke (~4 degrees off vertical, gentle wobble)
    const vertical = makeLinePoints(0.3, 0.2, 0.315, 0.78, 0.01);
    const vFit = fitStraightLine(vertical, { axisSnapDeg: 15 });
    expect(vFit).not.toBeNull();
    expect(vFit!.snappedAxis).toBe("vertical");
    expect(vFit!.p1.x).toBeCloseTo(vFit!.p2.x, 5);

    // Slightly tilted horizontal stroke (~5 degrees off horizontal)
    const horizontal = makeLinePoints(0.25, 0.45, 0.75, 0.49, 0.008);
    const hFit = fitStraightLine(horizontal, { axisSnapDeg: 15 });
    expect(hFit).not.toBeNull();
    expect(hFit!.snappedAxis).toBe("horizontal");
    expect(hFit!.p1.y).toBeCloseTo(hFit!.p2.y, 5);

    // 45° diagonal remains un-snapped angle
    const diag = makeLinePoints(0.2, 0.2, 0.7, 0.7, 0.01);
    const dFit = fitStraightLine(diag, { axisSnapDeg: 15 });
    expect(dFit).not.toBeNull();
    expect(dFit!.snappedAxis).toBeNull();
    expect((dFit!.angleRad * 180) / Math.PI).toBeCloseTo(45, 0);
  });

  it("rejects wavy irregular strokes like an 'S' or tailed 'g'", () => {
    const sCurve: StrokePoint[] = [];
    for (let i = 0; i < 36; i++) {
      const t = i / 35;
      // Classic S-bend passing through center (0.5, 0.5)
      sCurve.push({
        x: 0.5 + Math.sin(t * Math.PI * 2) * 0.16,
        y: 0.2 + t * 0.6,
        pressure: 0.5,
      });
    }
    expect(fitStraightLine(sCurve)).toBeNull();
    expect(fitEllipse(sCurve)).toBeNull();
    expect(recognizeQuickShape(sCurve)).toBeNull();

    // Tailed 'g': oval bowl plus descending hook tail
    const gStroke: StrokePoint[] = [
      ...makeEllipsePoints(0.5, 0.45, 0.16, 0.15, Math.PI * 1.95, 0.02, 28),
      { x: 0.66, y: 0.62, pressure: 0.5 },
      { x: 0.66, y: 0.86, pressure: 0.5 },
      { x: 0.52, y: 0.94, pressure: 0.5 },
      { x: 0.38, y: 0.88, pressure: 0.5 },
    ];
    expect(fitStraightLine(gStroke)).toBeNull();
    expect(fitEllipse(gStroke)).toBeNull();
  });

  it("accurately identifies circles ('O') and tall ovals ('0')", () => {
    const circle = makeEllipsePoints(0.5, 0.5, 0.22, 0.205, Math.PI * 1.96, 0.02);
    const cFit = fitEllipse(circle);
    expect(cFit).not.toBeNull();
    expect(cFit!.isCircle).toBe(true);
    expect(cFit!.rx).toBeCloseTo(cFit!.ry, 5);

    const oval = makeEllipsePoints(0.5, 0.5, 0.14, 0.28, Math.PI * 1.97, 0.015);
    const oFit = fitEllipse(oval);
    expect(oFit).not.toBeNull();
    expect(oFit!.isCircle).toBe(false);
    expect(oFit!.rotation).toBe(0);
    expect(oFit!.ry).toBeGreaterThan(oFit!.rx * 1.6);
  });

  it("generates crisp caliper strokes with flat/slab terminals and compiles hollow O contours", () => {
    const stem = generateCaliperStroke(
      "line",
      { p1: { x: 0.3, y: 0.2, pressure: 0.5 }, p2: { x: 0.3, y: 0.8, pressure: 0.5 } },
      60,
      "flat",
    );
    const bar = generateCaliperStroke(
      "line",
      { p1: { x: 0.3, y: 0.5, pressure: 0.5 }, p2: { x: 0.7, y: 0.5, pressure: 0.5 } },
      20,
      "flat",
    );
    const slab = generateCaliperStroke(
      "line",
      { p1: { x: 0.7, y: 0.2, pressure: 0.5 }, p2: { x: 0.7, y: 0.8, pressure: 0.5 } },
      60,
      "slab",
    );

    const stemPoly = strokeOutline(stem);
    const barPoly = strokeOutline(bar);
    const slabPoly = strokeOutline(slab);
    expect(stemPoly).toHaveLength(4);
    expect(slabPoly).toHaveLength(12);

    const stemXs = stemPoly.map(([x]) => x);
    const barYs = barPoly.map(([, y]) => y);
    expect(Math.max(...stemXs) - Math.min(...stemXs)).toBeCloseTo(0.06, 4);
    expect(Math.max(...barYs) - Math.min(...barYs)).toBeCloseTo(0.02, 4);

    // Ellipse ring leaves white paper inside hole when rasterized and compiles cleanly to OTF
    const ring = generateCaliperStroke("ellipse", { cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.25, rotation: 0 }, 80, "flat", 18);
    const tile = strokesToTile([ring], 120);
    expect(tile[60 * 120 + 60]).toBe(255); // Center hole stays un-inked
    expect(tile[60 * 120 + 36]).toBeLessThan(30); // Left vertical wall inked

    const canvasGlyph = toCanvasGlyph({
      id: "H",
      unicode: 72,
      templateCp: 72,
      isMark: false,
      name: "H",
      traced: null,
      source: null,
      empty: false,
      strokes: [stem, bar, slab],
      params: { ...DEFAULT_PARAMS, lsb: 40, rsb: 40 },
    });
    expect(canvasGlyph?.polygons).toHaveLength(3);
    const otf = compileCanvasFont(canvasGlyph ? [canvasGlyph] : []);
    expect(otf.byteLength).toBeGreaterThan(200);
  });

  it("normalizes QuickShape and Caliper settings safely", () => {
    expect(normalizeToolSettings({})).toMatchObject({
      quickShapeEnabled: true,
      quickShapeHoldMs: 2000,
      caliperMode: "off",
      caliperStemWidth: 60,
      caliperBarWidth: 20,
      capStyle: "flat",
    });
    expect(
      normalizeToolSettings({
        quickShapeEnabled: false,
        quickShapeHoldMs: 100,
        caliperMode: "locked",
        caliperStemWidth: 999,
        caliperBarWidth: 1,
        capStyle: "slab",
      }),
    ).toMatchObject({
      quickShapeEnabled: false,
      quickShapeHoldMs: 500,
      caliperMode: "locked",
      caliperStemWidth: 150,
      caliperBarWidth: 5,
      capStyle: "slab",
    });
  });

  it("DrawPad snaps held line strokes using Caliper Lock width and commits on pointerup", () => {
    vi.useFakeTimers();
    const prevRO = globalThis.ResizeObserver;
    const prevGetCtx = HTMLCanvasElement.prototype.getContext;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        setTransform() {},
        clearRect() {},
        drawImage() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        arc() {},
        ellipse() {},
        setLineDash() {},
        stroke() {},
        fill() {},
      } as unknown as RenderingContext;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const onStroke = vi.fn();
    try {
      const { getByLabelText } = render(
        createElement(DrawPad, {
          strokes: [],
          onStroke,
          tool: "pen",
          brush: 70,
          smooth: 0.35,
          quickShapeEnabled: true,
          quickShapeHoldMs: 2000,
          caliperMode: "locked",
          caliperStemWidth: 74,
          caliperBarWidth: 18,
          capStyle: "flat",
          pencilOnly: false,
          onPencil: () => {},
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          ghost: null,
        }),
      );
      const canvas = getByLabelText("Drawing pad") as HTMLCanvasElement;
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0, toJSON: () => ({}) });
      canvas.setPointerCapture = () => {};
      canvas.releasePointerCapture = () => {};

      const ptr = (type: string, x: number, y: number) => {
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
        Object.defineProperty(ev, "pointerId", { value: 1 });
        Object.defineProperty(ev, "pointerType", { value: "mouse" });
        Object.defineProperty(ev, "pressure", { value: 0.5 });
        return ev;
      };

      canvas.dispatchEvent(ptr("pointerdown", 100, 220));
      canvas.dispatchEvent(ptr("pointermove", 220, 224));
      canvas.dispatchEvent(ptr("pointermove", 360, 226));

      // Must NOT snap before 2000ms
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      act(() => {
        vi.advanceTimersByTime(1050);
      });

      canvas.dispatchEvent(ptr("pointerup", 360, 226));

      expect(onStroke).toHaveBeenCalledTimes(1);
      const committed = onStroke.mock.calls[0]![0] as Stroke;
      expect(committed.quickShape?.type).toBe("line");
      expect(committed.size).toBe(18); // Horizontal line locked to caliperBarWidth (18u)
      expect(committed.capStyle).toBe("flat");
      if (committed.quickShape?.type === "line") {
        expect(committed.quickShape.y1).toBeCloseTo(committed.quickShape.y2, 4);
      }

      // Draw a near-circular loop, hold to snap, drag to resize, then lift
      for (let i = 0; i < 24; i++) {
        const theta = (i / 23) * Math.PI * 1.95;
        const x = 250 + Math.cos(theta) * 90;
        const y = 250 + Math.sin(theta) * 86;
        canvas.dispatchEvent(ptr(i === 0 ? "pointerdown" : "pointermove", x, y));
      }
      act(() => {
        vi.advanceTimersByTime(2050);
      });
      // Drag outward after ellipse snap before lifting
      canvas.dispatchEvent(ptr("pointermove", 380, 250));
      canvas.dispatchEvent(ptr("pointerup", 380, 250));

      expect(onStroke).toHaveBeenCalledTimes(2);
      const circleStroke = onStroke.mock.calls[1]![0] as Stroke;
      expect(circleStroke.quickShape?.type).toBe("ellipse");
      expect(circleStroke.size).toBe(74); // Caliper stem width (74u)
    } finally {
      vi.useRealTimers();
      globalThis.ResizeObserver = prevRO;
      HTMLCanvasElement.prototype.getContext = prevGetCtx;
    }
  });

  it("joins touching lines into a corner polyline editable as edged, rounded, or slab", () => {
    const leg1 = generateCaliperStroke(
      "line",
      { p1: { x: 0.35, y: 0.8, pressure: 0.5 }, p2: { x: 0.5, y: 0.25, pressure: 0.5 } },
      70,
      "flat",
    );
    const leg2 = generateCaliperStroke(
      "line",
      { p1: { x: 0.51, y: 0.255, pressure: 0.5 }, p2: { x: 0.65, y: 0.8, pressure: 0.5 } },
      70,
      "flat",
    );

    const joined = joinLineToStrokes([leg1], leg2, 0.05, "edged");
    expect(joined).not.toBeNull();
    expect(joined!.strokes).toHaveLength(1);
    const polyStroke = joined!.strokes[0]!;
    expect(polyStroke.quickShape?.type).toBe("polyline");

    const edgedOutline = strokeOutline(polyStroke);
    const roundedStrokes = updatePolylineCornerStyle(joined!.strokes, 0, "rounded");
    const roundedOutline = strokeOutline(roundedStrokes[0]!);
    const slabStrokes = updatePolylineCornerStyle(joined!.strokes, 0, "slab");
    const slabOutline = strokeOutline(slabStrokes[0]!);

    // Distinct corner geometries: edged has sharp miter vertices, rounded sweeps an arc, slab adds block corners.
    expect(edgedOutline.length).toBeLessThan(roundedOutline.length);
    expect(slabOutline.length).toBeGreaterThan(edgedOutline.length);
    expect(strokesToTile([roundedStrokes[0]!], 100).some((v) => v < 128)).toBe(true);
    expect(strokesToTile([slabStrokes[0]!], 100).some((v) => v < 128)).toBe(true);
  });

  it("exposes Old-style, Transitional, Modern (Didone), and Slab serif typographic caliper presets", () => {
    expect(Object.keys(CALIPER_PRESETS)).toEqual(["old-style", "transitional", "modern-didone", "slab-serif"]);
    expect(CALIPER_PRESETS["old-style"].stressAngleDeg).not.toBe(0);
    expect(CALIPER_PRESETS["transitional"].barWidth).toBeLessThan(CALIPER_PRESETS["old-style"].barWidth);
    expect(CALIPER_PRESETS["modern-didone"].barWidth).toBeLessThan(CALIPER_PRESETS["transitional"].barWidth);
    expect(CALIPER_PRESETS["slab-serif"].cornerStyle).toBe("slab");
  });

  it("supports 0 to 160u brush sizes and adjustable-angle Flat Tip pen", () => {
    expect(BRUSH_MIN).toBe(0);
    expect(BRUSH_MAX).toBe(160);
    expect(normalizePenSettings({ brush: 0, penStyle: "flat" })).toMatchObject({ brush: 0, penStyle: "flat" });
    expect(normalizeToolSettings({ nibAngle: 75 }).nibAngle).toBe(75);
    expect(strokeOutline({ size: 0, smooth: 0.35, penStyle: "brush", pts: [0.2, 0.5, 0.5, 0.8, 0.5, 0.5] }).length).toBeGreaterThan(2);

    const flat0 = strokeOutline({ size: 90, smooth: 0.35, penStyle: "flat", nibAngle: 0, pts: [0.5, 0.5, 0.5] });
    const flat90 = strokeOutline({ size: 90, smooth: 0.35, penStyle: "flat", nibAngle: 90, pts: [0.5, 0.5, 0.5] });
    const spanX0 = Math.max(...flat0.map(([x]) => x)) - Math.min(...flat0.map(([x]) => x));
    const spanY0 = Math.max(...flat0.map(([, y]) => y)) - Math.min(...flat0.map(([, y]) => y));
    const spanX90 = Math.max(...flat90.map(([x]) => x)) - Math.min(...flat90.map(([x]) => x));
    const spanY90 = Math.max(...flat90.map(([, y]) => y)) - Math.min(...flat90.map(([, y]) => y));
    expect(spanX0).toBeGreaterThan(spanY0 * 3);
    expect(spanY90).toBeGreaterThan(spanX90 * 3);
  });

  it("preserves brush, calligraphy, and flat tip pen styles on 2-second QuickShape snaps", () => {
    const srcPts: StrokePoint[] = [
      { x: 0.2, y: 0.5, pressure: 0.2 },
      { x: 0.5, y: 0.5, pressure: 0.85 },
      { x: 0.8, y: 0.5, pressure: 0.3 },
    ];
    const lineGeom = { p1: srcPts[0]!, p2: srcPts[2]! };
    const brushSnap = generateStyledQuickShapeStroke("line", lineGeom, 60, srcPts, { penStyle: "brush", smooth: 0.4 });
    const calligSnap = generateStyledQuickShapeStroke("line", lineGeom, 60, srcPts, { penStyle: "calligraphy", smooth: 0.4 });
    const flatSnap = generateStyledQuickShapeStroke("line", lineGeom, 60, srcPts, { penStyle: "flat", nibAngle: 45, smooth: 0.4 });

    expect(brushSnap.penStyle).toBe("brush");
    expect(brushSnap.quickShape).toBeUndefined();
    expect(calligSnap.penStyle).toBe("calligraphy");
    expect(calligSnap.quickShape).toBeUndefined();
    expect(flatSnap.penStyle).toBe("flat");
    expect(flatSnap.nibAngle).toBe(45);
    expect(strokeOutline(brushSnap)).not.toEqual(strokeOutline(calligSnap));
    expect(strokeOutline(flatSnap)).not.toEqual(strokeOutline(brushSnap));

    // Integration: DrawPad with calligraphy pen holds 2s -> snaps line while keeping penStyle="calligraphy"
    vi.useFakeTimers();
    const prevRO = globalThis.ResizeObserver;
    const prevGetCtx = HTMLCanvasElement.prototype.getContext;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        setTransform() {},
        clearRect() {},
        drawImage() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        arc() {},
        ellipse() {},
        setLineDash() {},
        stroke() {},
        fill() {},
      } as unknown as RenderingContext;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const onStroke = vi.fn();
    try {
      const { getByLabelText } = render(
        createElement(DrawPad, {
          strokes: [],
          onStroke,
          tool: "pen",
          brush: 65,
          smooth: 0.35,
          penStyle: "calligraphy",
          quickShapeEnabled: true,
          quickShapeHoldMs: 2000,
          pencilOnly: false,
          onPencil: () => {},
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          ghost: null,
        }),
      );
      const canvas = getByLabelText("Drawing pad") as HTMLCanvasElement;
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0, toJSON: () => ({}) });
      canvas.setPointerCapture = () => {};
      canvas.releasePointerCapture = () => {};

      const ptr = (type: string, x: number, y: number) => {
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
        Object.defineProperty(ev, "pointerId", { value: 1 });
        Object.defineProperty(ev, "pointerType", { value: "mouse" });
        Object.defineProperty(ev, "pressure", { value: 0.5 });
        return ev;
      };

      canvas.dispatchEvent(ptr("pointerdown", 120, 380));
      canvas.dispatchEvent(ptr("pointermove", 240, 250));
      canvas.dispatchEvent(ptr("pointermove", 360, 120));
      act(() => {
        vi.advanceTimersByTime(2050);
      });
      canvas.dispatchEvent(ptr("pointerup", 360, 120));

      expect(onStroke).toHaveBeenCalledTimes(1);
      const committed = onStroke.mock.calls[0]![0] as Stroke;
      expect(committed.penStyle).toBe("calligraphy");
      expect(committed.quickShape).toBeUndefined();
      // Points lie on the snapped straight line
      expect(committed.pts.length).toBeGreaterThanOrEqual(24 * 3);
    } finally {
      vi.useRealTimers();
      globalThis.ResizeObserver = prevRO;
      HTMLCanvasElement.prototype.getContext = prevGetCtx;
    }
  });

  it("fills completed Pen shapes (closed joined polyline & closed freehand loop) and triggers Undo on 1-finger double-tap", () => {
    const prevRO = globalThis.ResizeObserver;
    const prevGetCtx = HTMLCanvasElement.prototype.getContext;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        setTransform() {},
        clearRect() {},
        drawImage() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        arc() {},
        ellipse() {},
        setLineDash() {},
        stroke() {},
        fill() {},
      } as unknown as RenderingContext;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;

    try {
      // 1. Closing a multi-line polygon with joinLineToStrokes sets filled = true and fills interior pixels!
      const s1 = generateCaliperStroke("line", { p1: { x: 0.3, y: 0.3, pressure: 0.5 }, p2: { x: 0.7, y: 0.3, pressure: 0.5 } }, 20);
      const s2 = generateCaliperStroke("line", { p1: { x: 0.7, y: 0.3, pressure: 0.5 }, p2: { x: 0.5, y: 0.7, pressure: 0.5 } }, 20);
      const s3 = generateCaliperStroke("line", { p1: { x: 0.5, y: 0.7, pressure: 0.5 }, p2: { x: 0.3, y: 0.3, pressure: 0.5 } }, 20);

      const step2 = joinLineToStrokes([s1], s2, 0.05, "edged");
      expect(step2).not.toBeNull();
      const step3 = joinLineToStrokes(step2!.strokes, s3, 0.05, "edged");
      expect(step3).not.toBeNull();
      const closedPoly = step3!.strokes[0]!;
      expect(closedPoly.quickShape?.type === "polyline" && closedPoly.quickShape.filled).toBe(true);
      const tile = strokesToTile([closedPoly], 100);
      expect(tile[45 * 100 + 50]).toBeLessThan(128); // Interior centroid is solidly filled

      // 2. Completing a freehand closed loop with DrawPad Pen tool commits a filled shape,
      //    and 1-finger double-tap calls onUndo!
      const onStroke = vi.fn();
      const onUndo = vi.fn();
      const { container, getByLabelText } = render(
        createElement(DrawPad, {
          strokes: [],
          onStroke,
          onUndo,
          tool: "pen",
          brush: 40,
          smooth: 0.35,
          caliperMode: "off",
          pencilOnly: true,
          onPencil: () => {},
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          ghost: null,
        }),
      );
      const canvas = getByLabelText("Drawing pad") as HTMLCanvasElement;
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0, toJSON: () => ({}) });
      canvas.setPointerCapture = () => {};
      canvas.releasePointerCapture = () => {};

      const ptr = (type: string, x: number, y: number, ts = 0) => {
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
        Object.defineProperty(ev, "pointerId", { value: 1 });
        Object.defineProperty(ev, "pointerType", { value: "pen" });
        Object.defineProperty(ev, "pressure", { value: 0.5 });
        Object.defineProperty(ev, "timeStamp", { value: ts });
        return ev;
      };

      // Draw closed diamond loop with Pen tool returning cleanly to start
      const pts: Array<[number, number]> = [
        [250, 150],
        [300, 200],
        [350, 250],
        [300, 300],
        [250, 350],
        [200, 300],
        [150, 250],
        [200, 200],
        [252, 152],
      ];
      pts.forEach(([x, y], idx) => {
        canvas.dispatchEvent(ptr(idx === 0 ? "pointerdown" : "pointermove", x, y, (idx + 1) * 25));
      });
      canvas.dispatchEvent(ptr("pointerup", 252, 152, (pts.length + 1) * 25));

      expect(onStroke).toHaveBeenCalledTimes(1);
      const loopStroke = onStroke.mock.calls[0]![0] as Stroke;
      expect(loopStroke.kind).toBe("lassoFill");
      expect(loopStroke.closeMode).toBe("always");
      const loopTile = strokesToTile([loopStroke], 100);
      expect(loopTile[45 * 100 + 50]).toBeLessThan(128); // Loop center is filled

      // 3. 1-finger double-tap on DrawPad wrapper triggers onUndo!
      const wrap = container.firstElementChild!;
      const makeTouchEv = (type: string, touches: Array<{ clientX: number; clientY: number }>, ts: number) => {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "touches", { value: touches });
        Object.defineProperty(ev, "timeStamp", { value: ts });
        return ev;
      };
      wrap.dispatchEvent(makeTouchEv("touchstart", [{ clientX: 200, clientY: 200 }], 100));
      wrap.dispatchEvent(makeTouchEv("touchend", [], 140));
      expect(onUndo).not.toHaveBeenCalled();

      wrap.dispatchEvent(makeTouchEv("touchstart", [{ clientX: 204, clientY: 202 }], 260));
      wrap.dispatchEvent(makeTouchEv("touchend", [], 300));
      expect(onUndo).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = prevRO;
      HTMLCanvasElement.prototype.getContext = prevGetCtx;
    }
  });
});

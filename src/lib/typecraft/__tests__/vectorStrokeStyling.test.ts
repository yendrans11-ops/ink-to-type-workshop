// @vitest-environment jsdom
import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { VectorPenPad } from "@/components/typecraft/VectorPenPad";
import { bboxOf, signedArea, type Contour, type P } from "../contours";
import { DEFAULT_METRICS } from "../store";
import {
  createInitialPenState,
  DEFAULT_VECTOR_STYLE,
  expandStrokedPathToContour,
  penSetStyle,
  penSwapFillStroke,
  vectorPenPathsToContours,
  type VectorPath,
} from "../vectorPenEngine";

beforeAll(() => {
  if (typeof globalThis.PointerEvent === "undefined") {
    class MockPointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      width: number;
      height: number;
      pressure: number;
      constructor(type: string, params: PointerEventInit = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 1;
        this.pointerType = params.pointerType ?? "mouse";
        this.width = params.width ?? 1;
        this.height = params.height ?? 1;
        this.pressure = params.pressure ?? 0.5;
      }
    }
    globalThis.PointerEvent = MockPointerEvent as unknown as typeof PointerEvent;
  }
});

function contourPoints(c: Contour): P[] {
  return [c.start, ...c.segs.map((s) => s.p)];
}

function makeHorizontalSegment(style: Partial<VectorPath["style"]>): VectorPath {
  return {
    id: "seg-1",
    closed: false,
    nodes: [
      { id: "n0", point: { x: 100, y: 200 }, type: "corner" },
      { id: "n1", point: { x: 300, y: 200 }, type: "corner" },
    ],
    style: { ...DEFAULT_VECTOR_STYLE, fill: false, stroke: true, ...style },
  };
}

function mockCanvasEnv() {
  const prevRO = globalThis.ResizeObserver;
  const prevGetCtx = HTMLCanvasElement.prototype.getContext;
  globalThis.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [{ target: el, contentRect: { width: 700, height: 700 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return new Proxy(
      { canvas: this, measureText: () => ({ width: 20 }) },
      { get: (target, prop) => (prop in target ? target[prop as keyof typeof target] : () => {}) },
    ) as unknown as RenderingContext;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return () => {
    globalThis.ResizeObserver = prevRO;
    HTMLCanvasElement.prototype.getContext = prevGetCtx;
  };
}

describe("Vector Pen Stroke & Fill Styling", () => {
  it("Sans Cap Geometry: horizontal segment (100,200)->(300,200) at 40u expands to exact rectangle corners", () => {
    const path = makeHorizontalSegment({ strokeWidth: 40, cap: "sans" });
    const contours = expandStrokedPathToContour(path);
    expect(contours).toHaveLength(1);

    const c = contours[0]!;
    const pts = contourPoints(c);
    const bb = bboxOf([c])!;
    expect(bb.xMin).toBeCloseTo(100, 4);
    expect(bb.xMax).toBeCloseTo(300, 4);
    expect(bb.yMin).toBeCloseTo(180, 4);
    expect(bb.yMax).toBeCloseTo(220, 4);
    expect(signedArea(c)).toBeGreaterThan(0);

    for (const corner of [
      [100, 180],
      [300, 180],
      [300, 220],
      [100, 220],
    ] as const) {
      expect(pts.some(([px, py]) => Math.hypot(px - corner[0], py - corner[1]) < 1e-3)).toBe(true);
    }
  });

  it("Round Cap Geometry: endpoints extend smoothly by 20u via cubic Bézier arcs", () => {
    const path = makeHorizontalSegment({ strokeWidth: 40, cap: "round" });
    const contours = expandStrokedPathToContour(path);
    expect(contours).toHaveLength(1);

    const c = contours[0]!;
    const bb = bboxOf([c])!;
    expect(bb.xMin).toBeCloseTo(80, 2);
    expect(bb.xMax).toBeCloseTo(320, 2);
    expect(bb.yMin).toBeCloseTo(180, 2);
    expect(bb.yMax).toBeCloseTo(220, 2);
    expect(c.segs.filter((s) => s.t === "C").length).toBeGreaterThanOrEqual(4);
  });

  it("Join Geometry: miter, bevel, and round joins differ accurately at 90-degree corners", () => {
    const makeCorner = (strokeJoin: "miter" | "round" | "bevel"): VectorPath => ({
      id: "corner",
      closed: false,
      nodes: [
        { id: "n0", point: { x: 100, y: 200 }, type: "corner" },
        { id: "n1", point: { x: 300, y: 200 }, type: "corner" },
        { id: "n2", point: { x: 300, y: 400 }, type: "corner" },
      ],
      style: { ...DEFAULT_VECTOR_STYLE, fill: false, stroke: true, strokeWidth: 40, cap: "sans", strokeJoin },
    });

    const miterPts = contourPoints(expandStrokedPathToContour(makeCorner("miter"))[0]!);
    const bevelPts = contourPoints(expandStrokedPathToContour(makeCorner("bevel"))[0]!);
    const roundPts = contourPoints(expandStrokedPathToContour(makeCorner("round"))[0]!);

    expect(miterPts.some(([x, y]) => Math.hypot(x - 320, y - 180) < 1e-2)).toBe(true);
    expect(bevelPts.some(([x, y]) => Math.hypot(x - 320, y - 180) < 1e-2)).toBe(false);
    expect(bevelPts.some(([x, y]) => Math.hypot(x - 300, y - 180) < 1e-2)).toBe(true);
    expect(bevelPts.some(([x, y]) => Math.hypot(x - 320, y - 200) < 1e-2)).toBe(true);
    expect(roundPts.length).toBeGreaterThan(bevelPts.length);
  });

  it("Fill & Stroke Export: expands open stroked paths, preserves closed fill-only, expands hollow closed stroke, and omits guide paths", () => {
    const openStroked = makeHorizontalSegment({ fill: false, stroke: true, strokeWidth: 40, cap: "round" });
    const openOut = vectorPenPathsToContours([openStroked]);
    expect(openOut).toHaveLength(1);
    expect(Math.abs(signedArea(openOut[0]!))).toBeGreaterThan(5000);

    const circleNodes = Array.from({ length: 16 }, (_, i) => {
      const a = (i / 16) * Math.PI * 2;
      return { id: `c-${i}`, point: { x: 350 + Math.cos(a) * 150, y: 350 + Math.sin(a) * 150 }, type: "smooth" as const };
    });

    const closedFilled: VectorPath = {
      id: "closed-fill",
      closed: true,
      nodes: circleNodes,
      style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: false },
    };
    const filledOut = vectorPenPathsToContours([closedFilled]);
    expect(filledOut).toHaveLength(1);
    expect(filledOut[0]!.segs).toHaveLength(16);

    const closedHollowStroke: VectorPath = {
      id: "closed-hollow",
      closed: true,
      nodes: circleNodes,
      style: { ...DEFAULT_VECTOR_STYLE, fill: false, stroke: true, strokeWidth: 30 },
    };
    const hollowOut = vectorPenPathsToContours([closedHollowStroke]);
    expect(hollowOut).toHaveLength(2);
    expect(signedArea(hollowOut[0]!)).toBeGreaterThan(0);
    expect(signedArea(hollowOut[1]!)).toBeLessThan(0);

    const guideOnly = makeHorizontalSegment({ fill: false, stroke: false });
    expect(vectorPenPathsToContours([guideOnly])).toHaveLength(0);
  });

  it("VectorPenPad renders live expanded typographic strokes and responds to Shift+X, D, and [ / ] shortcuts", () => {
    const restore = mockCanvasEnv();
    const summaries: Array<{ activeStyle: VectorPath["style"]; selectedStyle: VectorPath["style"] | null }> = [];
    const latestContours: { current: Contour[] } = { current: [] };

    try {
      const { container } = render(
        createElement(VectorPenPad, {
          metrics: { ...DEFAULT_METRICS },
          onContoursChange: (c) => {
            latestContours.current = c;
          },
          onStateSummary: (s) => {
            summaries.push({ activeStyle: s.activeStyle, selectedStyle: s.selectedStyle });
          },
        }),
      );

      expect(summaries.at(-1)?.activeStyle).toMatchObject({
        fill: true,
        stroke: true,
        strokeWidth: 48,
        cap: "sans",
        strokeJoin: "miter",
      });

      fireEvent.keyDown(window, { key: "]" });
      expect(summaries.at(-1)?.activeStyle?.strokeWidth).toBe(52);
      fireEvent.keyDown(window, { key: "[" });
      expect(summaries.at(-1)?.activeStyle?.strokeWidth).toBe(48);

      let st = createInitialPenState([
        {
          id: "p1",
          closed: false,
          nodes: [
            { id: "n0", point: { x: 100, y: 200 }, type: "corner" },
            { id: "n1", point: { x: 300, y: 200 }, type: "corner" },
          ],
          style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: false },
        },
      ]);
      st = { ...st, selectedNodeIds: ["n0", "n1"] };
      st = penSwapFillStroke(st);
      expect(st.paths[0]!.style).toMatchObject({ fill: false, stroke: true });
      st = penSetStyle(st, { cap: "slab", strokeJoin: "bevel", strokeWidth: 60 });
      expect(st.paths[0]!.style).toMatchObject({ cap: "slab", strokeJoin: "bevel", strokeWidth: 60 });

      fireEvent.keyDown(window, { key: "X", shiftKey: true });
      fireEvent.keyDown(window, { key: "d" });
      expect(summaries.at(-1)?.activeStyle).toMatchObject({
        fill: true,
        stroke: true,
        strokeWidth: 48,
        cap: "sans",
        strokeJoin: "miter",
      });

      const canvas = container.querySelector("canvas")!;
      canvas.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 700, bottom: 700, width: 700, height: 700, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 250, clientY: 300 });
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: 250, clientY: 300 });
      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 450, clientY: 300 });
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: 450, clientY: 300 });

      const expandedFill = container.querySelector('svg path[data-testid="pen-expanded-strokes"]');
      expect(expandedFill).toBeTruthy();
      expect(expandedFill?.getAttribute("class")).toContain("fill-foreground");
      expect(expandedFill?.getAttribute("class")).not.toContain("fill-foreground/");
      expect(expandedFill?.getAttribute("fill-rule")).toBe("nonzero");
      expect(expandedFill?.getAttribute("opacity")).toBe("1");

      expect(latestContours.current).toHaveLength(1);
      expect(Math.abs(signedArea(latestContours.current[0]!))).toBeGreaterThan(1000);
    } finally {
      restore();
    }
  });
});

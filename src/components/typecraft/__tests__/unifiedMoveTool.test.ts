// @vitest-environment jsdom
import { createElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DrawPad } from "@/components/typecraft/DrawPad";

vi.mock("@/lib/typecraft/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/typecraft/trace")>()),
  traceTile: vi.fn(async () => ({ contours: [], empty: true })),
}));
import type { Contour } from "@/lib/typecraft/contours";
import { computeCombinedBounds, translateUnifiedGeometry, type Stroke } from "@/lib/typecraft/drawing";
import { DEFAULT_METRICS, emptyProject, newGlyphRecord, useProject } from "@/lib/typecraft/store";
import { buildTemplateLayout } from "@/lib/typecraft/template";
import { TILE_ASCENDER, UNITS_PER_EM } from "@/lib/typecraft/trace";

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

describe("Unified Move Tool (scanOutline + drawn strokes)", () => {
  const prevRO = globalThis.ResizeObserver;
  const prevGetCtx = HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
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
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        arc() {},
        fill() {},
        stroke() {},
      } as unknown as RenderingContext;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    globalThis.ResizeObserver = prevRO;
    HTMLCanvasElement.prototype.getContext = prevGetCtx;
  });

  it("computes unified bounding box enclosing both outermost stroke points and scanOutline vertices", () => {
    // scanOutline spans x: [200, 500] (0.2..0.5), y: [100, 600] (padY: (800-600)/1000=0.2 .. (800-100)/1000=0.7)
    const scanOutline: Contour[] = [
      {
        start: [200, 100],
        segs: [
          { t: "L", p: [500, 100] },
          { t: "L", p: [500, 600] },
          { t: "L", p: [200, 600] },
          { t: "L", p: [200, 100] },
        ],
      },
    ];
    // stroke extends further left (0.12), further right (0.78), higher up (0.08), and lower down (0.84)
    const strokes: Stroke[] = [
      {
        size: 40,
        smooth: 0.35,
        pts: [0.12, 0.4, 0.5, 0.78, 0.08, 0.5, 0.45, 0.84, 0.5],
      },
    ];

    const bounds = computeCombinedBounds(strokes, scanOutline);
    expect(bounds).not.toBeNull();
    expect(bounds!.minX).toBeCloseTo(0.12, 6);
    expect(bounds!.maxX).toBeCloseTo(0.78, 6);
    expect(bounds!.minY).toBeCloseTo(0.08, 6);
    expect(bounds!.maxY).toBeCloseTo(0.84, 6);

    // When scanOutline extends beyond strokes, scanOutline determines the outer edge
    const narrowerStrokes: Stroke[] = [
      { size: 40, smooth: 0.35, pts: [0.3, 0.3, 0.5, 0.4, 0.5, 0.5] },
    ];
    const scanDominated = computeCombinedBounds(narrowerStrokes, scanOutline);
    expect(scanDominated).not.toBeNull();
    expect(scanDominated!.minX).toBeCloseTo(0.2, 6);
    expect(scanDominated!.maxX).toBeCloseTo(0.5, 6);
    expect(scanDominated!.minY).toBeCloseTo((TILE_ASCENDER - 600) / UNITS_PER_EM, 6);
    expect(scanDominated!.maxY).toBeCloseTo((TILE_ASCENDER - 100) / UNITS_PER_EM, 6);
  });

  it("translates both strokes and scanOutline together in lockstep on pointer drag (dx=0.05, dy=0.02)", () => {
    const strokes: Stroke[] = [
      { size: 40, smooth: 0.35, pts: [0.3, 0.3, 0.5, 0.5, 0.6, 0.5] },
    ];
    const scanOutline: Contour[] = [
      {
        start: [250, 200],
        segs: [
          { t: "L", p: [450, 200] },
          { t: "L", p: [450, 500] },
          { t: "L", p: [250, 500] },
          { t: "L", p: [250, 200] },
        ],
      },
    ];

    // Direct helper check
    const direct = translateUnifiedGeometry(strokes, scanOutline, 0.05, 0.02);
    expect(direct.strokes[0]!.pts[0]).toBeCloseTo(0.35, 6);
    expect(direct.strokes[0]!.pts[1]).toBeCloseTo(0.32, 6);
    expect(direct.scanOutline![0]!.start[0]).toBeCloseTo(250 + 0.05 * UNITS_PER_EM, 6);
    expect(direct.scanOutline![0]!.start[1]).toBeCloseTo(200 - 0.02 * UNITS_PER_EM, 6);

    // Interactive DrawPad pointer drag (width=1160 so 50px = 0.05, 20px = 0.02 in pad units)
    const onReplaceGeometry = vi.fn();
    const { container, getByLabelText } = render(
      createElement(DrawPad, {
        strokes,
        scanOutline,
        onStroke: () => {},
        onReplaceGeometry,
        tool: "move",
        brush: 40,
        smooth: 0.35,
        pencilOnly: false,
        onPencil: () => {},
        metrics: { ...DEFAULT_METRICS },
        ghost: null,
      }),
    );

    expect(container.querySelector('[data-testid="move-bounds"]')).toBeTruthy();
    const canvas = getByLabelText("Drawing pad");
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1160, height: 1160, right: 1160, bottom: 1160, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    // Click inside letter bounds (x=0.35 -> clientX = 350, y=0.4 -> clientY = 560)
    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "pen", button: 0, clientX: 350, clientY: 560 });
    });
    expect(canvas.className).toContain("cursor-grabbing");

    // Secondary touch while Apple Pencil is dragging should be ignored
    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "touch", clientX: 400, clientY: 400 });
      fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "touch", clientX: 700, clientY: 700 });
    });

    act(() => {
      fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "pen", clientX: 400, clientY: 580 });
    });
    act(() => {
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 400, clientY: 580 });
    });

    expect(onReplaceGeometry).toHaveBeenCalledTimes(1);
    const [nextStrokes, nextScan] = onReplaceGeometry.mock.calls[0] as [Stroke[], Contour[]];
    expect(nextStrokes[0]!.pts[0]).toBeCloseTo(0.35, 5);
    expect(nextStrokes[0]!.pts[1]).toBeCloseTo(0.32, 5);
    expect(nextStrokes[0]!.pts[3]).toBeCloseTo(0.55, 5);
    expect(nextStrokes[0]!.pts[4]).toBeCloseTo(0.62, 5);

    expect(nextScan[0]!.start[0]).toBeCloseTo(250 + 0.05 * UNITS_PER_EM, 4);
    expect(nextScan[0]!.start[1]).toBeCloseTo(200 - 0.02 * UNITS_PER_EM, 4);
    expect(nextScan[0]!.segs[1]!.p[0]).toBeCloseTo(450 + 0.05 * UNITS_PER_EM, 4);
    expect(nextScan[0]!.segs[1]!.p[1]).toBeCloseTo(500 - 0.02 * UNITS_PER_EM, 4);
  });

  it("selects and translates a scan-only glyph (zero drawn strokes) and updates store via replaceGlyphGeometry", () => {
    const slot = buildTemplateLayout(["latin-upper"], "").slots[0]!;
    const scanOutline: Contour[] = [
      {
        start: [200, 100],
        segs: [
          { t: "L", p: [500, 100] },
          { t: "L", p: [500, 600] },
          { t: "L", p: [200, 600] },
          { t: "L", p: [200, 100] },
        ],
      },
    ];
    useProject.getState().loadProject({
      ...emptyProject(),
      order: [slot.id],
      glyphs: {
        [slot.id]: {
          ...newGlyphRecord(slot, new Uint8Array(240 * 240).fill(255)),
          scanOutline: structuredClone(scanOutline),
          traced: structuredClone(scanOutline),
          empty: false,
        },
      },
    });

    const { container, getByLabelText } = render(
      createElement(DrawPad, {
        strokes: [],
        scanOutline,
        onStroke: () => {},
        onReplaceGeometry: (s, sc) => useProject.getState().replaceGlyphGeometry(slot.id, s, sc),
        tool: "move",
        brush: 40,
        smooth: 0.35,
        pencilOnly: false,
        onPencil: () => {},
        metrics: { ...DEFAULT_METRICS },
        ghost: null,
      }),
    );

    // Selected automatically when switching to move tool with scanOutline present
    expect(container.querySelector('[data-testid="move-bounds"]')).toBeTruthy();

    const canvas = getByLabelText("Drawing pad");
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1160, height: 1160, right: 1160, bottom: 1160, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    // Tapping outside bounds deselects
    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: "mouse", button: 0, clientX: 20, clientY: 20 });
    });
    expect(container.querySelector('[data-testid="move-bounds"]')).toBeNull();

    // Tapping inside bounds selects and drags scan-only glyph by dx=0.05, dy=0.02
    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: "mouse", button: 0, clientX: 350, clientY: 560 });
    });
    expect(container.querySelector('[data-testid="move-bounds"]')).toBeTruthy();

    act(() => {
      fireEvent.pointerMove(canvas, { pointerId: 4, pointerType: "mouse", clientX: 400, clientY: 580 });
    });
    act(() => {
      fireEvent.pointerUp(canvas, { pointerId: 4, pointerType: "mouse", clientX: 400, clientY: 580 });
    });

    const updated = useProject.getState().glyphs[slot.id]!;
    expect(updated.strokes).toEqual([]);
    expect(updated.scanOutline?.[0]?.start[0]).toBeCloseTo(250, 4);
    expect(updated.scanOutline?.[0]?.start[1]).toBeCloseTo(80, 4);
    expect(updated.traced?.[0]?.start[0]).toBeCloseTo(250, 4);
    expect(updated.traced?.[0]?.start[1]).toBeCloseTo(80, 4);
  });

  it("initializes an uncommitted drawn glyph via replaceGlyphGeometry(..., slot) and cancels touch move on 2-finger gesture", () => {
    const slot = buildTemplateLayout(["latin-upper"], "").slots[1]!;
    useProject.getState().loadProject({ ...emptyProject(), order: [], glyphs: {} });
    const strokes: Stroke[] = [{ size: 42, smooth: 0.35, pts: [0.3, 0.3, 0.5, 0.5, 0.6, 0.5] }];

    useProject.getState().replaceGlyphGeometry(slot.id, strokes, null, slot);
    const created = useProject.getState().glyphs[slot.id];
    expect(created).toBeDefined();
    expect(created!.strokes).toEqual(strokes);
    expect(useProject.getState().order).toContain(slot.id);

    const onReplaceGeometry = vi.fn();
    const { container, getByLabelText } = render(
      createElement(DrawPad, {
        strokes,
        onStroke: () => {},
        onReplaceGeometry,
        tool: "move",
        brush: 42,
        smooth: 0.35,
        pencilOnly: false,
        onPencil: () => {},
        metrics: { ...DEFAULT_METRICS },
        ghost: null,
      }),
    );

    const canvas = getByLabelText("Drawing pad");
    const wrap = container.firstElementChild as HTMLElement;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1160, height: 1160, right: 1160, bottom: 1160, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 10, pointerType: "touch", clientX: 400, clientY: 500 });
      fireEvent.pointerMove(canvas, { pointerId: 10, pointerType: "touch", clientX: 480, clientY: 540 });
    });
    expect(canvas.className).toContain("cursor-grabbing");

    // 2nd finger lands -> multi-touch cancels in-flight touch Move drag
    act(() => {
      fireEvent.touchStart(wrap, {
        touches: [
          { clientX: 480, clientY: 540 },
          { clientX: 540, clientY: 540 },
        ],
      });
      fireEvent.pointerUp(canvas, { pointerId: 10, pointerType: "touch", clientX: 480, clientY: 540 });
    });

    expect(onReplaceGeometry).not.toHaveBeenCalled();
    expect(canvas.className).toContain("cursor-grab");
  });
});

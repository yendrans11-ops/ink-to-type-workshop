// @vitest-environment jsdom
import { createElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DrawPad } from "@/components/typecraft/DrawPad";
import { translateStrokes, type Stroke } from "@/lib/typecraft/drawing";
import { DEFAULT_METRICS } from "@/lib/typecraft/store";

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

describe("DrawPad Move Tool", () => {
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

  it("translates stroke points by (dx, dy) and clamps within [0, 1] bounds", () => {
    const strokes: Stroke[] = [
      {
        size: 40,
        smooth: 0.35,
        pts: [0.1, 0.2, 0.5, 0.9, 0.85, 0.6],
      },
    ];

    const moved = translateStrokes(strokes, 0.15, -0.3);
    expect(moved[0]!.pts[0]).toBeCloseTo(0.25, 6);
    expect(moved[0]!.pts[1]).toBeCloseTo(0, 6);
    expect(moved[0]!.pts[2]).toBe(0.5);
    expect(moved[0]!.pts[3]).toBeCloseTo(1, 6);
    expect(moved[0]!.pts[4]).toBeCloseTo(0.55, 6);
    expect(moved[0]!.pts[5]).toBe(0.6);
  });

  it("offsets QuickShape geometries (line endpoints, circle/ellipse center, polyline) identically with stroke points", () => {
    const dx = 0.12;
    const dy = -0.08;
    const strokes: Stroke[] = [
      {
        size: 50,
        smooth: 0.35,
        pts: [0.3, 0.4, 0.5, 0.6, 0.4, 0.5],
        quickShape: {
          type: "line",
          x1: 0.3,
          y1: 0.4,
          x2: 0.6,
          y2: 0.4,
        },
      },
      {
        size: 50,
        smooth: 0.35,
        pts: [0.5, 0.5, 0.5, 0.55, 0.5, 0.5],
        quickShape: {
          type: "ellipse",
          cx: 0.5,
          cy: 0.5,
          rx: 0.15,
          ry: 0.15,
          rotation: 0,
        },
      },
      {
        size: 50,
        smooth: 0.35,
        pts: [0.2, 0.7, 0.5, 0.4, 0.7, 0.5],
        quickShape: {
          type: "polyline",
          points: [
            { x: 0.2, y: 0.7 },
            { x: 0.4, y: 0.7 },
          ],
          widths: [50, 50],
          cornerStyle: "edged",
        },
      },
    ];

    const moved = translateStrokes(strokes, dx, dy);

    // Line
    expect(moved[0]!.pts[0]).toBeCloseTo(0.42, 6);
    expect(moved[0]!.pts[1]).toBeCloseTo(0.32, 6);
    expect(moved[0]!.quickShape).toMatchObject({
      type: "line",
      x1: 0.42,
      y1: 0.32,
      x2: 0.72,
      y2: 0.32,
    });

    // Circle / Ellipse
    expect(moved[1]!.pts[0]).toBeCloseTo(0.62, 6);
    expect(moved[1]!.pts[1]).toBeCloseTo(0.42, 6);
    expect(moved[1]!.quickShape).toMatchObject({
      type: "ellipse",
      cx: 0.62,
      cy: 0.42,
      rx: 0.15,
      ry: 0.15,
    });

    // Polyline
    expect(moved[2]!.quickShape).toMatchObject({
      type: "polyline",
      points: [
        { x: 0.32, y: 0.62 },
        { x: 0.52, y: 0.62 },
      ],
    });
  });

  it('tool === "move" drags strokes in real time and commits via onReplaceStrokes on pointer up', () => {
    const initial: Stroke[] = [
      {
        size: 48,
        smooth: 0.35,
        pts: [0.3, 0.3, 0.5, 0.5, 0.6, 0.5],
      },
    ];
    const onReplaceStrokes = vi.fn();
    const { container, getByLabelText } = render(
      createElement(DrawPad, {
        strokes: initial,
        onStroke: () => {},
        onReplaceStrokes,
        tool: "move",
        brush: 48,
        smooth: 0.35,
        pencilOnly: false,
        onPencil: () => {},
        metrics: { ...DEFAULT_METRICS },
        ghost: null,
      }),
    );

    const canvas = getByLabelText("Drawing pad");
    expect(canvas.className).toContain("cursor-grab");
    expect(container.querySelector('[data-testid="move-bounds"]')).toBeTruthy();

    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1160, height: 1160, right: 1160, bottom: 1160, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    act(() => {
      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 400, clientY: 500 });
    });
    expect(canvas.className).toContain("cursor-grabbing");
    expect(onReplaceStrokes).not.toHaveBeenCalled();

    act(() => {
      fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: 500, clientY: 550 });
    });
    expect(onReplaceStrokes).not.toHaveBeenCalled();

    act(() => {
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: 500, clientY: 550 });
    });

    expect(onReplaceStrokes).toHaveBeenCalledTimes(1);
    const next = onReplaceStrokes.mock.calls[0]![0] as Stroke[];
    expect(next[0]!.pts[0]).toBeCloseTo(0.4, 5);
    expect(next[0]!.pts[1]).toBeCloseTo(0.35, 5);
    expect(next[0]!.pts[3]).toBeCloseTo(0.6, 5);
    expect(next[0]!.pts[4]).toBeCloseTo(0.65, 5);
    expect(canvas.className).toContain("cursor-grab");
  });
});

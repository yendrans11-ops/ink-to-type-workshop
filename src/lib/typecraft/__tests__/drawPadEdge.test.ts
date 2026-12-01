import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DrawPad } from "@/components/typecraft/DrawPad";
import { NodeStylePanel, type NodeInspectorData } from "@/components/typecraft/NodeStylePopup";
import { strokeOutline, strokesToTile } from "../drawing";
import { generateCaliperStroke, joinLineToStrokes, listQuickShapePins, updateQuickShapePin } from "../quickShape";

describe("DrawPad acute corner joins & Select pin edge controls", () => {
  it("renders acute joined 'A' apex with slab/edged/rounded corners without tearing inside the counter", () => {
    const leg1 = generateCaliperStroke(
      "line",
      { p1: { x: 0.3, y: 0.85, pressure: 0.5 }, p2: { x: 0.5, y: 0.2, pressure: 0.5 } },
      70,
      "slab",
    );
    const leg2 = generateCaliperStroke(
      "line",
      { p1: { x: 0.5, y: 0.2, pressure: 0.5 }, p2: { x: 0.7, y: 0.85, pressure: 0.5 } },
      70,
      "slab",
    );
    const joined = joinLineToStrokes([leg1], leg2, 0.05, "slab");
    expect(joined).not.toBeNull();
    const polyStroke = joined!.strokes[0]!;
    const poly = strokeOutline(polyStroke);
    expect(poly.length).toBeGreaterThan(10);

    const tile = strokesToTile([polyStroke], 200);
    expect(tile[120 * 200 + 100]).toBe(255);
    expect(tile[105 * 200 + 100]).toBe(255);
    expect(tile[42 * 200 + 100]).toBeLessThan(30);
  });

  it("allows editing any stroke endpoint (sans/serif/slab/round), corner style, and thickness anytime", () => {
    const leg1 = generateCaliperStroke(
      "line",
      { p1: { x: 0.3, y: 0.8, pressure: 0.5 }, p2: { x: 0.5, y: 0.2, pressure: 0.5 } },
      70,
      "flat",
    );
    const leg2 = generateCaliperStroke(
      "line",
      { p1: { x: 0.5, y: 0.2, pressure: 0.5 }, p2: { x: 0.7, y: 0.8, pressure: 0.5 } },
      70,
      "flat",
    );
    const joined = joinLineToStrokes([leg1], leg2, 0.05, "edged")!.strokes;
    const pins = listQuickShapePins(joined);
    expect(pins.map((p) => p.kind)).toEqual(["start", "corner", "end"]);

    let edited = updateQuickShapePin(joined, 0, "start", undefined, { terminalStyle: "slab" });
    edited = updateQuickShapePin(edited, 0, "end", undefined, { terminalStyle: "serif" });
    edited = updateQuickShapePin(edited, 0, "corner", 0, { cornerStyle: "rounded" });
    edited = updateQuickShapePin(edited, 0, "corner", 0, { width: 55 });

    const qs = edited[0]!.quickShape;
    expect(qs?.type).toBe("polyline");
    if (qs?.type === "polyline") {
      expect(qs.startCap).toBe("slab");
      expect(qs.startBracket).toBe("block");
      expect(qs.endCap).toBe("slab");
      expect(qs.endBracket).toBe("refined");
      expect(qs.cornerStyles).toEqual(["rounded"]);
      expect(qs.widths).toEqual([55, 55]);
    }
    expect(strokeOutline(edited[0]!).length).toBeGreaterThan(14);
  });

  it("DrawPad Select tool taps stroke terminal without floating popup and emits inspector data", () => {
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
      } as unknown as RenderingContext;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const onReplace = vi.fn();
    try {
      const lineStroke = generateCaliperStroke(
        "line",
        { p1: { x: 0.3, y: 0.2, pressure: 0.5 }, p2: { x: 0.3, y: 0.8, pressure: 0.5 } },
        65,
        "flat",
      );
      const onDrawInspect = vi.fn<(d: NodeInspectorData | null) => void>();
      const drawRes = render(
        createElement(DrawPad, {
          strokes: [lineStroke],
          onStroke: () => {},
          onReplaceStrokes: onReplace,
          onNodeInspectorChange: onDrawInspect,
          tool: "pen",
          brush: 65,
          smooth: 0.35,
          pencilOnly: false,
          onPencil: () => {},
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          ghost: null,
        }),
      );
      expect(drawRes.queryByLabelText("Edit stroke start endpoint")).toBeNull();
      drawRes.rerender(
        createElement(DrawPad, {
          strokes: [lineStroke],
          onStroke: () => {},
          onReplaceStrokes: onReplace,
          onNodeInspectorChange: onDrawInspect,
          tool: "select",
          brush: 65,
          smooth: 0.35,
          pencilOnly: false,
          onPencil: () => {},
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          ghost: null,
        }),
      );
      fireEvent.click(drawRes.getByLabelText("Edit stroke start endpoint"));
      expect(drawRes.queryByRole("dialog")).toBeNull();
      const latestDrawInspector = onDrawInspect.mock.calls.at(-1)?.[0] ?? null;
      expect(latestDrawInspector?.title).toBe("Stroke Start");

      const panelRes = render(createElement(NodeStylePanel, latestDrawInspector!));
      expect(panelRes.getByRole("region", { name: "Stroke Start" })).toBeTruthy();
      fireEvent.click(panelRes.getByText("Modern"));
      fireEvent.click(panelRes.getByText("Slab Serif"));
      expect(onReplace).toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = prevRO;
      HTMLCanvasElement.prototype.getContext = prevGetCtx;
    }
  });
});

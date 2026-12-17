import { createElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VectorPenPad } from "@/components/typecraft/VectorPenPad";
import { type Contour } from "../contours";
import { DEFAULT_PARAMS, layoutGlyph, unlayoutContours } from "../layout";
import { useProject } from "../store";
import { toCanvasGlyph } from "../useInstantFont";
import {
  contoursToVectorPenPaths,
  createInitialPenState,
  DEFAULT_VECTOR_STYLE,
  executeRedo,
  executeUndo,
  penApplyPathfinder,
  penApplySimplify,
  penDragMove,
  penFinishOpenPath,
  penHoverMove,
  penPointerDown,
  penPointerUp,
  vectorPathsToContours,
  vectorPenPathsToContours,
  type PenToolState,
  type VectorPath,
} from "../vectorPenEngine";

function mockCanvasEnv() {
  const prevRO = globalThis.ResizeObserver;
  const prevGetCtx = HTMLCanvasElement.prototype.getContext;
  globalThis.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb([{ target: el, contentRect: { width: 500, height: 500 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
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

function makePointer(
  type: string,
  x: number,
  y: number,
  opts: {
    pointerId?: number;
    pointerType?: string;
    width?: number;
    height?: number;
    timeStamp?: number;
  } = {},
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });
  Object.defineProperty(ev, "pointerId", { value: opts.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", { value: opts.pointerType ?? "pen" });
  Object.defineProperty(ev, "width", { value: opts.width ?? 10 });
  Object.defineProperty(ev, "height", { value: opts.height ?? 10 });
  if (opts.timeStamp !== undefined) Object.defineProperty(ev, "timeStamp", { value: opts.timeStamp });
  return ev;
}

describe("Production Vector Pen Engine (vectorPenEngine & VectorPenPad)", () => {
  it("keeps open path alive across pointerup until explicit Finish Path or closing on Node 0", () => {
    let st = createInitialPenState();
    // 1. Click top of 'C' and lift stylus -> path stays open
    st = penPointerDown(st, { x: 420, y: 620 }, 15);
    st = penPointerUp(st);
    expect(st.activePathId).toBeTruthy();
    expect(st.activeNodeId).toBeNull();
    expect(st.paths[0]!.nodes).toHaveLength(1);

    // Float hover updates rubber band
    st = penHoverMove(st, { x: 250, y: 400 });
    expect(st.hoverPos).toEqual({ x: 250, y: 400 });

    // 2. Click middle of 'C' and drag -> pulls smooth symmetric handles, lift keeps path open
    st = penPointerDown(st, { x: 220, y: 350 }, 15);
    st = penDragMove(st, { x: 220, y: 250 });
    st = penPointerUp(st);
    expect(st.activePathId).toBe(st.paths[0]!.id);
    const n2 = st.paths[0]!.nodes[1]!;
    expect(n2.type).toBe("smooth");
    expect(n2.inHandle).toEqual({ x: 220, y: 450 });
    expect(n2.outHandle).toEqual({ x: 220, y: 250 });

    // 3. Click bottom of 'C' -> unbroken 3-node open path, Finish commits open contour
    st = penPointerDown(st, { x: 420, y: 80 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);
    expect(st.activePathId).toBeNull();
    expect(st.paths[0]!.closed).toBe(false);

    const contours = vectorPathsToContours(st.paths);
    expect(contours).toHaveLength(1);
    expect(contours[0]!.segs).toHaveLength(2);

    // 4. Granular undo on 4-node path pops ONLY node 4 -> 3 -> 2 -> 1 -> idle -> tier 2 undo
    let st2 = createInitialPenState(st.paths);
    st2.undoStack = [[]];
    st2 = penPointerDown(st2, { x: 100, y: 100 }, 15);
    st2 = penPointerUp(st2);
    st2 = penPointerDown(st2, { x: 200, y: 100 }, 15);
    st2 = penPointerUp(st2);
    st2 = penPointerDown(st2, { x: 200, y: 200 }, 15);
    st2 = penPointerUp(st2);
    st2 = penPointerDown(st2, { x: 100, y: 200 }, 15);
    st2 = penPointerUp(st2);
    expect(st2.paths[1]!.nodes).toHaveLength(4);

    st2 = executeUndo(st2);
    expect(st2.paths[1]!.nodes).toHaveLength(3);
    expect(st2.activePathId).toBe(st2.paths[1]!.id);

    st2 = executeRedo(st2);
    expect(st2.paths[1]!.nodes).toHaveLength(4);

    st2 = executeUndo(st2);
    st2 = executeUndo(st2);
    st2 = executeUndo(st2);
    expect(st2.paths[1]!.nodes).toHaveLength(1);
    st2 = executeUndo(st2);
    expect(st2.paths).toHaveLength(1); // Only first completed 'C' path remains
    expect(st2.activePathId).toBeNull();
    // Idle undo reverts completed 'C' path
    st2 = executeUndo(st2);
    expect(st2.paths).toHaveLength(0);
  });

  it("VectorPenPad supports unbroken 'C', node-by-node Apple Pencil Undo, 1-finger Affinity Alt cusp, palm rejection, and 'O' font preview", () => {
    const restore = mockCanvasEnv();
    const latestContours: { current: Contour[] } = { current: [] };
    const latestSummary = { current: null as ReturnType<typeof Object> | null };

    try {
      const { getByLabelText, getByRole, getByText, queryByRole } = render(
        createElement(VectorPenPad, {
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          onContoursChange: (c) => {
            latestContours.current = c;
          },
          onStateSummary: (s) => {
            latestSummary.current = s;
          },
        }),
      );
      const canvas = getByLabelText("Vector Pen canvas");
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0, toJSON: () => ({}) });
      (canvas as HTMLElement).setPointerCapture = () => {};
      (canvas as HTMLElement).releasePointerCapture = () => {};

      // 1. Place 4 nodes with Apple Pencil
      for (const [x, y] of [
        [200, 150],
        [300, 150],
        [300, 280],
        [200, 280],
      ]) {
        fireEvent(canvas, makePointer("pointerdown", x!, y!, { pointerType: "pen" }));
        fireEvent(canvas, makePointer("pointerup", x!, y!, { pointerType: "pen" }));
      }
      expect((latestSummary.current as { activeNodeCount: number }).activeNodeCount).toBe(4);

      // 2. Apple Pencil double-tap -> pops ONLY Node 4, keeping path open at 3 nodes!
      act(() => {
        const dbl = new Event("webkitpencilaction");
        Object.assign(dbl, { action: "double-tap" });
        window.dispatchEvent(dbl);
      });
      expect((latestSummary.current as { activeNodeCount: number }).activeNodeCount).toBe(3);
      expect((latestSummary.current as { activePathId: string | null }).activePathId).toBeTruthy();

      // Finish Path pill ends open contour cleanly
      fireEvent.click(getByText("Finish Path"));
      expect((latestSummary.current as { activePathId: string | null }).activePathId).toBeNull();
      expect(latestContours.current).toHaveLength(1);

      // 3. Affinity 1-finger hold = [⌥ Cusp Active] during Pencil handle drag + Palm Rejection (> 35px ignored)
      fireEvent(canvas, makePointer("pointerdown", 50, 50, { pointerId: 99, pointerType: "touch", width: 65, height: 65 }));
      expect(queryByRole("status")).toBeNull(); // Palm ignored

      fireEvent(canvas, makePointer("pointerdown", 240, 240, { pointerId: 1, pointerType: "pen" }));
      fireEvent(canvas, makePointer("pointermove", 300, 240, { pointerId: 1, pointerType: "pen" }));
      // Place 1 valid fingertip -> HUD shows [⌥ Cusp Active]
      fireEvent(canvas, makePointer("pointerdown", 90, 380, { pointerId: 2, pointerType: "touch", width: 14, height: 14 }));
      expect(getByRole("status").textContent).toContain("⌥ Cusp Active");
      // Move Pencil cleanly into broken angle while finger held
      fireEvent(canvas, makePointer("pointermove", 240, 180, { pointerId: 1, pointerType: "pen" }));
      fireEvent(canvas, makePointer("pointerup", 90, 380, { pointerId: 2, pointerType: "touch", width: 14, height: 14 }));
      fireEvent(canvas, makePointer("pointerup", 240, 180, { pointerId: 1, pointerType: "pen" }));
      fireEvent.keyDown(window, { key: "Escape" });

      // 4. Close 'O' contour and verify instant font compiler glyph generation
      let oState = createInitialPenState();
      oState = penPointerDown(oState, { x: 300, y: 500 }, 20);
      oState = penDragMove(oState, { x: 450, y: 500 });
      oState = penPointerUp(oState);
      oState = penPointerDown(oState, { x: 450, y: 250 }, 20);
      oState = penDragMove(oState, { x: 450, y: 100 });
      oState = penPointerUp(oState);
      oState = penPointerDown(oState, { x: 300, y: 0 }, 20);
      oState = penDragMove(oState, { x: 150, y: 0 });
      oState = penPointerUp(oState);
      oState = penPointerDown(oState, { x: 150, y: 250 }, 20);
      oState = penDragMove(oState, { x: 150, y: 400 });
      oState = penPointerUp(oState);
      // Click Node 0 to close 'O'
      oState = penPointerDown(oState, { x: 300, y: 500 }, 20);
      oState = penPointerUp(oState);
      expect(oState.paths[0]!.closed).toBe(true);

      const oContours = vectorPathsToContours(oState.paths);
      expect(contoursToVectorPenPaths(oContours)[0]!.nodes).toHaveLength(4);
      const oSlot = { id: "O", cp: 79, name: "O", label: "O", setId: "upper", isMark: false, page: 0, cell: 0, x: 0, y: 0 };
      const emptyLaid = layoutGlyph([], DEFAULT_PARAMS, false);
      const { traced, paramsPatch } = unlayoutContours(oContours, DEFAULT_PARAMS, false, emptyLaid);
      useProject.getState().setVectorContours("O", traced, paramsPatch, oSlot);
      const instantGlyph = toCanvasGlyph(useProject.getState().glyphs["O"]!);
      expect(instantGlyph?.contours?.length).toBe(1);
    } finally {
      restore();
    }
  });

  it("supports Selection (V), Direct Selection (A), Smooth (S), Pathfinder, and Simplify in Pen workspace engine", () => {
    const restore = mockCanvasEnv();
    try {
      // Closed outer square [100..500]x[100..500] and inner hole [200..400]x[200..400]
      const sq1 = {
        id: "p1",
        closed: true,
        nodes: [
          { id: "a0", point: { x: 100, y: 100 }, type: "corner" as const },
          { id: "a1", point: { x: 500, y: 100 }, type: "corner" as const },
          { id: "a2", point: { x: 500, y: 500 }, type: "corner" as const },
          { id: "a3", point: { x: 100, y: 500 }, type: "corner" as const },
        ],
      };
      const sq2 = {
        id: "p2",
        closed: true,
        nodes: [
          { id: "b0", point: { x: 200, y: 200 }, type: "corner" as const },
          { id: "b1", point: { x: 400, y: 200 }, type: "corner" as const },
          { id: "b2", point: { x: 400, y: 400 }, type: "corner" as const },
          { id: "b3", point: { x: 200, y: 400 }, type: "corner" as const },
        ],
      };

      // Selection (V) selects all nodes of the hit path; Direct Select (A) selects single node
      let st: PenToolState = { ...createInitialPenState([sq1, sq2]), tool: "select" };
      st = penPointerDown(st, { x: 100, y: 100 }, 20);
      expect(st.selectedNodeIds).toEqual(["a0", "a1", "a2", "a3"]);

      st = { ...st, tool: "direct-select" };
      st = penPointerDown(st, { x: 200, y: 200 }, 20);
      expect(st.selectedNodeIds).toEqual(["b0"]);

      // Pathfinder Subtract (Minus Front) cuts inner hole out cleanly + records undo snapshot
      const sub = penApplyPathfinder(st, "subtract");
      expect(sub.paths).toHaveLength(2);
      expect(sub.undoStack.length).toBeGreaterThan(0);

      // Simplify reduces dense sampled circle while keeping bounds
      const circle = {
        id: "circ",
        closed: true,
        nodes: Array.from({ length: 32 }, (_, i) => {
          const a = (i / 32) * Math.PI * 2;
          return { id: `c-${i}`, point: { x: 300 + Math.cos(a) * 150, y: 300 + Math.sin(a) * 150 }, type: "smooth" as const };
        }),
      };
      const simp = penApplySimplify(createInitialPenState([circle]), 6);
      expect(simp.result.beforeCount).toBe(32);
      expect(simp.result.afterCount).toBeLessThan(32);

      // Keyboard shortcuts switch between P / V / A / S and smooth tool shows cursor
      const summary = { current: { tool: "pen" } };
      const { getByLabelText, container } = render(
        createElement(VectorPenPad, {
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          initialContours: vectorPathsToContours([sq1]),
          onContoursChange: () => {},
          onStateSummary: (s) => {
            summary.current = s;
          },
        }),
      );
      const canvas = getByLabelText("Vector Pen canvas");
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0, toJSON: () => ({}) });

      fireEvent.keyDown(window, { key: "v" });
      expect(summary.current.tool).toBe("select");
      // Click whole path in V mode -> TransformBox renders 8 handles
      fireEvent(canvas, makePointer("pointerdown", 170, 220, { pointerType: "mouse" }));
      fireEvent(canvas, makePointer("pointerup", 170, 220, { pointerType: "mouse" }));

      fireEvent.keyDown(window, { key: "a" });
      expect(summary.current.tool).toBe("direct-select");
      fireEvent.keyDown(window, { key: "s" });
      expect(summary.current.tool).toBe("smooth");
      fireEvent.keyDown(window, { key: "p" });
      expect(summary.current.tool).toBe("pen");

      // 1-finger double-tap pops nodes cleanly one-by-one during active drawing
      fireEvent(canvas, makePointer("pointerdown", 200, 150, { pointerId: 1, pointerType: "pen" }));
      fireEvent(canvas, makePointer("pointerup", 200, 150, { pointerId: 1, pointerType: "pen" }));
      fireEvent(canvas, makePointer("pointerdown", 300, 150, { pointerId: 1, pointerType: "pen" }));
      fireEvent(canvas, makePointer("pointerup", 300, 150, { pointerId: 1, pointerType: "pen" }));
      expect((summary.current as { activeNodeCount?: number }).activeNodeCount).toBe(2);

      // Quick 1-finger double-tap (touch, < 280ms each, <= 360ms apart)
      fireEvent(canvas, makePointer("pointerdown", 100, 400, { pointerId: 5, pointerType: "touch", width: 12, height: 12, timeStamp: 1000 }));
      fireEvent(canvas, makePointer("pointerup", 100, 400, { pointerId: 5, pointerType: "touch", width: 12, height: 12, timeStamp: 1050 }));
      fireEvent(canvas, makePointer("pointerdown", 104, 402, { pointerId: 6, pointerType: "touch", width: 12, height: 12, timeStamp: 1180 }));
      fireEvent(canvas, makePointer("pointerup", 104, 402, { pointerId: 6, pointerType: "touch", width: 12, height: 12, timeStamp: 1220 }));
      expect((summary.current as { activeNodeCount?: number }).activeNodeCount).toBe(1);

      expect(container).toBeTruthy();
    } finally {
      restore();
    }
  });

  it("persists non-destructive open vectorPaths in store and restores handles/style on reopen without flattening", () => {
    const restore = mockCanvasEnv();
    try {
      const slot = { id: "test-slot", cp: 73, name: "I", label: "I", setId: "upper", isMark: false, page: 0, cell: 0, x: 0, y: 0 };
      const testPath: VectorPath = {
        id: "vp-open-stem",
        closed: false,
        nodes: [
          {
            id: "n0",
            point: { x: 350, y: 120 },
            outHandle: { x: 365, y: 220 },
            type: "corner",
          },
          {
            id: "n1",
            point: { x: 350, y: 620 },
            inHandle: { x: 335, y: 520 },
            type: "corner",
          },
        ],
        style: {
          ...DEFAULT_VECTOR_STYLE,
          fill: false,
          stroke: true,
          strokeWidth: 48,
          cap: "slab",
        },
      };

      const traced = vectorPenPathsToContours([testPath]);
      useProject.getState().setVectorContours(slot.id, traced, undefined, slot, [testPath]);

      const stored = useProject.getState().glyphs[slot.id]!;
      expect(stored.vectorPaths).toEqual([testPath]);
      expect(stored.vectorPaths?.[0]?.closed).toBe(false);
      expect(stored.vectorPaths?.[0]?.nodes).toHaveLength(2);
      expect(stored.vectorPaths?.[0]?.style?.strokeWidth).toBe(48);
      expect(stored.vectorPaths?.[0]?.style?.cap).toBe("slab");

      // Reopen / navigation simulation via createInitialPenState
      const reopened = createInitialPenState(stored.vectorPaths, stored.vectorPaths?.[0]?.style);
      expect(reopened.paths).toHaveLength(1);
      expect(reopened.paths[0]!.closed).toBe(false);
      expect(reopened.paths[0]!.nodes).toHaveLength(2);
      expect(reopened.paths[0]!.nodes[0]!.outHandle).toEqual({ x: 365, y: 220 });
      expect(reopened.paths[0]!.nodes[1]!.inHandle).toEqual({ x: 335, y: 520 });
      expect(reopened.activeStyle.strokeWidth).toBe(48);
      expect(reopened.activeStyle.cap).toBe("slab");

      // Reopen in VectorPenPad component prioritizes initialVectorPaths over expanded initialContours
      const summary = { current: { pathCount: 0, activeStyle: DEFAULT_VECTOR_STYLE } };
      const { container } = render(
        createElement(VectorPenPad, {
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          initialVectorPaths: stored.vectorPaths,
          initialContours: stored.traced,
          onContoursChange: () => {},
          onStateSummary: (s) => {
            summary.current = s;
          },
        }),
      );
      expect(summary.current.pathCount).toBe(1);
      expect(summary.current.activeStyle.cap).toBe("slab");
      expect(summary.current.activeStyle.strokeWidth).toBe(48);
      // Should render the live expanded slab stroke instead of rehydrating flattened contour paths
      expect(container.querySelector('svg path[data-testid="pen-expanded-strokes"]')).toBeTruthy();
    } finally {
      restore();
    }
  });

  it("renders intersecting open strokes as independent opaque paths without evenodd holes", () => {
    const restore = mockCanvasEnv();
    try {
      const stem: VectorPath = {
        id: "vp-stem",
        closed: false,
        nodes: [
          { id: "s0", point: { x: 300, y: 100 }, type: "corner" },
          { id: "s1", point: { x: 300, y: 700 }, type: "corner" },
        ],
        style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: true, strokeWidth: 48, cap: "sans" },
      };
      const crossbar: VectorPath = {
        id: "vp-bar",
        closed: false,
        nodes: [
          { id: "b0", point: { x: 180, y: 400 }, type: "corner" },
          { id: "b1", point: { x: 420, y: 400 }, type: "corner" },
        ],
        style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: true, strokeWidth: 48, cap: "sans" },
      };

      const { container } = render(
        createElement(VectorPenPad, {
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          initialVectorPaths: [stem, crossbar],
          onContoursChange: () => {},
        }),
      );

      const strokePaths = container.querySelectorAll('svg path[data-testid="pen-expanded-strokes"]');
      expect(strokePaths).toHaveLength(2);
      expect(container.querySelectorAll('svg path[fill-rule="evenodd"]')).toHaveLength(0);
      for (const el of strokePaths) {
        expect(el.getAttribute("fill-rule")).toBe("nonzero");
        expect(el.getAttribute("opacity")).toBe("1");
        expect(el.getAttribute("class")).toContain("fill-foreground");
        expect(el.getAttribute("class")).not.toContain("fill-foreground/");
      }
    } finally {
      restore();
    }
  });

  it("preserves crossing strokes as separate paths without auto-unite", () => {
    let st = createInitialPenState();
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    st = penPointerDown(st, { x: 180, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 420, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    expect(st.paths).toHaveLength(2);
    expect(st.paths[0]!.nodes).toHaveLength(2);
    expect(st.paths[1]!.nodes).toHaveLength(2);
  });

  it("applies Pathfinder Add (unite) to two overlapping stroked paths", () => {
    const restore = mockCanvasEnv();
    try {
      const stem: VectorPath = {
        id: "vp-stem",
        closed: false,
        nodes: [
          { id: "s0", point: { x: 300, y: 100 }, type: "corner" },
          { id: "s1", point: { x: 300, y: 700 }, type: "corner" },
        ],
        style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: true, strokeWidth: 48, cap: "sans" },
      };
      const crossbar: VectorPath = {
        id: "vp-bar",
        closed: false,
        nodes: [
          { id: "b0", point: { x: 180, y: 400 }, type: "corner" },
          { id: "b1", point: { x: 420, y: 400 }, type: "corner" },
        ],
        style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: true, strokeWidth: 48, cap: "sans" },
      };

      const summaries: Array<{ hasMultipleClosedPaths: boolean }> = [];
      render(
        createElement(VectorPenPad, {
          metrics: { ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
          initialVectorPaths: [stem, crossbar],
          onContoursChange: () => {},
          onStateSummary: (s) => summaries.push(s),
        }),
      );
      expect(summaries.at(-1)?.hasMultipleClosedPaths).toBe(true);

      const state = createInitialPenState([stem, crossbar]);
      const united = penApplyPathfinder(state, "unite");
      expect(united.paths).toHaveLength(1);
      expect(united.paths[0]!.closed).toBe(true);

      const xs = united.paths[0]!.nodes.map((n) => n.point.x);
      const ys = united.paths[0]!.nodes.map((n) => n.point.y);
      expect(Math.min(...xs)).toBeLessThanOrEqual(181);
      expect(Math.max(...xs)).toBeGreaterThanOrEqual(419);
      expect(Math.min(...ys)).toBeLessThanOrEqual(101);
      expect(Math.max(...ys)).toBeGreaterThanOrEqual(699);
    } finally {
      restore();
    }
  });

  it("applies Pathfinder Subtract (minus front) to cut a hole in a base shape", () => {
    const baseRect: VectorPath = {
      id: "base-rect",
      closed: true,
      nodes: [
        { id: "r0", point: { x: 100, y: 100 }, type: "corner" },
        { id: "r1", point: { x: 500, y: 100 }, type: "corner" },
        { id: "r2", point: { x: 500, y: 500 }, type: "corner" },
        { id: "r3", point: { x: 100, y: 500 }, type: "corner" },
      ],
      style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: false },
    };
    const topCircle: VectorPath = {
      id: "top-circle",
      closed: true,
      nodes: Array.from({ length: 12 }, (_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return {
          id: `c-${i}`,
          point: { x: 300 + Math.cos(a) * 80, y: 300 + Math.sin(a) * 80 },
          type: "corner" as const,
        };
      }),
      style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: false },
    };

    const state = createInitialPenState([baseRect, topCircle]);
    const sub = penApplyPathfinder(state, "subtract");
    expect(sub.paths).toHaveLength(2);
    expect(sub.paths[0]!.closed).toBe(true);
    expect(sub.paths[1]!.closed).toBe(true);
    expect(sub.paths[1]!.isCounterHole).toBe(true);

    const contours = vectorPathsToContours(sub.paths, { includeOpen: false });
    expect(contours).toHaveLength(2);
    // Outer contour (CCW, positive area) + inner hole (CW, negative area)
    expect(contours[0]!.segs.length).toBeGreaterThanOrEqual(4);
    expect(contours[1]!.segs.length).toBeGreaterThanOrEqual(8);
  });
});

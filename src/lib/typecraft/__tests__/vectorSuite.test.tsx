// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { signedArea, type Contour, type P } from "../contours";
import { applyPathfinder } from "../pathfinder";
import { simplifyVectorPaths } from "../simplify";
import { DEFAULT_PARAMS, layoutGlyph } from "../layout";
import { DEFAULT_METRICS, type GlyphRecord } from "../store";
import {
  computeCurvatureHandles,
  hitTestNodeOrHandle,
  selectedBBox,
  smoothVectorPathsAlongBrush,
  transformSelectedNodes,
  vectorPathsToContours,
  vectorPathsToSvgD,
  type VectorPath,
} from "../vectorEditor";
import { TransformBox, hitTestTransformBox } from "@/components/typecraft/TransformBox";
import { GlyphCanvas } from "@/components/typecraft/GlyphCanvas";
import { VectorPenPad } from "@/components/typecraft/VectorPenPad";
import { penPathsToSvgD, type VectorPath as PenVectorPath } from "../vectorPenEngine";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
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

function rectPath(id: string, xMin: number, yMin: number, xMax: number, yMax: number, selected = false): VectorPath {
  return {
    id,
    closed: true,
    nodes: [
      { id: `${id}-0`, x: xMin, y: yMin, type: "corner", isSelected: selected },
      { id: `${id}-1`, x: xMax, y: yMin, type: "corner", isSelected: selected },
      { id: `${id}-2`, x: xMax, y: yMax, type: "corner", isSelected: selected },
      { id: `${id}-3`, x: xMin, y: yMax, type: "corner", isSelected: selected },
    ],
  };
}

function circlePath(id: string, cx: number, cy: number, r: number, segments = 32): VectorPath {
  return {
    id,
    closed: true,
    nodes: Array.from({ length: segments }, (_, i) => {
      const a = (i / segments) * Math.PI * 2;
      const pt: P = [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      return {
        id: `${id}-${i}`,
        x: pt[0],
        y: pt[1],
        type: "smooth" as const,
        isSelected: false,
      };
    }),
  };
}

describe("Studio Vector Suite", () => {
  it("PC mouse Pen drag pulls symmetric Bézier handles, supports Ctrl direct-select, and closes on start node", () => {
    const metrics = { ...DEFAULT_METRICS };
    const glyph: GlyphRecord = {
      id: "g-a",
      name: "A",
      unicode: 65,
      templateCp: 65,
      isMark: false,
      source: null,
      traced: [],
      empty: false,
      params: { ...DEFAULT_PARAMS },
    };
    const laid = layoutGlyph([], { ...DEFAULT_PARAMS }, false);

    let statePaths: VectorPath[] = [];
    let stateActiveId: string | null = null;
    const commits: Array<{ paths: VectorPath[]; committed: boolean }> = [];

    const onPathsChange = vi.fn((next: VectorPath[], contours?: Contour[]) => {
      statePaths = next;
      commits.push({ paths: next, committed: contours !== undefined });
    });
    const onActivePathId = vi.fn((id: string | null) => {
      stateActiveId = id;
    });

    const { container, rerender } = render(
      <GlyphCanvas
        glyph={glyph}
        laid={laid}
        metrics={metrics}
        tool="pen"
        paths={statePaths}
        activePathId={stateActiveId}
        pencilOnly={false}
        showNodes={true}
        showFill={true}
        showSource={false}
        onPathsChange={onPathsChange}
        onActivePathId={onActivePathId}
        onParams={() => {}}
        onMetrics={() => {}}
      />,
    );

    const canvas = container.querySelector("canvas")!;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 600, height: 600, right: 600, bottom: 600, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    const doRerender = () =>
      rerender(
        <GlyphCanvas
          glyph={glyph}
          laid={laid}
          metrics={metrics}
          tool="pen"
          paths={statePaths}
          activePathId={stateActiveId}
          pencilOnly={false}
          showNodes={true}
          showFill={true}
          showSource={false}
          onPathsChange={onPathsChange}
          onActivePathId={onActivePathId}
          onParams={() => {}}
          onMetrics={() => {}}
        />,
      );

    // 1. Mouse pointerDown -> Drag >2 units -> pointerUp: must call preventDefault & create handles
    const down1 = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 150,
      clientY: 400,
    });
    act(() => {
      canvas.dispatchEvent(down1);
    });
    expect(down1.defaultPrevented).toBe(true);
    doRerender();
    expect(stateActiveId).toBeTruthy();
    expect(statePaths[0]?.nodes.length).toBe(1);

    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: 190, clientY: 360 });
    doRerender();
    expect(statePaths[0]?.nodes[0]?.outHandle).toBeDefined();
    expect(statePaths[0]?.nodes[0]?.inHandle).toBeDefined();

    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: 190, clientY: 360 });
    doRerender();
    expect(commits[commits.length - 1]?.committed).toBe(true);
    expect(stateActiveId).toBeTruthy();

    // 2. Second click-drag adds smooth curved segment ("C")
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "mouse", button: 0, clientX: 350, clientY: 200 });
    doRerender();
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "mouse", clientX: 400, clientY: 200 });
    doRerender();
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: "mouse", clientX: 400, clientY: 200 });
    doRerender();
    expect(statePaths[0]?.nodes.length).toBe(2);
    expect(vectorPathsToSvgD(statePaths)).toContain("C");

    // 3. Ctrl+click/drag temporarily Direct-Selects existing node without losing activePathId
    const savedActive = stateActiveId;
    const node1Before = { ...statePaths[0]!.nodes[0]! };
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: "mouse", button: 0, ctrlKey: true, clientX: 150, clientY: 400 });
    doRerender();
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: "mouse", ctrlKey: true, clientX: 170, clientY: 390 });
    doRerender();
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: "mouse", ctrlKey: true, clientX: 170, clientY: 390 });
    doRerender();
    expect(stateActiveId).toBe(savedActive);
    expect(statePaths[0]?.nodes.length).toBe(2);
    expect(statePaths[0]!.nodes[0]!.x).toBeGreaterThan(node1Before.x);

    // 4. Add 3rd node, then click starting node to close path
    fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: "mouse", button: 0, clientX: 400, clientY: 450 });
    doRerender();
    fireEvent.pointerUp(canvas, { pointerId: 4, pointerType: "mouse", clientX: 400, clientY: 450 });
    doRerender();
    expect(statePaths[0]?.nodes.length).toBe(3);

    fireEvent.pointerDown(canvas, { pointerId: 5, pointerType: "mouse", button: 0, clientX: 170, clientY: 390 });
    doRerender();
    fireEvent.pointerUp(canvas, { pointerId: 5, pointerType: "mouse", clientX: 170, clientY: 390 });
    doRerender();
    expect(statePaths[0]?.closed).toBe(true);
    expect(stateActiveId).toBeNull();
  });

  it("TransformBox renders 8 handles, scales uniformly from corner, and detects outside-corner rotation", () => {
    const p = rectPath("r", 100, 100, 500, 700, true);
    const bb = selectedBBox([p])!;
    expect(bb).toEqual({ xMin: 100, yMin: 100, xMax: 500, yMax: 700 });

    const fx = (x: number) => x;
    const fy = (y: number) => 800 - y;
    const { container } = render(
      <svg width={800} height={800}>
        <TransformBox bbox={bb} fx={fx} fy={fy} />
      </svg>,
    );

    const handles = container.querySelectorAll("[data-transform-handle]");
    expect(handles.length).toBe(8);
    expect(container.textContent).toContain("400 × 600 u");

    // Hit test top-left corner scale handle (100, fy(700)=100)
    const scaleHit = hitTestTransformBox(100, 100, bb, fx, fy);
    expect(scaleHit?.kind).toBe("scale");
    if (scaleHit?.kind === "scale") {
      expect(scaleHit.handle).toBe("nw");
      const scaled = transformSelectedNodes([p], { scaleX: 1.5, scaleY: 1.5, pivot: scaleHit.pivot });
      const scaledBB = selectedBBox(scaled)!;
      expect(Math.round(scaledBB.xMax - scaledBB.xMin)).toBe(600);
      expect(Math.round(scaledBB.yMax - scaledBB.yMin)).toBe(900);
    }

    // Hit test outside top-left corner rotation zone (100-13, 100-13)
    const rotHit = hitTestTransformBox(87, 87, bb, fx, fy);
    expect(rotHit?.kind).toBe("rotate");
    const rotated = transformSelectedNodes([p], { rotateDeg: 90, pivot: rotHit!.pivot });
    const rotBB = selectedBBox(rotated)!;
    // After 90 deg rotation, width (400) and height (600) swap cleanly!
    expect(Math.round(rotBB.xMax - rotBB.xMin)).toBe(600);
    expect(Math.round(rotBB.yMax - rotBB.yMin)).toBe(400);
  });

  it("Pathfinder performs subtract (CCW outer + CW counter hole), unite, intersect, and exclude", () => {
    const outer = rectPath("outer", 0, 0, 600, 600);
    const hole = circlePath("hole", 300, 300, 140, 24);

    // Minus Front: cut counter hole out of outer shape
    const subtracted = applyPathfinder([outer, hole], "subtract");
    expect(subtracted.length).toBe(2);
    const subContours = vectorPathsToContours(subtracted);
    expect(subContours.length).toBe(2);
    expect(signedArea(subContours[0]!)).toBeGreaterThan(0);
    expect(signedArea(subContours[1]!)).toBeLessThan(0);

    // Overlapping rectangles [0..400] x [0..400] and [200..600] x [0..400]
    const a = rectPath("a", 0, 0, 400, 400);
    const b = rectPath("b", 200, 0, 600, 400);

    const united = applyPathfinder([a, b], "unite");
    expect(united.length).toBe(1);
    const uArea = Math.abs(signedArea(vectorPathsToContours(united)[0]!));
    expect(Math.round(uArea)).toBe(240000); // 600 * 400

    const intersected = applyPathfinder([a, b], "intersect");
    expect(intersected.length).toBe(1);
    const iArea = Math.abs(signedArea(vectorPathsToContours(intersected)[0]!));
    expect(Math.round(iArea)).toBe(80000); // 200 * 400

    const excluded = applyPathfinder([a, b], "exclude");
    const exArea = vectorPathsToContours(excluded).reduce((acc, c) => acc + Math.abs(signedArea(c)), 0);
    expect(Math.round(exArea)).toBe(160000); // 240000 - 80000
  });

  it("subtracting a rectangle from a curved glyph does not explode node count", () => {
    // 16-node curved circle with smooth cubic Bézier handles (which previously expanded 16x per curve in flattening)
    const rawCircle = circlePath("curved-base", 350, 350, 200, 16);
    const curved = { ...rawCircle, nodes: computeCurvatureHandles(rawCircle.nodes, true, 0.28) };
    const cutter = rectPath("cut-rect", 350, 250, 620, 450);

    const subtracted = applyPathfinder([curved, cutter], "subtract");
    expect(subtracted).toHaveLength(1);
    const res = subtracted[0]!;
    expect(res.closed).toBe(true);
    expect(res.nodes.length).toBeLessThan(25);
    expect(res.nodes.length).toBeGreaterThanOrEqual(6);

    // Straight cut edges along X=350 (Y=250..450) should be sharp corners without dense intermediate sample nodes
    const cutCornerCount = res.nodes.filter((n) => Math.abs(n.x - 350) < 3 && n.type === "corner").length;
    expect(cutCornerCount).toBe(2);
  });

  it("Simplify preserves horizontal/vertical curve extrema while reducing node count", () => {
    const circle = circlePath("c", 400, 350, 250, 48);
    const res = simplifyVectorPaths([circle], 6);
    expect(res.beforeCount).toBe(48);
    expect(res.afterCount).toBeLessThan(res.beforeCount);
    expect(res.reductionPct).toBeGreaterThan(0);

    const simplified = res.paths[0]!;
    const xs = simplified.nodes.map((n) => n.x);
    const ys = simplified.nodes.map((n) => n.y);
    expect(Math.min(...xs)).toBeCloseTo(150, 0);
    expect(Math.max(...xs)).toBeCloseTo(650, 0);
    expect(Math.min(...ys)).toBeCloseTo(100, 0);
    expect(Math.max(...ys)).toBeCloseTo(600, 0);
  });

  it("Smooth brush averages jittered interior nodes while preserving baseline and cap height extrema", () => {
    const path: VectorPath = {
      id: "sm",
      closed: true,
      nodes: [
        { id: "n0", x: 300, y: 0, type: "smooth", isSelected: false }, // baseline extremum
        { id: "n1", x: 140, y: 300, type: "smooth", isSelected: false }, // jittered outward
        { id: "n2", x: 300, y: 700, type: "smooth", isSelected: false }, // cap height extremum
        { id: "n3", x: 460, y: 350, type: "smooth", isSelected: false },
      ],
    };

    const smoothed = smoothVectorPathsAlongBrush([path], [[140, 300]], 60);
    const n0 = smoothed[0]!.nodes[0]!;
    const n1 = smoothed[0]!.nodes[1]!;
    const n2 = smoothed[0]!.nodes[2]!;
    expect(n0.y).toBe(0); // baseline preserved
    expect(n2.y).toBe(700); // cap height preserved
    // n1 moves toward average: 0.25*300 + 0.5*140 + 0.25*300 = 220
    expect(n1.x).toBeCloseTo(220, 4);
    expect(n1.inHandle).toBeDefined();
    expect(n1.outHandle).toBeDefined();
  });

  it("hitTestNodeOrHandle exposes activePath handles when includeAllHandles/activePathId set", () => {
    const openPath: VectorPath = {
      id: "p1",
      closed: false,
      nodes: [
        {
          id: "n0",
          x: 100,
          y: 100,
          type: "symmetric",
          isSelected: false,
          outHandle: { x: 160, y: 120 },
        },
      ],
    };
    expect(hitTestNodeOrHandle([openPath], [160, 120], 10)).toBeNull();
    const hit = hitTestNodeOrHandle([openPath], [160, 120], 10, { activePathId: "p1" });
    expect(hit?.kind).toBe("outHandle");
  });

  it("Pen tool supports Resume tail, Reverse Resume head, Join two paths, Close cue (○), and Connect cue (/)", () => {
    const origRO = globalThis.ResizeObserver;
    const observers: Array<ResizeObserverCallback> = [];
    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        observers.push(cb);
      }
      observe() {
        this.cb([{ contentRect: { width: 750, height: 750 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    try {
      const metrics = { ...DEFAULT_METRICS };
      const glyph: GlyphRecord = {
        id: "g-b",
        name: "B",
        unicode: 66,
        templateCp: 66,
        isMark: false,
        source: null,
        traced: [],
        empty: false,
        params: { ...DEFAULT_PARAMS },
      };
      const laid = layoutGlyph([], { ...DEFAULT_PARAMS }, false);

      // Helper mapping exact font coords with size=750x750, zoom=1, cx=laid.advance/2, cy=VIEW_MID (300), k=750/1500=0.5:
      const cx0 = laid.advance / 2;
      const toScreen = (fxPos: number, fyPos: number): [number, number] => [375 + (fxPos - cx0) * 0.5, 375 - (fyPos - 300) * 0.5];

      let statePaths: VectorPath[] = [
        {
          id: "open-1",
          closed: false,
          nodes: [
            { id: "n0", x: 100, y: 150, type: "smooth", isSelected: false, inHandle: { x: 80, y: 120 }, outHandle: { x: 120, y: 180 } },
            { id: "n1", x: 250, y: 450, type: "corner", isSelected: false },
            { id: "n2", x: 400, y: 150, type: "corner", isSelected: false },
          ],
        },
        {
          id: "open-2",
          closed: false,
          nodes: [
            { id: "m0", x: 550, y: 350, type: "corner", isSelected: false },
            { id: "m1", x: 550, y: 550, type: "corner", isSelected: false },
          ],
        },
      ];
      let stateActiveId: string | null = null;

      const onPathsChange = vi.fn((next: VectorPath[]) => {
        statePaths = next;
      });
      const onActivePathId = vi.fn((id: string | null) => {
        stateActiveId = id;
      });

      const renderProps = () => (
        <GlyphCanvas
          glyph={glyph}
          laid={laid}
          metrics={metrics}
          tool="pen"
          paths={statePaths}
          activePathId={stateActiveId}
          pencilOnly={false}
          showNodes={true}
          showFill={true}
          showSource={false}
          onPathsChange={onPathsChange}
          onActivePathId={onActivePathId}
          onParams={() => {}}
          onMetrics={() => {}}
        />
      );

      const { container, rerender } = render(renderProps());
      const doRerender = () => rerender(renderProps());
      const canvas = container.querySelector("canvas")!;
      canvas.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 750, height: 750, right: 750, bottom: 750, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

      // 1. Idle hover over open-1's tail (400, 150) displays '/' connect cue and clicking + dragging resumes + pulls outHandle
      const [n2x, n2y] = toScreen(400, 150);
      fireEvent.pointerMove(canvas, { pointerId: 10, pointerType: "mouse", clientX: n2x, clientY: n2y });
      doRerender();
      expect(container.querySelector('[data-testid="pen-cue-connect"]')).toBeTruthy();

      fireEvent.pointerDown(canvas, { pointerId: 10, pointerType: "mouse", button: 0, clientX: n2x, clientY: n2y });
      doRerender();
      expect(stateActiveId).toBe("open-1");

      // Immediate small PC mouse drag (> 2px) pulls smooth curve handles
      fireEvent.pointerMove(canvas, { pointerId: 10, pointerType: "mouse", clientX: n2x + 12, clientY: n2y - 12 });
      doRerender();
      const resumedTail = statePaths.find((p) => p.id === "open-1")!.nodes[2]!;
      expect(resumedTail.type).toBe("smooth");
      expect(resumedTail.outHandle).toBeDefined();
      expect(resumedTail.inHandle).toBeDefined();
      fireEvent.pointerUp(canvas, { pointerId: 10, pointerType: "mouse", clientX: n2x + 12, clientY: n2y - 12 });
      doRerender();

      // 2. While active on open-1, click open-2's tail (550, 550) -> reverses open-2 and welds both paths into 1!
      const [m1x, m1y] = toScreen(550, 550);
      fireEvent.pointerMove(canvas, { pointerId: 11, pointerType: "mouse", clientX: m1x, clientY: m1y });
      doRerender();
      expect(container.querySelector('[data-testid="pen-cue-connect"]')).toBeTruthy();

      fireEvent.pointerDown(canvas, { pointerId: 11, pointerType: "mouse", button: 0, clientX: m1x, clientY: m1y });
      doRerender();
      fireEvent.pointerUp(canvas, { pointerId: 11, pointerType: "mouse", clientX: m1x, clientY: m1y });
      doRerender();
      expect(statePaths.length).toBe(1);
      expect(statePaths[0]!.nodes.map((n) => n.id)).toEqual(["n0", "n1", "n2", "m1", "m0"]);

      // 3. Hover active path's Node 0 (100, 150) -> shows Close cue ('○') and click closes path
      const [n0x, n0y] = toScreen(100, 150);
      fireEvent.pointerMove(canvas, { pointerId: 12, pointerType: "mouse", clientX: n0x, clientY: n0y });
      doRerender();
      expect(container.querySelector('[data-testid="pen-cue-close"]')).toBeTruthy();

      fireEvent.pointerDown(canvas, { pointerId: 12, pointerType: "mouse", button: 0, clientX: n0x, clientY: n0y });
      doRerender();
      fireEvent.pointerUp(canvas, { pointerId: 12, pointerType: "mouse", clientX: n0x, clientY: n0y });
      doRerender();
      expect(statePaths[0]?.closed).toBe(true);
      expect(stateActiveId).toBeNull();

      // 4. Reverse Resume: click head node of a fresh idle open path -> reverses node order + swaps handles
      statePaths = [
        {
          id: "open-rev",
          closed: false,
          nodes: [
            { id: "r0", x: 120, y: 200, type: "smooth", isSelected: false, inHandle: { x: 100, y: 180 }, outHandle: { x: 140, y: 220 } },
            { id: "r1", x: 320, y: 400, type: "corner", isSelected: false },
          ],
        },
      ];
      stateActiveId = null;
      doRerender();

      const [r0x, r0y] = toScreen(120, 200);
      fireEvent.pointerDown(canvas, { pointerId: 13, pointerType: "mouse", button: 0, clientX: r0x, clientY: r0y });
      doRerender();
      fireEvent.pointerUp(canvas, { pointerId: 13, pointerType: "mouse", clientX: r0x, clientY: r0y });
      doRerender();

      expect(stateActiveId).toBe("open-rev");
      expect(statePaths[0]!.nodes.map((n) => n.id)).toEqual(["r1", "r0"]);
      // Handles were swapped on r0 so previous inHandle became outgoing handle
      expect(statePaths[0]!.nodes[1]!.outHandle).toEqual({ x: 100, y: 180 });
      expect(statePaths[0]!.nodes[1]!.inHandle).toEqual({ x: 140, y: 220 });
    } finally {
      getCtxSpy.mockRestore();
      globalThis.ResizeObserver = origRO;
    }
  });

  it("compiles multiple closed paths with penPathsToSvgD and renders independent nonzero opaque paths in VectorPenPad", () => {
    const outer: PenVectorPath = {
      id: "outer",
      closed: true,
      nodes: [
        { id: "o0", point: { x: 100, y: 100 }, type: "corner" },
        { id: "o1", point: { x: 600, y: 100 }, type: "corner" },
        { id: "o2", point: { x: 600, y: 700 }, type: "corner" },
        { id: "o3", point: { x: 100, y: 700 }, type: "corner" },
      ],
    };
    const innerHole: PenVectorPath = {
      id: "inner",
      closed: true,
      nodes: [
        { id: "i0", point: { x: 250, y: 250 }, type: "corner" },
        { id: "i1", point: { x: 450, y: 250 }, type: "corner" },
        { id: "i2", point: { x: 450, y: 550 }, type: "corner" },
        { id: "i3", point: { x: 250, y: 550 }, type: "corner" },
      ],
    };

    const compoundD = penPathsToSvgD([outer, innerHole]);
    expect(compoundD).toBe("M100 100L600 100L600 700L100 700ZM250 250L450 250L450 550L250 550Z");
    expect(compoundD.match(/M/g)).toHaveLength(2);
    expect(compoundD.match(/Z/g)).toHaveLength(2);

    const origRO = globalThis.ResizeObserver;
    const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn(),
        roundRect: vi.fn(),
        setLineDash: vi.fn(),
        measureText: vi.fn(() => ({ width: 48 })),
        arc: vi.fn(),
        fillText: vi.fn(),
      } as unknown as RenderingContext;
    });
    globalThis.ResizeObserver = class {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb([{ target, contentRect: { width: 600, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      const { container } = render(
        <VectorPenPad
          initialContours={[
            {
              start: [100, 100],
              segs: [
                { t: "L", p: [600, 100] },
                { t: "L", p: [600, 700] },
                { t: "L", p: [100, 700] },
                { t: "L", p: [100, 100] },
              ],
            },
            {
              start: [250, 250],
              segs: [
                { t: "L", p: [450, 250] },
                { t: "L", p: [450, 550] },
                { t: "L", p: [250, 550] },
                { t: "L", p: [250, 250] },
              ],
            },
          ]}
          metrics={{ ...DEFAULT_METRICS }}
          ghost="O"
          onContoursChange={() => {}}
        />,
      );

      const filledPaths = container.querySelectorAll('svg path[data-testid="pen-filled-path"]');
      expect(filledPaths).toHaveLength(2);
      for (const pathEl of filledPaths) {
        expect(pathEl.getAttribute("fill-rule")).toBe("nonzero");
        expect(pathEl.getAttribute("opacity")).toBe("1");
        expect(pathEl.getAttribute("class")).toContain("fill-foreground");
        expect(pathEl.getAttribute("class")).not.toContain("fill-foreground/");
        expect(pathEl.getAttribute("d")?.match(/Z/g)).toHaveLength(1);
      }
    } finally {
      getCtxSpy.mockRestore();
      globalThis.ResizeObserver = origRO;
    }
  });
});

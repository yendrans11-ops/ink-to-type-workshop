import { describe, expect, it } from "vitest";
import { signedArea } from "../contours";
import {
  createInitialPenState,
  DEFAULT_VECTOR_STYLE,
  hitTestPenPaths,
  hitTestPenSelection,
  penDragMove,
  penFinishOpenPath,
  penPointerDown,
  penPointerUp,
  penSetStyle,
  vectorPathsToContours,
  vectorPenPathsToContours,
} from "../vectorPenEngine";

describe("Independent stroke layering & manual-only Pathfinder", () => {
  it("keeps crossing strokes completely independent with no auto-welding or intersection splitting", () => {
    let st = createInitialPenState();

    // Path 1: Vertical stem from (300, 100) to (300, 700)
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Path 2: Horizontal crossbar from (200, 400) to (400, 400) crossing Path 1
    st = penPointerDown(st, { x: 200, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 400, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    expect(st.paths).toHaveLength(2);
    expect(st.paths[0]!.nodes).toHaveLength(2);
    expect(st.paths[1]!.nodes).toHaveLength(2);
    expect(st.paths[0]!.id).not.toBe(st.paths[1]!.id);
  });

  it("never welds to or resumes another open path when drawing at or across its endpoints", () => {
    let st = createInitialPenState();

    // Finish Path 1: (300, 100) -> (300, 700)
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Start Path 2 directly on top of Path 1's endpoint (300, 100) and end on (300, 700)
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 450, y: 200 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    expect(st.paths).toHaveLength(2);
    expect(st.paths[0]!.nodes).toHaveLength(2);
    expect(st.paths[1]!.nodes).toHaveLength(3);
  });

  it("selects topmost overlapping stroke via top-to-bottom hit testing and translates only that stroke", () => {
    let st = createInitialPenState();

    // Path 1 (bottom): vertical stem (300, 100) -> (300, 700)
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Path 2 (top): horizontal bar (200, 400) -> (400, 400)
    st = penPointerDown(st, { x: 200, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 400, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Clicking the crossing intersection (300, 400) selects Path 2 (topmost)
    const crossHit = hitTestPenSelection(st.paths, { x: 300, y: 400 }, 12);
    expect(crossHit?.pathId).toBe(st.paths[1]!.id);

    // Clicking vertical stem above the crossing hits Path 1
    const stemHit = hitTestPenSelection(st.paths, { x: 300, y: 200 }, 12);
    expect(stemHit?.pathId).toBe(st.paths[0]!.id);

    // Select Path 2 with Selection Tool (V) and translate vertically by dy = -50
    st = { ...st, tool: "select" };
    st = penPointerDown(st, { x: 300, y: 400 }, 15);
    expect(st.selectedNodeIds).toEqual(st.paths[1]!.nodes.map((n) => n.id));

    st = penDragMove(st, { x: 300, y: 350 }, { delta: { x: 0, y: -50 } });
    st = penPointerUp(st);

    // Path 2 moved to Y = 350 while Path 1 remained stationary at X = 300, Y = 100..700
    expect(st.paths[1]!.nodes[0]!.point).toEqual({ x: 200, y: 350 });
    expect(st.paths[1]!.nodes[1]!.point).toEqual({ x: 400, y: 350 });
    expect(st.paths[0]!.nodes[0]!.point).toEqual({ x: 300, y: 100 });
    expect(st.paths[0]!.nodes[1]!.point).toEqual({ x: 300, y: 700 });
  });

  it("hitTestPenPaths hits the topmost path first when nodes overlap for Direct Select (A)", () => {
    let st = createInitialPenState();
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    st = penPointerDown(st, { x: 300, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 500, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    expect(st.paths).toHaveLength(2);
    const hit = hitTestPenPaths(st.paths, { x: 300, y: 400 }, 15, { includeAllHandles: true });
    expect(hit?.pathId).toBe(st.paths[1]!.id);
  });

  it("applies style edits only to selected path, and edits activeStyle only when nothing is selected", () => {
    let st = createInitialPenState();

    // Draw Path 1
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Draw Path 2
    st = penPointerDown(st, { x: 200, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 400, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Select only Path 2 and restyle it
    st = { ...st, tool: "select" };
    st = penPointerDown(st, { x: 300, y: 400 }, 15);
    st = penPointerUp(st);
    st = penSetStyle(st, { strokeWidth: 84, cap: "slab" });

    expect(st.paths[1]!.style?.strokeWidth).toBe(84);
    expect(st.paths[1]!.style?.cap).toBe("slab");
    expect(st.paths[0]!.style?.strokeWidth).toBe(DEFAULT_VECTOR_STYLE.strokeWidth);
    expect(st.paths[0]!.style?.cap).toBe(DEFAULT_VECTOR_STYLE.cap);
    expect(st.activeStyle.strokeWidth).toBe(DEFAULT_VECTOR_STYLE.strokeWidth);
    expect(st.activeStyle.cap).toBe(DEFAULT_VECTOR_STYLE.cap);

    // Deselect and adjust activeStyle for the next stroke
    st = penPointerDown(st, { x: 800, y: 800 }, 15);
    st = penPointerUp(st);
    expect(st.selectedNodeIds).toEqual([]);
    st = penSetStyle(st, { strokeWidth: 24, cap: "round" });
    expect(st.activeStyle.strokeWidth).toBe(24);
    expect(st.activeStyle.cap).toBe("round");
    expect(st.paths[1]!.style?.strokeWidth).toBe(84);
  });

  it("exports overlapping strokes as distinct contours without auto-uniting", () => {
    let st = createInitialPenState();

    // Path 1: Vertical stem
    st = penPointerDown(st, { x: 300, y: 100 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 300, y: 700 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    // Path 2: Crossing horizontal bar
    st = penPointerDown(st, { x: 200, y: 400 }, 15);
    st = penPointerUp(st);
    st = penPointerDown(st, { x: 400, y: 400 }, 15);
    st = penPointerUp(st);
    st = penFinishOpenPath(st);

    const spineContours = vectorPathsToContours(st.paths);
    expect(spineContours).toHaveLength(2);

    const exportContours = vectorPenPathsToContours(st.paths);
    expect(exportContours).toHaveLength(2);
    expect(Math.abs(signedArea(exportContours[0]!))).toBeGreaterThan(1000);
    expect(Math.abs(signedArea(exportContours[1]!))).toBeGreaterThan(1000);
  });
});

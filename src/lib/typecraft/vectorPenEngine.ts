// Isolated Production Vector Pen Engine: unbroken multi-node paths, two-tier undo, Affinity/Illustrator modifiers, and TypeCraft Contour export.
import { type Contour, type P, type Seg } from "./contours";
import { applyPathfinder, type PathfinderOp } from "./pathfinder";
import { simplifyVectorPaths, type SimplifyResult } from "./simplify";
import type { VectorPath as EditorVectorPath } from "./vectorEditor";

export type PointType = "corner" | "smooth" | "symmetric";

export interface VectorPoint {
  x: number; // Font units
  y: number;
}

export interface VectorNode {
  id: string;
  point: VectorPoint;
  inHandle?: VectorPoint;  // Absolute font units
  outHandle?: VectorPoint; // Absolute font units
  type: PointType;
}

export interface VectorPath {
  id: string;
  nodes: VectorNode[];
  closed: boolean;
}

export type PenActiveTool = "pen" | "select" | "direct-select" | "smooth";

export interface PenToolState {
  tool: PenActiveTool;
  paths: VectorPath[];
  activePathId: string | null;     // ID of path currently being drawn
  activeNodeId: string | null;     // Node currently being dragged/edited
  selectedNodeIds: string[];
  draggingHandle: "in" | "out" | null;
  hoverPos: VectorPoint | null;    // For live rubber-band preview
  isAltHeld: boolean;              // Alt key or iPad 1-finger modifier
  isShiftHeld: boolean;            // Constrain angles to 45°/90°
  isCmdHeld: boolean;              // Temporary direct selection
  isSpaceHeld: boolean;            // Canvas pan
  undoStack: VectorPath[][];       // Snapshot history for completed paths
  redoStack: VectorPath[][];
  activeNodeRedo: { pathId: string; nodes: VectorNode[] } | null;
}

export type PenHit =
  | { kind: "inHandle" | "outHandle"; pathId: string; nodeId: string; dist: number }
  | { kind: "node"; pathId: string; nodeId: string; dist: number };

let penIdSeq = 0;
const nextId = (prefix: string) => `${prefix}-${(++penIdSeq).toString(36)}`;
const EPS = 1e-4;

export function clonePaths(paths: VectorPath[]): VectorPath[] {
  return paths.map((p) => ({
    id: p.id,
    closed: p.closed,
    nodes: p.nodes.map((n) => ({
      id: n.id,
      point: { x: n.point.x, y: n.point.y },
      ...(n.inHandle ? { inHandle: { x: n.inHandle.x, y: n.inHandle.y } } : {}),
      ...(n.outHandle ? { outHandle: { x: n.outHandle.x, y: n.outHandle.y } } : {}),
      type: n.type,
    })),
  }));
}

export function createInitialPenState(paths: VectorPath[] = []): PenToolState {
  return {
    tool: "pen",
    paths: clonePaths(paths),
    activePathId: null,
    activeNodeId: null,
    selectedNodeIds: [],
    draggingHandle: null,
    hoverPos: null,
    isAltHeld: false,
    isShiftHeld: false,
    isCmdHeld: false,
    isSpaceHeld: false,
    undoStack: [],
    redoStack: [],
    activeNodeRedo: null,
  };
}

export function distPt(a: VectorPoint, b: VectorPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function mirrorPoint(anchor: VectorPoint, handle: VectorPoint): VectorPoint {
  return {
    x: 2 * anchor.x - handle.x,
    y: 2 * anchor.y - handle.y,
  };
}

/** Snaps `target` relative to `origin` cleanly to 45° increments (0°, 45°, 90°, 135°, 180°, ...). */
export function snapAngle45(origin: VectorPoint, target: VectorPoint): VectorPoint {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const r = Math.hypot(dx, dy);
  if (r < EPS) return target;
  const step = Math.PI / 4;
  const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: origin.x + Math.cos(ang) * r,
    y: origin.y + Math.sin(ang) * r,
  };
}

export function hitTestPenPaths(
  paths: VectorPath[],
  pt: VectorPoint,
  tolerance: number,
  opts: { activePathId?: string | null; selectedNodeIds?: string[]; includeAllHandles?: boolean } = {},
): PenHit | null {
  const sel = new Set(opts.selectedNodeIds ?? []);
  let bestHandle: PenHit | null = null;
  let bestNode: PenHit | null = null;

  for (const path of paths) {
    const isActivePath = Boolean(opts.activePathId && path.id === opts.activePathId);
    for (const node of path.nodes) {
      const nd = distPt(pt, node.point);
      if (nd <= tolerance && (!bestNode || nd < bestNode.dist)) {
        bestNode = { kind: "node", pathId: path.id, nodeId: node.id, dist: nd };
      }
      if (opts.includeAllHandles || isActivePath || sel.has(node.id)) {
        if (node.inHandle) {
          const d = distPt(pt, node.inHandle);
          if (d <= tolerance && (!bestHandle || d < bestHandle.dist)) {
            bestHandle = { kind: "inHandle", pathId: path.id, nodeId: node.id, dist: d };
          }
        }
        if (node.outHandle) {
          const d = distPt(pt, node.outHandle);
          if (d <= tolerance && (!bestHandle || d < bestHandle.dist)) {
            bestHandle = { kind: "outHandle", pathId: path.id, nodeId: node.id, dist: d };
          }
        }
      }
    }
  }
  return bestHandle ?? bestNode;
}

function pushUndoSnapshot(state: PenToolState, snapshot: VectorPath[]): PenToolState {
  return {
    ...state,
    undoStack: [...state.undoStack.slice(-59), clonePaths(snapshot)],
    redoStack: [],
  };
}

/**
 * Phase A & Phase B Pointer Down handler.
 * Never fragments paths: activePathId stays open across stylus lifts until closed on Node 0 or explicit Finish.
 */
export function penPointerDown(
  state: PenToolState,
  pt: VectorPoint,
  tolerance: number,
): PenToolState {
  const activePath = state.activePathId
    ? state.paths.find((p) => p.id === state.activePathId && !p.closed) ?? null
    : null;

  // Direct Selection OR temporary Cmd/Ctrl Direct Selection (selects individual node or Bézier handle)
  if (state.tool === "direct-select" || state.isCmdHeld) {
    const hit = hitTestPenPaths(state.paths, pt, tolerance, {
      activePathId: state.activePathId,
      selectedNodeIds: state.selectedNodeIds,
      includeAllHandles: true,
    });
    if (hit) {
      if (hit.kind === "inHandle" || hit.kind === "outHandle") {
        return {
          ...state,
          activeNodeId: hit.nodeId,
          selectedNodeIds: [hit.nodeId],
          draggingHandle: hit.kind === "inHandle" ? "in" : "out",
        };
      }
      return {
        ...state,
        activeNodeId: hit.nodeId,
        selectedNodeIds: state.selectedNodeIds.includes(hit.nodeId) && state.selectedNodeIds.length > 1 ? state.selectedNodeIds : [hit.nodeId],
        draggingHandle: null,
      };
    }
    return state.tool === "direct-select" ? { ...state, activeNodeId: null, selectedNodeIds: [], draggingHandle: null } : state;
  }

  // Whole-Path Selection Tool (V): selects all nodes of the hit path (TransformBox & whole-shape translation)
  if (state.tool === "select") {
    const hit = hitTestPenPaths(state.paths, pt, tolerance * 1.15, {
      activePathId: state.activePathId,
      selectedNodeIds: state.selectedNodeIds,
      includeAllHandles: false,
    });
    if (hit) {
      const targetPath = state.paths.find((p) => p.id === hit.pathId);
      const pathNodeIds = targetPath ? targetPath.nodes.map((n) => n.id) : [hit.nodeId];
      const keepExisting =
        targetPath &&
        targetPath.nodes.every((n) => state.selectedNodeIds.includes(n.id));
      const nextSelected = keepExisting
        ? state.selectedNodeIds
        : state.isShiftHeld
          ? Array.from(new Set([...state.selectedNodeIds, ...pathNodeIds]))
          : pathNodeIds;
      return {
        ...state,
        activeNodeId: hit.nodeId,
        selectedNodeIds: nextSelected,
        draggingHandle: null,
      };
    }
    return { ...state, activeNodeId: null, selectedNodeIds: [], draggingHandle: null };
  }

  // Phase B: An open path is actively being drawn
  if (activePath) {
    // 1. Check click on Node 0 to close shape
    if (activePath.nodes.length >= 2) {
      const startNode = activePath.nodes[0]!;
      if (distPt(pt, startNode.point) <= tolerance) {
        const snapshotBeforeClose = state.paths.filter((p) => p.id !== activePath.id);
        const closedPaths = state.paths.map((p) =>
          p.id === activePath.id ? { ...p, closed: true } : p,
        );
        return pushUndoSnapshot(
          {
            ...state,
            paths: closedPaths,
            activePathId: null,
            activeNodeId: startNode.id,
            selectedNodeIds: [startNode.id],
            draggingHandle: "out",
            hoverPos: null,
            activeNodeRedo: null,
          },
          snapshotBeforeClose,
        );
      }
    }

    // 1b. Join / weld when clicking start or end of another open path
    for (const other of state.paths) {
      if (other.id === activePath.id || other.closed || other.nodes.length === 0) continue;
      const otherFirst = other.nodes[0]!;
      const otherLast = other.nodes[other.nodes.length - 1]!;
      if (distPt(pt, otherFirst.point) <= tolerance) {
        const mergedNodes = [...activePath.nodes, ...other.nodes];
        const nextPaths = state.paths
          .filter((p) => p.id !== other.id)
          .map((p) => (p.id === activePath.id ? { ...p, nodes: mergedNodes } : p));
        return {
          ...state,
          paths: nextPaths,
          activeNodeId: null,
          selectedNodeIds: [],
          draggingHandle: null,
          activeNodeRedo: null,
        };
      }
      if (distPt(pt, otherLast.point) <= tolerance) {
        const reversedOther: VectorNode[] = [...other.nodes].reverse().map((n) => {
          const { inHandle: prevIn, outHandle: prevOut, ...rest } = n;
          return {
            ...rest,
            ...(prevOut ? { inHandle: prevOut } : {}),
            ...(prevIn ? { outHandle: prevIn } : {}),
          };
        });
        const mergedNodes = [...activePath.nodes, ...reversedOther];
        const nextPaths = state.paths
          .filter((p) => p.id !== other.id)
          .map((p) => (p.id === activePath.id ? { ...p, nodes: mergedNodes } : p));
        return {
          ...state,
          paths: nextPaths,
          activeNodeId: null,
          selectedNodeIds: [],
          draggingHandle: null,
          activeNodeRedo: null,
        };
      }
    }

    // 2. If Alt held, allow grabbing/breaking an existing handle or toggling a node
    if (state.isAltHeld) {
      const hit = hitTestPenPaths(state.paths, pt, tolerance, {
        activePathId: activePath.id,
        selectedNodeIds: state.selectedNodeIds,
        includeAllHandles: true,
      });
      if (hit) {
        if (hit.kind === "inHandle" || hit.kind === "outHandle") {
          return {
            ...state,
            activeNodeId: hit.nodeId,
            selectedNodeIds: [hit.nodeId],
            draggingHandle: hit.kind === "inHandle" ? "in" : "out",
          };
        }
        return {
          ...state,
          activeNodeId: hit.nodeId,
          selectedNodeIds: [hit.nodeId],
          draggingHandle: "out",
        };
      }
    }

    // 3. Append Node n+1 onto the active path
    const prevNode = activePath.nodes[activePath.nodes.length - 1];
    const placedPt = state.isShiftHeld && prevNode ? snapAngle45(prevNode.point, pt) : pt;
    const newNode: VectorNode = {
      id: nextId("vn"),
      point: placedPt,
      type: "corner",
    };
    const nextPaths = state.paths.map((p) =>
      p.id === activePath.id ? { ...p, nodes: [...p.nodes, newNode] } : p,
    );
    return {
      ...state,
      paths: nextPaths,
      activePathId: activePath.id,
      activeNodeId: newNode.id,
      selectedNodeIds: [newNode.id],
      draggingHandle: "out",
      activeNodeRedo: null,
    };
  }

  // Phase A: Idle (no active path)
  // If Alt is held and user clicks an existing handle/node, allow direct breaking/converting
  if (state.isAltHeld) {
    const hit = hitTestPenPaths(state.paths, pt, tolerance, { includeAllHandles: true });
    if (hit) {
      return {
        ...state,
        activeNodeId: hit.nodeId,
        selectedNodeIds: [hit.nodeId],
        draggingHandle: hit.kind === "inHandle" ? "in" : "out",
      };
    }
  }

  // Resume extending an existing open path endpoint if tapped
  for (const p of state.paths) {
    if (p.closed || p.nodes.length === 0) continue;
    const last = p.nodes[p.nodes.length - 1]!;
    if (distPt(pt, last.point) <= tolerance) {
      return {
        ...state,
        activePathId: p.id,
        activeNodeId: last.id,
        selectedNodeIds: [last.id],
        draggingHandle: "out",
        activeNodeRedo: null,
      };
    }
    if (p.nodes.length >= 2) {
      const first = p.nodes[0]!;
      if (distPt(pt, first.point) <= tolerance) {
        const reversedNodes: VectorNode[] = [...p.nodes].reverse().map((n) => {
          const { inHandle: prevIn, outHandle: prevOut, ...rest } = n;
          return {
            ...rest,
            ...(prevOut ? { inHandle: prevOut } : {}),
            ...(prevIn ? { outHandle: prevIn } : {}),
          };
        });
        const nextPaths = state.paths.map((cp) => (cp.id === p.id ? { ...cp, nodes: reversedNodes } : cp));
        return {
          ...state,
          paths: nextPaths,
          activePathId: p.id,
          activeNodeId: first.id,
          selectedNodeIds: [first.id],
          draggingHandle: "out",
          activeNodeRedo: null,
        };
      }
    }
  }

  // Create brand-new VectorPath with Node 0 and enter Phase B
  const firstNode: VectorNode = {
    id: nextId("vn"),
    point: pt,
    type: "corner",
  };
  const newPath: VectorPath = {
    id: nextId("vp"),
    nodes: [firstNode],
    closed: false,
  };
  return {
    ...state,
    paths: [...state.paths, newPath],
    activePathId: newPath.id,
    activeNodeId: firstNode.id,
    selectedNodeIds: [firstNode.id],
    draggingHandle: "out",
    activeNodeRedo: null,
  };
}

/**
 * Updates handles or translates selected nodes while pointer is down.
 * Pass `breakCusp = true` when Alt/1-finger modifier is held (or was engaged during this handle pull).
 */
export function penDragMove(
  state: PenToolState,
  pt: VectorPoint,
  opts: { delta?: VectorPoint; breakCusp?: boolean } = {},
): PenToolState {
  if (!state.activeNodeId) return state;

  // Handle pulling / bending
  if (state.draggingHandle) {
    const breakMode = Boolean(opts.breakCusp || state.isAltHeld);
    const nextPaths = state.paths.map((path) => {
      if (!path.nodes.some((n) => n.id === state.activeNodeId)) return path;
      return {
        ...path,
        nodes: path.nodes.map((node) => {
          if (node.id !== state.activeNodeId) return node;
          const snapped = state.isShiftHeld ? snapAngle45(node.point, pt) : pt;
          if (breakMode) {
            return {
              ...node,
              type: "corner" as const,
              ...(state.draggingHandle === "out" ? { outHandle: snapped } : { inHandle: snapped }),
            };
          }
          const mirrored = mirrorPoint(node.point, snapped);
          return {
            ...node,
            type: "smooth" as const,
            ...(state.draggingHandle === "out"
              ? { outHandle: snapped, inHandle: mirrored }
              : { inHandle: snapped, outHandle: mirrored }),
          };
        }),
      };
    });
    return { ...state, paths: nextPaths };
  }

  // Translating node(s) in Selection / Direct Selection / Cmd Direct Select mode
  if ((state.tool === "select" || state.tool === "direct-select" || state.isCmdHeld) && opts.delta) {
    const dx = opts.delta.x;
    const dy = opts.delta.y;
    const sel = new Set(state.selectedNodeIds.length ? state.selectedNodeIds : [state.activeNodeId]);
    const nextPaths = state.paths.map((path) => ({
      ...path,
      nodes: path.nodes.map((node) => {
        if (!sel.has(node.id)) return node;
        return {
          ...node,
          point: { x: node.point.x + dx, y: node.point.y + dy },
          ...(node.inHandle ? { inHandle: { x: node.inHandle.x + dx, y: node.inHandle.y + dy } } : {}),
          ...(node.outHandle ? { outHandle: { x: node.outHandle.x + dx, y: node.outHandle.y + dy } } : {}),
        };
      }),
    }));
    return { ...state, paths: nextPaths };
  }

  return state;
}

/**
 * Stylus / Pointer Up handler.
 * CRITICAL: Never closes or clears `activePathId` when lifting stylus — path stays alive!
 */
export function penPointerUp(state: PenToolState, opts: { didAltTapNode?: boolean } = {}): PenToolState {
  if (opts.didAltTapNode && state.activeNodeId) {
    // Alt + click without drag toggles smooth <-> corner (collapses handles when smooth)
    const toggledPaths = state.paths.map((path) => ({
      ...path,
      nodes: path.nodes.map((node) => {
        if (node.id !== state.activeNodeId) return node;
        if (node.inHandle || node.outHandle || node.type !== "corner") {
          const { inHandle: _i, outHandle: _o, ...rest } = node;
          return { ...rest, type: "corner" as const };
        }
        return node;
      }),
    }));
    return {
      ...state,
      paths: toggledPaths,
      activeNodeId: null,
      draggingHandle: null,
    };
  }

  return {
    ...state,
    activeNodeId: null,
    draggingHandle: null,
  };
}

export function penHoverMove(state: PenToolState, pt: VectorPoint | null): PenToolState {
  if (!pt) return state.hoverPos === null ? state : { ...state, hoverPos: null };
  const activePath = state.activePathId ? state.paths.find((p) => p.id === state.activePathId && !p.closed) : null;
  const lastNode = activePath?.nodes[activePath.nodes.length - 1];
  const nextHover = state.isShiftHeld && lastNode ? snapAngle45(lastNode.point, pt) : pt;
  return { ...state, hoverPos: nextHover };
}

/** Finishes an open active path cleanly (`closed: false`) and saves undo snapshot to Tier 2. */
export function penFinishOpenPath(state: PenToolState): PenToolState {
  if (!state.activePathId) return state;
  const activePath = state.paths.find((p) => p.id === state.activePathId);
  if (!activePath || activePath.nodes.length < 2) {
    return {
      ...state,
      paths: state.paths.filter((p) => p.id !== state.activePathId),
      activePathId: null,
      activeNodeId: null,
      draggingHandle: null,
      hoverPos: null,
      activeNodeRedo: null,
    };
  }
  const snapshotBeforeFinish = state.paths.filter((p) => p.id !== state.activePathId);
  return pushUndoSnapshot(
    {
      ...state,
      activePathId: null,
      activeNodeId: null,
      draggingHandle: null,
      hoverPos: null,
      activeNodeRedo: null,
    },
    snapshotBeforeFinish,
  );
}

/** Two-tier granular undo: pops last node during active drawing; reverts completed paths when idle. */
export function executeUndo(state: PenToolState): PenToolState {
  // Tier 1: Actively drawing an open path -> remove ONLY the latest node
  if (state.activePathId) {
    const activePath = state.paths.find((p) => p.id === state.activePathId);
    if (activePath) {
      const popped = activePath.nodes[activePath.nodes.length - 1];
      const nextNodeRedo = popped
        ? {
            pathId: activePath.id,
            nodes:
              state.activeNodeRedo?.pathId === activePath.id
                ? [...state.activeNodeRedo.nodes, popped]
                : [popped],
          }
        : state.activeNodeRedo;

      if (activePath.nodes.length > 1) {
        const updatedNodes = activePath.nodes.slice(0, -1);
        const updatedPaths = state.paths.map((p) =>
          p.id === state.activePathId ? { ...p, nodes: updatedNodes } : p,
        );
        return {
          ...state,
          paths: updatedPaths,
          activeNodeId: updatedNodes[updatedNodes.length - 1]!.id,
          selectedNodeIds: [updatedNodes[updatedNodes.length - 1]!.id],
          draggingHandle: null,
          hoverPos: state.hoverPos,
          activeNodeRedo: nextNodeRedo,
        };
      }

      // Only 1 node placed -> clear the stub path and return to Idle
      return {
        ...state,
        paths: state.paths.filter((p) => p.id !== state.activePathId),
        activePathId: null,
        activeNodeId: null,
        selectedNodeIds: [],
        draggingHandle: null,
        activeNodeRedo: nextNodeRedo,
      };
    }
  }

  // Tier 2: Idle -> revert completed path history snapshot
  if (state.undoStack.length > 0) {
    const previousSnapshot = state.undoStack[state.undoStack.length - 1]!;
    return {
      ...state,
      paths: clonePaths(previousSnapshot),
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack, clonePaths(state.paths)],
      activePathId: null,
      activeNodeId: null,
      selectedNodeIds: [],
      draggingHandle: null,
      activeNodeRedo: null,
    };
  }

  return state;
}

/** Restores an undone node (Tier 1) or completed path snapshot (Tier 2). */
export function executeRedo(state: PenToolState): PenToolState {
  if (state.activeNodeRedo && state.activeNodeRedo.nodes.length > 0) {
    const redoNode = state.activeNodeRedo.nodes[state.activeNodeRedo.nodes.length - 1]!;
    const remainingNodes = state.activeNodeRedo.nodes.slice(0, -1);
    const targetId = state.activeNodeRedo.pathId;
    const existing = state.paths.find((p) => p.id === targetId);
    const nextPaths = existing
      ? state.paths.map((p) => (p.id === targetId ? { ...p, nodes: [...p.nodes, redoNode] } : p))
      : [...state.paths, { id: targetId, nodes: [redoNode], closed: false }];
    return {
      ...state,
      paths: nextPaths,
      activePathId: targetId,
      activeNodeId: redoNode.id,
      selectedNodeIds: [redoNode.id],
      activeNodeRedo: remainingNodes.length ? { pathId: targetId, nodes: remainingNodes } : null,
    };
  }

  if (state.redoStack.length > 0) {
    const nextSnapshot = state.redoStack[state.redoStack.length - 1]!;
    return {
      ...state,
      paths: clonePaths(nextSnapshot),
      undoStack: [...state.undoStack, clonePaths(state.paths)],
      redoStack: state.redoStack.slice(0, -1),
      activePathId: null,
      activeNodeId: null,
      selectedNodeIds: [],
    };
  }

  return state;
}

/** Converts isolated Pen paths into TypeCraft's `Contour[]` format (`{ start, segs }`) for live preview and OTF export. */
export function vectorPathsToContours(paths: VectorPath[], opts: { includeOpen?: boolean } = { includeOpen: true }): Contour[] {
  const out: Contour[] = [];
  for (const path of paths) {
    const nodes = path.nodes;
    if (nodes.length < 2) continue;
    if (!path.closed && !opts.includeOpen) continue;

    const segs: Seg[] = [];
    for (let i = 0; i < nodes.length - 1; i++) {
      const curr = nodes[i]!;
      const next = nodes[i + 1]!;
      if (curr.outHandle || next.inHandle) {
        segs.push({
          t: "C",
          c1: curr.outHandle ? [curr.outHandle.x, curr.outHandle.y] : [curr.point.x, curr.point.y],
          c2: next.inHandle ? [next.inHandle.x, next.inHandle.y] : [next.point.x, next.point.y],
          p: [next.point.x, next.point.y],
        });
      } else {
        segs.push({ t: "L", p: [next.point.x, next.point.y] });
      }
    }

    if (path.closed && nodes.length > 2) {
      const last = nodes[nodes.length - 1]!;
      const first = nodes[0]!;
      if (last.outHandle || first.inHandle) {
        segs.push({
          t: "C",
          c1: last.outHandle ? [last.outHandle.x, last.outHandle.y] : [last.point.x, last.point.y],
          c2: first.inHandle ? [first.inHandle.x, first.inHandle.y] : [first.point.x, first.point.y],
          p: [first.point.x, first.point.y],
        });
      } else {
        segs.push({ t: "L", p: [first.point.x, first.point.y] });
      }
    }

    const start = nodes[0]!;
    out.push({ start: [start.point.x, start.point.y], segs });
  }
  return out;
}

/** Rehydrates TypeCraft `Contour[]` into editable closed `VectorPath[]` when opening an existing glyph. */
export function contoursToVectorPenPaths(contours: Contour[]): VectorPath[] {
  return contours
    .filter((c) => c.segs.length > 0)
    .map((c) => {
      const segs = [...c.segs];
      const last = segs[segs.length - 1]!;
      const closesToStart = Math.hypot(last.p[0] - c.start[0], last.p[1] - c.start[1]) <= 1e-3;
      if (!closesToStart) segs.push({ t: "L", p: c.start });

      const n = segs.length;
      const pts: P[] = [c.start, ...segs.slice(0, n - 1).map((s) => s.p)];
      const inH: (VectorPoint | undefined)[] = new Array(n).fill(undefined);
      const outH: (VectorPoint | undefined)[] = new Array(n).fill(undefined);
      for (let i = 0; i < n; i++) {
        const s = segs[i]!;
        if (s.t === "C") {
          const nextIdx = (i + 1) % n;
          outH[i] = { x: s.c1[0], y: s.c1[1] };
          inH[nextIdx] = { x: s.c2[0], y: s.c2[1] };
        }
      }

      const nodes: VectorNode[] = pts.map(([x, y], i) => {
        const inHandle = inH[i];
        const outHandle = outH[i];
        let type: PointType = "corner";
        if (inHandle && outHandle) {
          const inLen = Math.hypot(inHandle.x - x, inHandle.y - y);
          const outLen = Math.hypot(outHandle.x - x, outHandle.y - y);
          if (inLen > EPS && outLen > EPS) {
            const dot = ((inHandle.x - x) * (outHandle.x - x) + (inHandle.y - y) * (outHandle.y - y)) / (inLen * outLen);
            if (dot <= -0.995) type = Math.abs(inLen - outLen) <= 1.5 ? "symmetric" : "smooth";
          }
        }
        return {
          id: nextId("vn"),
          point: { x, y },
          ...(inHandle ? { inHandle } : {}),
          ...(outHandle ? { outHandle } : {}),
          type,
        };
      });

      return { id: nextId("vp"), nodes, closed: true };
    });
}

/** Generates SVG path `d` strings (supporting open paths cleanly during live Pen authoring). */
export function penPathsToSvgD(paths: VectorPath[], map: (pt: VectorPoint) => P = (pt) => [pt.x, pt.y]): string {
  const fmt = (pt: VectorPoint) => {
    const [x, y] = map(pt);
    return `${+x.toFixed(2)} ${+y.toFixed(2)}`;
  };
  return paths
    .filter((p) => p.nodes.length > 0)
    .map((p) => {
      let d = `M${fmt(p.nodes[0]!.point)}`;
      for (let i = 0; i < p.nodes.length - 1; i++) {
        const a = p.nodes[i]!;
        const b = p.nodes[i + 1]!;
        if (a.outHandle || b.inHandle) {
          d += `C${fmt(a.outHandle ?? a.point)} ${fmt(b.inHandle ?? b.point)} ${fmt(b.point)}`;
        } else {
          d += `L${fmt(b.point)}`;
        }
      }
      if (p.closed && p.nodes.length > 2) {
        const last = p.nodes[p.nodes.length - 1]!;
        const first = p.nodes[0]!;
        if (last.outHandle || first.inHandle) {
          d += `C${fmt(last.outHandle ?? last.point)} ${fmt(first.inHandle ?? first.point)} ${fmt(first.point)}Z`;
        } else {
          d += "Z";
        }
      }
      return d;
    })
    .join("");
}

/** Converts isolated Pen engine paths to shared vectorEditor paths for Pathfinder / Simplify / Smooth / TransformBox. */
export function toEditorVectorPaths(paths: VectorPath[], selectedNodeIds: readonly string[] = []): EditorVectorPath[] {
  const sel = new Set(selectedNodeIds);
  return paths.map((p) => ({
    id: p.id,
    closed: p.closed,
    nodes: p.nodes.map((n) => ({
      id: n.id,
      x: n.point.x,
      y: n.point.y,
      type: n.type,
      isSelected: sel.has(n.id),
      ...(n.inHandle ? { inHandle: { x: n.inHandle.x, y: n.inHandle.y } } : {}),
      ...(n.outHandle ? { outHandle: { x: n.outHandle.x, y: n.outHandle.y } } : {}),
    })),
  }));
}

/** Converts shared vectorEditor paths back into isolated Pen engine paths. */
export function fromEditorVectorPaths(paths: EditorVectorPath[]): VectorPath[] {
  return paths.map((p) => ({
    id: p.id,
    closed: p.closed,
    nodes: p.nodes.map((n) => ({
      id: n.id,
      point: { x: n.x, y: n.y },
      type: n.type,
      ...(n.inHandle ? { inHandle: { x: n.inHandle.x, y: n.inHandle.y } } : {}),
      ...(n.outHandle ? { outHandle: { x: n.outHandle.x, y: n.outHandle.y } } : {}),
    })),
  }));
}

/** Applies a Pathfinder Boolean operation (`unite`, `subtract`, `intersect`, `exclude`) inside `/pen` with undo history. */
export function penApplyPathfinder(state: PenToolState, op: PathfinderOp): PenToolState {
  const base = state.activePathId ? penFinishOpenPath(state) : state;
  const editorPaths = toEditorVectorPaths(base.paths, base.selectedNodeIds);
  const nextEditor = applyPathfinder(editorPaths, op);
  if (nextEditor === editorPaths) return base;
  const nextPaths = fromEditorVectorPaths(nextEditor);
  return pushUndoSnapshot(
    {
      ...base,
      paths: nextPaths,
      activePathId: null,
      activeNodeId: null,
      selectedNodeIds: nextPaths.flatMap((p) => p.nodes.map((n) => n.id)),
      draggingHandle: null,
      activeNodeRedo: null,
    },
    base.paths,
  );
}

/** Runs extrema-preserving Douglas-Peucker Simplification inside `/pen` with undo history. */
export function penApplySimplify(
  state: PenToolState,
  tolerance: number,
): { state: PenToolState; result: SimplifyResult } {
  const base = state.activePathId ? penFinishOpenPath(state) : state;
  const editorPaths = toEditorVectorPaths(base.paths, base.selectedNodeIds);
  const result = simplifyVectorPaths(editorPaths, tolerance);
  const nextPaths = fromEditorVectorPaths(result.paths);
  const nextState = pushUndoSnapshot(
    {
      ...base,
      paths: nextPaths,
      activePathId: null,
      activeNodeId: null,
      selectedNodeIds: [],
      draggingHandle: null,
      activeNodeRedo: null,
    },
    base.paths,
  );
  return { state: nextState, result };
}

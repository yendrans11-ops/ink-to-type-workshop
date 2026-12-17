// Isolated Production Vector Pen Engine: unbroken multi-node paths, two-tier undo, Affinity/Illustrator modifiers, and TypeCraft Contour export.
import { cubicAt, reverseContour, signedArea, type Contour, type P, type Seg } from "./contours";
import { applyPathfinder, type PathfinderOp } from "./pathfinder";
import { simplifyVectorPaths, type SimplifyResult } from "./simplify";
import { hitTestSegment, pointInPolygon, type VectorPath as EditorVectorPath } from "./vectorEditor";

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

export type TypographicCap = "sans" | "slab" | "serif" | "round";
export type StrokeJoin = "miter" | "round" | "bevel";

export interface SerifConfig {
  overhangRatio: number; // Width extension as ratio of half-stem (e.g. 0.7 = 70% wider than half-stem)
  depthRatio: number;    // Terminal thickness along tangent as ratio of half-stem (e.g. 0.45)
  bracketRatio: number;  // Distance bracket extends back up the stem (e.g. 1.1)
}

export const DEFAULT_SERIF_CONFIG: SerifConfig = {
  overhangRatio: 0.7,
  depthRatio: 0.45,
  bracketRatio: 1.1,
};

export interface VectorPathStyle {
  fill: boolean;
  stroke: boolean;
  strokeWidth: number;
  cap: TypographicCap;
  serifConfig?: SerifConfig;
  strokeJoin: StrokeJoin;
  miterLimit?: number;
}

export const DEFAULT_VECTOR_STYLE: VectorPathStyle = {
  fill: true,
  stroke: true,
  strokeWidth: 48,
  cap: "sans",
  serifConfig: { ...DEFAULT_SERIF_CONFIG },
  strokeJoin: "miter",
  miterLimit: 4,
};

export interface VectorPath {
  id: string;
  nodes: VectorNode[];
  closed: boolean;
  isCounterHole?: boolean;
  style?: VectorPathStyle;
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
  activeStyle: VectorPathStyle;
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

export function normalizeSerifConfig(c?: Partial<SerifConfig>): SerifConfig {
  const clamp = (v: number | undefined, def: number, min: number, max: number) =>
    v !== undefined && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : def;
  return {
    overhangRatio: clamp(c?.overhangRatio, DEFAULT_SERIF_CONFIG.overhangRatio, 0.2, 1.5),
    depthRatio: clamp(c?.depthRatio, DEFAULT_SERIF_CONFIG.depthRatio, 0.2, 1.0),
    bracketRatio: clamp(c?.bracketRatio, DEFAULT_SERIF_CONFIG.bracketRatio, 0.3, 2.0),
  };
}

export function normalizeVectorStyle(s?: Partial<VectorPathStyle>): VectorPathStyle {
  const rawW = s?.strokeWidth ?? DEFAULT_VECTOR_STYLE.strokeWidth;
  const strokeWidth = Number.isFinite(rawW) ? Math.max(4, Math.min(200, rawW)) : DEFAULT_VECTOR_STYLE.strokeWidth;
  const rawM = s?.miterLimit ?? DEFAULT_VECTOR_STYLE.miterLimit ?? 4;
  const miterLimit = Number.isFinite(rawM) ? Math.max(1, Math.min(20, rawM)) : 4;
  return {
    fill: s?.fill ?? DEFAULT_VECTOR_STYLE.fill,
    stroke: s?.stroke ?? DEFAULT_VECTOR_STYLE.stroke,
    strokeWidth,
    cap: s?.cap ?? DEFAULT_VECTOR_STYLE.cap,
    serifConfig: normalizeSerifConfig(s?.serifConfig),
    strokeJoin: s?.strokeJoin ?? DEFAULT_VECTOR_STYLE.strokeJoin,
    miterLimit,
  };
}

export function clonePaths(paths: VectorPath[]): VectorPath[] {
  return paths.map((p) => ({
    id: p.id,
    closed: p.closed,
    ...(p.isCounterHole ? { isCounterHole: true } : {}),
    ...(p.style ? { style: normalizeVectorStyle(p.style) } : {}),
    nodes: p.nodes.map((n) => ({
      id: n.id,
      point: { x: n.point.x, y: n.point.y },
      ...(n.inHandle ? { inHandle: { x: n.inHandle.x, y: n.inHandle.y } } : {}),
      ...(n.outHandle ? { outHandle: { x: n.outHandle.x, y: n.outHandle.y } } : {}),
      type: n.type,
    })),
  }));
}

export function createInitialPenState(paths: VectorPath[] = [], initialStyle?: Partial<VectorPathStyle>): PenToolState {
  return {
    tool: "pen",
    paths: clonePaths(paths),
    activePathId: null,
    activeNodeId: null,
    selectedNodeIds: [],
    draggingHandle: null,
    hoverPos: null,
    activeStyle: normalizeVectorStyle(initialStyle),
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

  // Reverse stack order (topmost path first) so overlapping elements never reach through to lower paths.
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i]!;
    const isActivePath = Boolean(opts.activePathId && path.id === opts.activePathId);
    let bestHandle: PenHit | null = null;
    let bestNode: PenHit | null = null;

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

    if (bestHandle || bestNode) {
      return bestHandle ?? bestNode;
    }
  }
  return null;
}

/**
 * Top-to-bottom whole-path hit test for the Selection Tool (`V`).
 * Checks anchor nodes, stroked/open curve segments, and closed interiors in reverse stack order.
 */
export function hitTestPenSelection(
  paths: VectorPath[],
  pt: VectorPoint,
  tolerance: number,
): { pathId: string; nodeId: string | null } | null {
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i]!;
    let bestNode: { id: string; dist: number } | null = null;
    for (const node of path.nodes) {
      const nd = distPt(pt, node.point);
      if (nd <= tolerance && (!bestNode || nd < bestNode.dist)) {
        bestNode = { id: node.id, dist: nd };
      }
    }
    if (bestNode) {
      return { pathId: path.id, nodeId: bestNode.id };
    }

    if (path.nodes.length >= 2) {
      const st = normalizeVectorStyle(path.style);
      const segTol = st.stroke ? Math.max(tolerance, st.strokeWidth / 2 + 4) : tolerance;
      const segHit = hitTestSegment(toEditorVectorPaths([path], []), [pt.x, pt.y], segTol);
      if (segHit) {
        return { pathId: path.id, nodeId: path.nodes[0]?.id ?? null };
      }
    }

    if (path.closed && path.nodes.length >= 3) {
      const poly = path.nodes.map((n) => [n.point.x, n.point.y] as P);
      if (pointInPolygon([pt.x, pt.y], poly)) {
        return { pathId: path.id, nodeId: path.nodes[0]?.id ?? null };
      }
    }
  }
  return null;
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

  // Whole-Path Selection Tool (V): selects all nodes of the topmost hit path (TransformBox & whole-shape translation)
  if (state.tool === "select") {
    const hit = hitTestPenSelection(state.paths, pt, tolerance * 1.15);
    if (hit) {
      const targetPath = state.paths.find((p) => p.id === hit.pathId);
      const pathNodeIds = targetPath ? targetPath.nodes.map((n) => n.id) : hit.nodeId ? [hit.nodeId] : [];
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
        activeNodeId: hit.nodeId ?? pathNodeIds[0] ?? null,
        selectedNodeIds: nextSelected,
        draggingHandle: null,
      };
    }
    return { ...state, activeNodeId: null, selectedNodeIds: [], draggingHandle: null };
  }

  // Phase B: An open path is actively being drawn
  if (activePath) {
    // 1. Check click on Node 0 of the active path to close this loop (never weld to other paths)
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

  // Phase A: Idle (no active path) — always starts a new independent VectorPath on tap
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
    style: normalizeVectorStyle(state.activeStyle),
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
      : [...state.paths, { id: targetId, nodes: [redoNode], closed: false, style: normalizeVectorStyle(state.activeStyle) }];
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

export function getTargetPathIds(state: PenToolState): string[] {
  if (state.activePathId) return [state.activePathId];
  if (state.selectedNodeIds.length > 0) {
    const sel = new Set(state.selectedNodeIds);
    return state.paths.filter((p) => p.nodes.some((n) => sel.has(n.id))).map((p) => p.id);
  }
  return [];
}

/** Updates `activeStyle` and applies the style patch to any active or selected paths with undo history. */
export function penSetStyle(
  state: PenToolState,
  patchOrFn: Partial<VectorPathStyle> | ((current: VectorPathStyle) => Partial<VectorPathStyle>),
  pushHistory = true,
): PenToolState {
  const targetIds = getTargetPathIds(state);
  const firstTarget = targetIds.length > 0 ? state.paths.find((p) => p.id === targetIds[0]) : undefined;
  const baseStyle = normalizeVectorStyle(firstTarget?.style ?? state.activeStyle);
  const patch = typeof patchOrFn === "function" ? patchOrFn(baseStyle) : patchOrFn;
  const mergedPatch: Partial<VectorPathStyle> = {
    ...patch,
    ...(patch.serifConfig ? { serifConfig: normalizeSerifConfig({ ...baseStyle.serifConfig, ...patch.serifConfig }) } : {}),
  };
  const nextActiveStyle = normalizeVectorStyle({ ...baseStyle, ...mergedPatch });

  if (targetIds.length === 0) {
    return { ...state, activeStyle: nextActiveStyle };
  }

  const targetSet = new Set(targetIds);
  const nextPaths = state.paths.map((p) => {
    if (!targetSet.has(p.id)) return p;
    const pBase = normalizeVectorStyle(p.style ?? state.activeStyle);
    const merged = normalizeVectorStyle({
      ...pBase,
      ...patch,
      ...(patch.serifConfig ? { serifConfig: normalizeSerifConfig({ ...pBase.serifConfig, ...patch.serifConfig }) } : {}),
    });
    return { ...p, style: merged };
  });

  const nextState: PenToolState = {
    ...state,
    // Modifying selected existing path(s) keeps `activeStyle` intact for future strokes unless actively drawing
    activeStyle: state.activePathId ? nextActiveStyle : state.activeStyle,
    paths: nextPaths,
  };
  if (pushHistory && !state.activePathId) {
    return pushUndoSnapshot(nextState, state.paths);
  }
  return nextState;
}

/** Swaps Fill and Stroke booleans on selected/active paths or active pen style. */
export function penSwapFillStroke(state: PenToolState): PenToolState {
  return penSetStyle(state, (cur) => ({ fill: cur.stroke, stroke: cur.fill }));
}

/** Resets active/selected paths to Default style (Fill: Solid, Stroke: 40u Round). */
export function penResetDefaultStyle(state: PenToolState): PenToolState {
  return penSetStyle(state, { ...DEFAULT_VECTOR_STYLE });
}

type StrokeSeg = {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  len: number;
};

function strokeRayIntersect(ax: number, ay: number, aux: number, auy: number, bx: number, by: number, bux: number, buy: number): P | null {
  const det = aux * buy - auy * bux;
  if (Math.abs(det) < 1e-5) return null;
  const t = ((bx - ax) * buy - (by - ay) * bux) / det;
  return [ax + aux * t, ay + auy * t];
}

function appendStrokeJoin(
  out: P[],
  vx: number,
  vy: number,
  a: StrokeSeg,
  b: StrokeSeg,
  side: 1 | -1,
  hw: number,
  join: StrokeJoin,
  miterLimit: number,
) {
  const pax = vx + side * a.nx * hw;
  const pay = vy + side * a.ny * hw;
  const pbx = vx + side * b.nx * hw;
  const pby = vy + side * b.ny * hw;
  const cross = a.ux * b.uy - a.uy * b.ux;
  const dot = a.ux * b.ux + a.uy * b.uy;
  if (Math.abs(cross) < 1e-5 && dot > 0) {
    out.push([(pax + pbx) * 0.5, (pay + pby) * 0.5]);
    return;
  }

  const isOuter = side * cross < 0;
  if (!isOuter) {
    const m = strokeRayIntersect(pax, pay, a.ux, a.uy, pbx, pby, b.ux, b.uy);
    if (m && Math.hypot(m[0] - vx, m[1] - vy) <= Math.min(a.len, b.len) + hw) {
      out.push(m);
    } else {
      out.push([pax, pay], [vx, vy], [pbx, pby]);
    }
    return;
  }

  if (join === "bevel") {
    out.push([pax, pay], [pbx, pby]);
    return;
  }

  if (join === "round") {
    const angA = Math.atan2(side * a.ny, side * a.nx);
    const angB = Math.atan2(side * b.ny, side * b.nx);
    let dAng = angB - angA;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const ang = angA + (dAng * i) / steps;
      out.push([vx + Math.cos(ang) * hw, vy + Math.sin(ang) * hw]);
    }
    return;
  }

  // "miter" with miterLimit fallback to bevel
  const miter = strokeRayIntersect(pax, pay, a.ux, a.uy, pbx, pby, b.ux, b.uy);
  if (miter && Math.hypot(miter[0] - vx, miter[1] - vy) <= miterLimit * hw + 1e-4) {
    out.push(miter);
    return;
  }
  out.push([pax, pay], [pbx, pby]);
}

const CIRCLE_KAPPA = 0.5522847498;

const roundPt = (p: P): P => [+p[0].toFixed(4), +p[1].toFixed(4)];

/**
 * Generates parametric typographic terminal segments from left stem rail `L` to right stem rail `R`
 * at endpoint `pt` with outward unit `tangent` and perpendicular `normal = (-tangent.y, tangent.x)`.
 */
export function generateTerminalContour(
  pt: VectorPoint,
  tangent: VectorPoint,
  normal: VectorPoint,
  halfWidth: number,
  cap: TypographicCap,
  config: SerifConfig = DEFAULT_SERIF_CONFIG,
  bracketLen?: number,
): Seg[] {
  const hw = halfWidth;
  const px = pt.x;
  const py = pt.y;
  const tx = tangent.x;
  const ty = tangent.y;
  const nx = normal.x;
  const ny = normal.y;

  const L: P = [px + hw * nx, py + hw * ny];
  const R: P = [px - hw * nx, py - hw * ny];

  if (cap === "sans") {
    return [{ t: "L", p: roundPt(R) }];
  }

  if (cap === "round") {
    const tip: P = [px + hw * tx, py + hw * ty];
    const k = CIRCLE_KAPPA * hw;
    return [
      {
        t: "C",
        c1: roundPt([L[0] + k * tx, L[1] + k * ty]),
        c2: roundPt([tip[0] + k * nx, tip[1] + k * ny]),
        p: roundPt(tip),
      },
      {
        t: "C",
        c1: roundPt([tip[0] - k * nx, tip[1] - k * ny]),
        c2: roundPt([R[0] + k * tx, R[1] + k * ty]),
        p: roundPt(R),
      },
    ];
  }

  const cfg = normalizeSerifConfig(config);
  const overhang = hw * cfg.overhangRatio;
  const depth = hw * cfg.depthRatio;
  const Lspur: P = [L[0] + overhang * nx, L[1] + overhang * ny];
  const Rspur: P = [R[0] - overhang * nx, R[1] - overhang * ny];
  const Lfront: P = [Lspur[0] + depth * tx, Lspur[1] + depth * ty];
  const Rfront: P = [Rspur[0] + depth * tx, Rspur[1] + depth * ty];

  if (cap === "slab") {
    return [
      { t: "L", p: roundPt(Lspur) },
      { t: "L", p: roundPt(Lfront) },
      { t: "L", p: roundPt(Rfront) },
      { t: "L", p: roundPt(Rspur) },
      { t: "L", p: roundPt(R) },
    ];
  }

  // "serif": Roman bracketed serif with concave cubic Bézier fillets
  const bracket = bracketLen ?? hw * cfg.bracketRatio;
  const Lstem: P = [L[0] - bracket * tx, L[1] - bracket * ty];
  const Rstem: P = [R[0] - bracket * tx, R[1] - bracket * ty];
  if (bracket < 1e-3) {
    return [
      { t: "L", p: roundPt(Lspur) },
      { t: "L", p: roundPt(Lfront) },
      { t: "L", p: roundPt(Rfront) },
      { t: "L", p: roundPt(Rspur) },
      { t: "L", p: roundPt(R) },
    ];
  }
  return [
    {
      t: "C",
      c1: roundPt([Lstem[0] + 0.65 * bracket * tx, Lstem[1] + 0.65 * bracket * ty]),
      c2: roundPt([Lspur[0] - 0.55 * overhang * nx, Lspur[1] - 0.55 * overhang * ny]),
      p: roundPt(Lspur),
    },
    { t: "L", p: roundPt(Lfront) },
    { t: "L", p: roundPt(Rfront) },
    { t: "L", p: roundPt(Rspur) },
    {
      t: "C",
      c1: roundPt([Rspur[0] + 0.55 * overhang * nx, Rspur[1] + 0.55 * overhang * ny]),
      c2: roundPt([Rstem[0] + 0.65 * bracket * tx, Rstem[1] + 0.65 * bracket * ty]),
      p: roundPt(Rstem),
    },
  ];
}

function railLength(pts: P[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  }
  return len;
}

function trimRailEnd(pts: P[], dist: number): void {
  let rem = dist;
  while (pts.length >= 2 && rem > 1e-4) {
    const a = pts[pts.length - 2]!;
    const b = pts[pts.length - 1]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen <= 1e-4) {
      pts.pop();
      continue;
    }
    if (rem >= segLen && pts.length > 2) {
      pts.pop();
      rem -= segLen;
    } else {
      const t = Math.max(0, Math.min(1, 1 - rem / segLen));
      pts[pts.length - 1] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      rem = 0;
    }
  }
}

function trimRailStart(pts: P[], dist: number): void {
  const rev = [...pts].reverse();
  trimRailEnd(rev, dist);
  pts.splice(0, pts.length, ...rev.reverse());
}

function buildClosedContourFromSegs(start: P, segs: Seg[], ccw?: boolean): Contour | null {
  const cleanSegs: Seg[] = [];
  let cur: P = roundPt(start);
  const startRounded = cur;
  for (const s of segs) {
    const p = roundPt(s.p);
    if (s.t === "L") {
      if (Math.hypot(p[0] - cur[0], p[1] - cur[1]) <= 1e-4) continue;
      cleanSegs.push({ t: "L", p });
      cur = p;
    } else {
      cleanSegs.push({ t: "C", c1: roundPt(s.c1), c2: roundPt(s.c2), p });
      cur = p;
    }
  }
  if (Math.hypot(cur[0] - startRounded[0], cur[1] - startRounded[1]) > 1e-4) {
    cleanSegs.push({ t: "L", p: startRounded });
  }
  if (cleanSegs.length < 2) return null;
  let contour: Contour = { start: startRounded, segs: cleanSegs };
  if (ccw !== undefined) {
    const area = signedArea(contour);
    if ((ccw && area < 0) || (!ccw && area > 0)) contour = reverseContour(contour);
  }
  return contour;
}

function polyToClosedContour(pts: P[], ccw?: boolean): Contour | null {
  const clean: P[] = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) {
      clean.push([+p[0].toFixed(4), +p[1].toFixed(4)]);
    }
  }
  if (clean.length >= 2 && Math.hypot(clean[0]![0] - clean[clean.length - 1]![0], clean[0]![1] - clean[clean.length - 1]![1]) <= 1e-4) {
    clean.pop();
  }
  if (clean.length < 3) return null;
  const start = clean[0]!;
  const segs: Seg[] = [];
  for (let i = 1; i < clean.length; i++) segs.push({ t: "L", p: clean[i]! });
  segs.push({ t: "L", p: start });
  let contour: Contour = { start, segs };
  if (ccw !== undefined) {
    const area = signedArea(contour);
    if ((ccw && area < 0) || (!ccw && area > 0)) contour = reverseContour(contour);
  }
  return contour;
}

function samplePathSegments(path: VectorPath): StrokeSeg[] {
  const nodes = path.nodes;
  if (nodes.length < 2) return [];
  const segCount = path.closed && nodes.length >= 3 ? nodes.length : nodes.length - 1;
  const poly: P[] = [[nodes[0]!.point.x, nodes[0]!.point.y]];
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i]!;
    const b = nodes[(i + 1) % nodes.length]!;
    const p0: P = [a.point.x, a.point.y];
    const p1: P = [b.point.x, b.point.y];
    if (a.outHandle || b.inHandle) {
      const c1: P = a.outHandle ? [a.outHandle.x, a.outHandle.y] : p0;
      const c2: P = b.inHandle ? [b.inHandle.x, b.inHandle.y] : p1;
      const steps = 18;
      for (let s = 1; s <= steps; s++) poly.push(cubicAt(p0, c1, c2, p1, s / steps));
    } else {
      poly.push(p1);
    }
  }
  const segs: StrokeSeg[] = [];
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i]!;
    const b = poly[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const ux = dx / len;
    const uy = dy / len;
    segs.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], ux, uy, nx: -uy, ny: ux, len });
  }
  return segs;
}

/** Expands an open or closed stroked `VectorPath` into closed filled `Contour[]` loops for OpenType compilation. */
export function expandStrokedPathToContour(path: VectorPath): Contour[] {
  const style = normalizeVectorStyle(path.style);
  if (!style.stroke || style.strokeWidth <= 0) return [];
  const segs = samplePathSegments(path);
  if (!segs.length) return [];
  const hw = style.strokeWidth * 0.5;

  const miterLimit = style.miterLimit ?? 4;

  if (path.closed && segs.length >= 2) {
    const leftLoop: P[] = [];
    const rightLoop: P[] = [];
    for (let i = 0; i < segs.length; i++) {
      const a = segs[i]!;
      const b = segs[(i + 1) % segs.length]!;
      appendStrokeJoin(leftLoop, a.bx, a.by, a, b, 1, hw, style.strokeJoin, miterLimit);
      appendStrokeJoin(rightLoop, a.bx, a.by, a, b, -1, hw, style.strokeJoin, miterLimit);
    }
    const cLeft = polyToClosedContour(leftLoop);
    const cRight = polyToClosedContour(rightLoop);
    if (!cLeft || !cRight) return [cLeft, cRight].filter((c): c is Contour => c !== null);
    const leftAbs = Math.abs(signedArea(cLeft));
    const rightAbs = Math.abs(signedArea(cRight));
    const outer = leftAbs >= rightAbs ? cLeft : cRight;
    const inner = leftAbs >= rightAbs ? cRight : cLeft;
    return [
      signedArea(outer) < 0 ? reverseContour(outer) : outer,
      signedArea(inner) > 0 ? reverseContour(inner) : inner,
    ];
  }

  const first = segs[0]!;
  const last = segs[segs.length - 1]!;
  const leftRail: P[] = [[first.ax + first.nx * hw, first.ay + first.ny * hw]];
  const rightRail: P[] = [[first.ax - first.nx * hw, first.ay - first.ny * hw]];
  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i]!;
    const b = segs[i + 1]!;
    appendStrokeJoin(leftRail, a.bx, a.by, a, b, 1, hw, style.strokeJoin, miterLimit);
    appendStrokeJoin(rightRail, a.bx, a.by, a, b, -1, hw, style.strokeJoin, miterLimit);
  }
  leftRail.push([last.bx + last.nx * hw, last.by + last.ny * hw]);
  rightRail.push([last.bx - last.nx * hw, last.by - last.ny * hw]);

  const serifCfg = normalizeSerifConfig(style.serifConfig);
  const maxB = Math.min(railLength(leftRail), railLength(rightRail)) * 0.42;
  const effBracket = style.cap === "serif" ? Math.min(hw * serifCfg.bracketRatio, maxB) : 0;

  if (effBracket > 1e-4) {
    trimRailStart(leftRail, effBracket);
    trimRailStart(rightRail, effBracket);
    trimRailEnd(leftRail, effBracket);
    trimRailEnd(rightRail, effBracket);
  }

  const endTerm = generateTerminalContour(
    { x: last.bx, y: last.by },
    { x: last.ux, y: last.uy },
    { x: last.nx, y: last.ny },
    hw,
    style.cap,
    serifCfg,
    effBracket,
  );
  const startTerm = generateTerminalContour(
    { x: first.ax, y: first.ay },
    { x: -first.ux, y: -first.uy },
    { x: -first.nx, y: -first.ny },
    hw,
    style.cap,
    serifCfg,
    effBracket,
  );

  const startPt = leftRail[0]!;
  const allSegs: Seg[] = [];
  for (let i = 1; i < leftRail.length; i++) {
    allSegs.push({ t: "L", p: leftRail[i]! });
  }
  allSegs.push(...endTerm);
  for (let i = rightRail.length - 2; i >= 0; i--) {
    allSegs.push({ t: "L", p: rightRail[i]! });
  }
  allSegs.push(...startTerm);

  const contour = buildClosedContourFromSegs(startPt, allSegs, true);
  return contour ? [contour] : [];
}

/** Converts styled Pen paths (including stroked open spines and hollow stroked closed paths) into OpenType `Contour[]`. */
export function vectorPenPathsToContours(paths: VectorPath[]): Contour[] {
  const out: Contour[] = [];
  for (const path of paths) {
    if (path.nodes.length < 2) continue;
    const style = normalizeVectorStyle(path.style);
    if (path.closed && path.nodes.length >= 3) {
      if (style.fill) {
        out.push(...vectorPathsToContours([path], { includeOpen: false }));
      } else if (style.stroke) {
        out.push(...expandStrokedPathToContour(path));
      }
    } else if (!path.closed && style.stroke) {
      out.push(...expandStrokedPathToContour(path));
    }
  }
  return out;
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

      return {
        id: nextId("vp"),
        nodes,
        closed: true,
        style: { ...DEFAULT_VECTOR_STYLE, fill: true, stroke: false },
      };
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

/** Converts shared vectorEditor paths back into isolated Pen engine paths, preserving path styles when provided. */
export function fromEditorVectorPaths(paths: EditorVectorPath[], prevPaths?: readonly VectorPath[]): VectorPath[] {
  const styleById = new Map<string, VectorPathStyle>();
  if (prevPaths) {
    for (const p of prevPaths) {
      if (p.style) styleById.set(p.id, normalizeVectorStyle(p.style));
    }
  }
  return paths.map((p) => {
    const prevStyle = styleById.get(p.id);
    return {
      id: p.id,
      closed: p.closed,
      ...(prevStyle ? { style: prevStyle } : {}),
      nodes: p.nodes.map((n) => ({
        id: n.id,
        point: { x: n.x, y: n.y },
        type: n.type,
        ...(n.inHandle ? { inHandle: { x: n.inHandle.x, y: n.inHandle.y } } : {}),
        ...(n.outHandle ? { outHandle: { x: n.outHandle.x, y: n.outHandle.y } } : {}),
      })),
    };
  });
}

/** Applies a Pathfinder Boolean operation (`unite`, `subtract`, `intersect`, `exclude`) inside `/pen` with undo history. */
export function penApplyPathfinder(state: PenToolState, op: PathfinderOp): PenToolState {
  const base = state.activePathId ? penFinishOpenPath(state) : state;
  const selSet = new Set(base.selectedNodeIds);

  // Auto-expand open stroked paths (and hollow closed strokes) into closed filled polygons before boolean ops
  const preppedPaths: VectorPath[] = [];
  const expandedSelIds: string[] = [];

  for (const p of base.paths) {
    if (p.nodes.length < 2) continue;
    const st = normalizeVectorStyle(p.style ?? base.activeStyle);
    const wasSelected = p.nodes.some((n) => selSet.has(n.id));

    if (p.closed && p.nodes.length >= 3 && st.fill) {
      preppedPaths.push(p);
      if (wasSelected) expandedSelIds.push(...p.nodes.map((n) => n.id));
    } else {
      const expanded = expandStrokedPathToContour({
        ...p,
        style: { ...st, stroke: true },
      });
      const converted = contoursToVectorPenPaths(expanded).map((cp, idx) => ({
        ...cp,
        id: idx === 0 ? p.id : `${p.id}-exp-${idx}`,
        closed: true,
        style: normalizeVectorStyle({ ...st, fill: true, stroke: false }),
      }));
      for (const cp of converted) {
        preppedPaths.push(cp);
        if (wasSelected) expandedSelIds.push(...cp.nodes.map((n) => n.id));
      }
    }
  }

  const editorPaths = toEditorVectorPaths(preppedPaths, expandedSelIds);
  const nextEditor = applyPathfinder(editorPaths, op);
  if (nextEditor === editorPaths) return base;

  const preppedById = new Map(preppedPaths.map((p) => [p.id, p]));
  const firstStyle =
    preppedPaths.find((p) => p.closed)?.style ?? base.paths.find((p) => p.closed)?.style ?? base.activeStyle;
  const nextPaths = fromEditorVectorPaths(nextEditor, preppedPaths).map((p) => {
    const existingPrepped = preppedById.get(p.id);
    const contour = vectorPathsToContours([p], { includeOpen: false })[0];
    const isHole = existingPrepped
      ? Boolean(existingPrepped.isCounterHole)
      : contour
        ? signedArea(contour) < 0
        : false;
    return {
      ...p,
      ...(isHole ? { isCounterHole: true } : {}),
      style: normalizeVectorStyle({ ...(p.style ?? firstStyle), fill: true, stroke: false }),
    };
  });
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
  const nextPaths = fromEditorVectorPaths(result.paths, base.paths);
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

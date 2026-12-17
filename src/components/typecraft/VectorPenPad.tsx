// Dedicated, isolated Vector Pen canvas with unbroken multi-node paths, Affinity iPad touch-as-Alt, and Illustrator shortcuts.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Check, Maximize2, Move, ZoomIn, ZoomOut } from "lucide-react";
import { TransformBox, hitTestTransformBox, transformCursorForHit } from "@/components/typecraft/TransformBox";
import { Button } from "@/components/ui/button";
import { toSvgD, type BBox, type Contour, type P } from "@/lib/typecraft/contours";
import { type Metrics } from "@/lib/typecraft/font";
import { type PathfinderOp } from "@/lib/typecraft/pathfinder";
import { type SimplifyResult } from "@/lib/typecraft/simplify";
import {
  selectedBBox,
  selectNodesInBox,
  smoothVectorPathsAlongBrush,
  transformSelectedNodes,
} from "@/lib/typecraft/vectorEditor";
import {
  contoursToVectorPenPaths,
  createInitialPenState,
  distPt,
  executeRedo,
  executeUndo,
  expandStrokedPathToContour,
  fromEditorVectorPaths,
  getTargetPathIds,
  hitTestPenPaths,
  hitTestPenSelection,
  normalizeVectorStyle,
  penApplyPathfinder,
  penApplySimplify,
  penDragMove,
  penFinishOpenPath,
  penHoverMove,
  penPathsToSvgD,
  penPointerDown,
  penPointerUp,
  penResetDefaultStyle,
  penSetStyle,
  penSwapFillStroke,
  toEditorVectorPaths,
  vectorPenPathsToContours,
  type PenActiveTool,
  type PenToolState,
  type VectorPath,
  type VectorPathStyle,
  type VectorPoint,
} from "@/lib/typecraft/vectorPenEngine";
import { cn } from "@/lib/utils";

export interface VectorPenPadHandle {
  setTool: (tool: PenActiveTool) => void;
  updateStyle: (patch: Partial<VectorPathStyle>) => void;
  swapFillStroke: () => void;
  resetDefaultStyle: () => void;
  applyPathfinder: (op: PathfinderOp) => void;
  applySimplify: (tolerance: number) => SimplifyResult;
  undo: () => void;
  redo: () => void;
  finishPath: () => void;
  clear: () => void;
}

export interface VectorPenStateSummary {
  tool: PenActiveTool;
  activePathId: string | null;
  activeNodeCount: number;
  selectedCount: number;
  hasClosedPaths: boolean;
  hasMultipleClosedPaths: boolean;
  canUndo: boolean;
  canRedo: boolean;
  pathCount: number;
  activeStyle: VectorPathStyle;
  selectedStyle: VectorPathStyle | null;
  isAltHeld: boolean;
  isShiftHeld: boolean;
  isCmdHeld: boolean;
  isSpaceHeld: boolean;
}

type Props = {
  className?: string;
  initialContours?: Contour[] | null;
  initialVectorPaths?: VectorPath[] | null | undefined;
  metrics: Metrics;
  ghost?: string | null;
  ghostTamil?: boolean;
  ghostOpacity?: number;
  touchDrawFallback?: boolean;
  onContoursChange: (contours: Contour[]) => void;
  onVectorPathsChange?: ((paths: VectorPath[], contours: Contour[]) => void) | undefined;
  onStateSummary?: (summary: VectorPenStateSummary) => void;
};

const VIEW_RANGE = 1400;
const VIEW_MID = 300;
const PALM_MAX_DIM = 35;
const PALM_MAX_AREA = PALM_MAX_DIM * PALM_MAX_DIM;

function cssVarColor(el: HTMLElement | null, name: string, fallback: string): string {
  if (!el) return fallback;
  const val = getComputedStyle(el).getPropertyValue(name).trim();
  return val || fallback;
}

export const VectorPenPad = forwardRef<VectorPenPadHandle, Props>(function VectorPenPad(
  {
    className,
    initialContours = null,
    initialVectorPaths = null,
    metrics,
    ghost = null,
    ghostTamil = false,
    ghostOpacity = 0.2,
    touchDrawFallback = false,
    onContoursChange,
    onVectorPathsChange,
    onStateSummary,
  },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const view = useRef({ cx: 350, cy: VIEW_MID, zoom: 1 });
  const [viewTick, setViewTick] = useState(0);

  const [penState, setPenState] = useState<PenToolState>(() => {
    if (initialVectorPaths && initialVectorPaths.length > 0) {
      return createInitialPenState(initialVectorPaths, initialVectorPaths[0]?.style);
    }
    return createInitialPenState(initialContours?.length ? contoursToVectorPenPaths(initialContours) : []);
  });
  const stateRef = useRef<PenToolState>(penState);
  stateRef.current = penState;

  // Modifier sources synchronized cleanly without fighting each other
  const keyMods = useRef({ shift: false, alt: false, cmd: false, space: false });
  const puckAltRef = useRef(false);
  const [puckAlt, setPuckAlt] = useState(false);
  const activeTouches = useRef<Map<number, { x: number; y: number }>>(new Map());
  const [fingerAltActive, setFingerAltActive] = useState(false);

  // Draggable floating Option/Alt Puck coordinates
  const [puckPos, setPuckPos] = useState({ x: 16, y: 16 });
  const puckDrag = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    downAt: number;
    wasLocked: boolean;
    moved: boolean;
  } | null>(null);

  // Active pointer tracking for Pen/Mouse drawing vs 2-finger gestures
  const activeDrawPointer = useRef<{
    id: number;
    type: string;
    downScreen: { x: number; y: number };
    lastFont: VectorPoint;
    movedEnough: boolean;
    breakCuspLocked: boolean;
    startedWithAlt: boolean;
    preMovePaths: VectorPath[] | null;
  } | null>(null);

  const panDrag = useRef<{ pointerId: number; sx: number; sy: number; cx0: number; cy0: number } | null>(null);
  const transformDrag = useRef<{
    pointerId: number;
    kind: "scale" | "rotate";
    basePaths: VectorPath[];
    selectedNodeIds: string[];
    pivot: P;
    startFont: VectorPoint;
    startAngle: number;
    lockX: boolean;
    lockY: boolean;
    moved: boolean;
  } | null>(null);
  const marqueeDrag = useRef<{
    pointerId: number;
    startFont: VectorPoint;
    endFont: VectorPoint;
    additive: boolean;
    baseSelected: string[];
  } | null>(null);
  const smoothDrag = useRef<{
    pointerId: number;
    basePaths: VectorPath[];
    lastFont: VectorPoint;
    radius: number;
    moved: boolean;
  } | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<BBox | null>(null);
  const [smoothCursor, setSmoothCursor] = useState<{ pt: P; radius: number } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string | null>(null);
  const lastFingerTapRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const touchPinch = useRef<{ d0: number; z0: number; mid0: { x: number; y: number }; cx0: number; cy0: number } | null>(null);
  const touchTap = useRef<{
    maxCount: number;
    startTime: number;
    moved: boolean;
    startPts: Map<number, { x: number; y: number }>;
  } | null>(null);

  const pendingSyncRef = useRef(false);

  const emitContours = useCallback(
    (paths: VectorPath[]) => {
      const contours = vectorPenPathsToContours(paths);
      onContoursChange(contours);
      onVectorPathsChange?.(paths, contours);
    },
    [onContoursChange, onVectorPathsChange],
  );

  useEffect(() => {
    if (!pendingSyncRef.current) return;
    pendingSyncRef.current = false;
    emitContours(penState.paths);
  }, [penState.paths, emitContours]);

  const commitState = useCallback(
    (updater: (prev: PenToolState) => PenToolState, syncContours = false) => {
      if (syncContours) pendingSyncRef.current = true;
      setPenState((prev) => {
        const next = updater(prev);
        stateRef.current = next;
        return next;
      });
    },
    [],
  );

  const syncEffectiveModifiers = useCallback(() => {
    const nextAlt = keyMods.current.alt || puckAltRef.current || activeTouches.current.size > 0;
    const nextShift = keyMods.current.shift;
    const nextCmd = keyMods.current.cmd;
    const nextSpace = keyMods.current.space;
    setFingerAltActive(activeTouches.current.size > 0);
    setPenState((prev) => {
      if (
        prev.isAltHeld === nextAlt &&
        prev.isShiftHeld === nextShift &&
        prev.isCmdHeld === nextCmd &&
        prev.isSpaceHeld === nextSpace
      ) {
        return prev;
      }
      const next = {
        ...prev,
        isAltHeld: nextAlt,
        isShiftHeld: nextShift,
        isCmdHeld: nextCmd,
        isSpaceHeld: nextSpace,
      };
      stateRef.current = next;
      return next;
    });
  }, []);

  // Report summary cleanly to parent route toolbar
  useEffect(() => {
    if (!onStateSummary) return;
    const activePath = penState.activePathId
      ? penState.paths.find((p) => p.id === penState.activePathId && !p.closed)
      : null;
    const activeNodeCount = activePath?.nodes.length ?? 0;
    const validPathCount = penState.paths.filter((p) => p.nodes.length >= 2).length;
    const targetIds = getTargetPathIds(penState);
    const firstTarget = targetIds.length > 0 ? penState.paths.find((p) => p.id === targetIds[0]) : null;
    onStateSummary({
      tool: penState.tool,
      activePathId: penState.activePathId,
      activeNodeCount,
      selectedCount: penState.selectedNodeIds.length,
      hasClosedPaths: penState.paths.some((p) => p.closed || p.nodes.length >= 2),
      hasMultipleClosedPaths: validPathCount >= 2,
      canUndo: activeNodeCount > 0 || penState.undoStack.length > 0,
      canRedo: Boolean(penState.activeNodeRedo?.nodes.length) || penState.redoStack.length > 0,
      pathCount: penState.paths.length,
      activeStyle: penState.activeStyle,
      selectedStyle: firstTarget ? normalizeVectorStyle(firstTarget.style) : null,
      isAltHeld: penState.isAltHeld,
      isShiftHeld: penState.isShiftHeld,
      isCmdHeld: penState.isCmdHeld,
      isSpaceHeld: penState.isSpaceHeld,
    });
  }, [penState, onStateSummary]);

  // ResizeObserver for crisp DPR backing store & SVG viewBox
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Coordinate conversions
  const k = useCallback(() => ((size.h || 1) / VIEW_RANGE) * view.current.zoom, [size.h]);
  const fx = useCallback((x: number) => size.w / 2 + (x - view.current.cx) * k(), [size.w, k]);
  const fy = useCallback((y: number) => size.h / 2 - (y - view.current.cy) * k(), [size.h, k]);
  const toFont = useCallback(
    (sx: number, sy: number): VectorPoint => ({
      x: view.current.cx + (sx - size.w / 2) / k(),
      y: view.current.cy + (size.h / 2 - sy) / k(),
    }),
    [size.w, size.h, k],
  );

  // Public actions exposed via ref & shortcuts
  const handleUndo = useCallback(() => {
    commitState((prev) => executeUndo(prev), true);
  }, [commitState]);

  const handleRedo = useCallback(() => {
    commitState((prev) => executeRedo(prev), true);
  }, [commitState]);

  const handleFinishPath = useCallback(() => {
    commitState((prev) => penFinishOpenPath(prev), true);
  }, [commitState]);

  const handleClear = useCallback(() => {
    commitState(
      (prev) => ({
        ...prev,
        undoStack: prev.paths.length ? [...prev.undoStack.slice(-59), prev.paths] : prev.undoStack,
        redoStack: [],
        paths: [],
        activePathId: null,
        activeNodeId: null,
        selectedNodeIds: [],
        draggingHandle: null,
        activeNodeRedo: null,
      }),
      true,
    );
  }, [commitState]);

  const handleSetTool = useCallback(
    (tool: PenActiveTool) => {
      setHoverCursor(null);
      setMarqueeBox(null);
      if (tool !== "smooth") setSmoothCursor(null);
      commitState((prev) => ({ ...prev, tool }));
    },
    [commitState],
  );

  const handleApplyPathfinder = useCallback(
    (op: PathfinderOp) => {
      commitState((prev) => penApplyPathfinder(prev, op), true);
    },
    [commitState],
  );

  const handleApplySimplify = useCallback(
    (tolerance: number): SimplifyResult => {
      const { state: next, result } = penApplySimplify(stateRef.current, tolerance);
      pendingSyncRef.current = true;
      stateRef.current = next;
      setPenState(next);
      return result;
    },
    [],
  );

  const handleUpdateStyle = useCallback(
    (patch: Partial<VectorPathStyle>) => {
      commitState((prev) => penSetStyle(prev, patch), true);
    },
    [commitState],
  );

  const handleSwapFillStroke = useCallback(() => {
    commitState((prev) => penSwapFillStroke(prev), true);
  }, [commitState]);

  const handleResetDefaultStyle = useCallback(() => {
    commitState((prev) => penResetDefaultStyle(prev), true);
  }, [commitState]);

  useImperativeHandle(
    ref,
    () => ({
      setTool: handleSetTool,
      updateStyle: handleUpdateStyle,
      swapFillStroke: handleSwapFillStroke,
      resetDefaultStyle: handleResetDefaultStyle,
      applyPathfinder: handleApplyPathfinder,
      applySimplify: handleApplySimplify,
      undo: handleUndo,
      redo: handleRedo,
      finishPath: handleFinishPath,
      clear: handleClear,
    }),
    [
      handleSetTool,
      handleUpdateStyle,
      handleSwapFillStroke,
      handleResetDefaultStyle,
      handleApplyPathfinder,
      handleApplySimplify,
      handleUndo,
      handleRedo,
      handleFinishPath,
      handleClear,
    ],
  );

  // Desktop Illustrator keyboard shortcuts & Apple Pencil double-tap WebKit event
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as Partial<HTMLElement> | null;
      if (typeof target?.closest === "function" && target.closest("input, textarea, select, [role=slider], [contenteditable]")) {
        return;
      }

      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && key === "y") {
        e.preventDefault();
        handleRedo();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.shiftKey && key === "x") {
          e.preventDefault();
          handleSwapFillStroke();
        } else if (!e.shiftKey && key === "d") {
          e.preventDefault();
          handleResetDefaultStyle();
        } else if (!e.shiftKey && e.key === "[") {
          e.preventDefault();
          commitState(
            (prev) => penSetStyle(prev, (cur) => ({ strokeWidth: Math.max(4, cur.strokeWidth - 4) })),
            true,
          );
        } else if (!e.shiftKey && e.key === "]") {
          e.preventDefault();
          commitState(
            (prev) => penSetStyle(prev, (cur) => ({ strokeWidth: Math.min(200, cur.strokeWidth + 4) })),
            true,
          );
        } else if (key === "p") {
          handleSetTool("pen");
        } else if (key === "v") {
          handleSetTool("select");
        } else if (key === "a") {
          handleSetTool("direct-select");
        } else if (key === "s") {
          handleSetTool("smooth");
        } else if ((e.key === "Backspace" || e.key === "Delete") && stateRef.current.selectedNodeIds.length > 0 && (stateRef.current.tool === "select" || stateRef.current.tool === "direct-select")) {
          e.preventDefault();
          const sel = new Set(stateRef.current.selectedNodeIds);
          commitState((prev) => {
            const nextPaths = prev.paths
              .map((p) => ({ ...p, nodes: p.nodes.filter((n) => !sel.has(n.id)) }))
              .filter((p) => p.nodes.length >= (p.closed ? 3 : 1));
            return {
              ...prev,
              undoStack: [...prev.undoStack.slice(-59), prev.paths],
              redoStack: [],
              paths: nextPaths,
              selectedNodeIds: [],
              activeNodeId: null,
            };
          }, true);
        } else if (e.key === "Escape" || e.key === "Enter") {
          if (stateRef.current.activePathId) {
            e.preventDefault();
            handleFinishPath();
          } else if (stateRef.current.selectedNodeIds.length > 0) {
            commitState((prev) => ({ ...prev, selectedNodeIds: [], activeNodeId: null }));
          }
        }
      }

      if (e.code === "Space") e.preventDefault();
      keyMods.current = {
        shift: e.shiftKey,
        alt: e.altKey,
        cmd: e.metaKey || e.ctrlKey,
        space: e.code === "Space" ? true : keyMods.current.space,
      };
      syncEffectiveModifiers();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keyMods.current = {
        shift: e.shiftKey,
        alt: e.altKey,
        cmd: e.metaKey || e.ctrlKey,
        space: e.code === "Space" ? false : keyMods.current.space,
      };
      syncEffectiveModifiers();
    };

    const onBlur = () => {
      keyMods.current = { shift: false, alt: false, cmd: false, space: false };
      activeTouches.current.clear();
      syncEffectiveModifiers();
    };

    const onPencilAction = (e: Event & { action?: string }) => {
      if (e.action === "double-tap") handleUndo();
      else if (e.action === "triple-tap") handleRedo();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("webkitpencilaction", onPencilAction as EventListener);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("webkitpencilaction", onPencilAction as EventListener);
    };
  }, [
    commitState,
    handleUndo,
    handleRedo,
    handleFinishPath,
    handleSetTool,
    handleSwapFillStroke,
    handleResetDefaultStyle,
    syncEffectiveModifiers,
  ]);

  // Draw crisp background grid + metric guides
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(size.w * dpr);
    const ph = Math.round(size.h * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const sheet = cssVarColor(canvas, "--sheet", "#f9f7f2");
    const border = cssVarColor(canvas, "--border", "#e5dfd3");
    const guide = cssVarColor(canvas, "--guide", "#2563eb");
    const guideSoft = cssVarColor(canvas, "--guide-soft", "#93c5fd");
    const card = cssVarColor(canvas, "--card", "#ffffff");
    const { w, h } = size;
    const K = k();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = sheet;
    ctx.fillRect(0, 0, w, h);

    // 100-unit em grid
    ctx.strokeStyle = border;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    const xStart = Math.floor((view.current.cx - w / 2 / K) / 100) * 100;
    for (let x = xStart; fx(x) < w; x += 100) {
      const sx = Math.round(fx(x)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    const yStart = Math.floor((view.current.cy - h / 2 / K) / 100) * 100;
    for (let y = yStart; fy(y) > 0; y += 100) {
      const sy = Math.round(fy(y)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Origin / Advance em bounds
    ctx.strokeStyle = border;
    ctx.setLineDash([4, 4]);
    for (const bx of [0, 700]) {
      const sx = Math.round(fx(bx)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const metricRows = [
      { label: "Ascender", y: metrics.ascender, dashed: false, strong: false },
      { label: "Cap height", y: metrics.capHeight, dashed: true, strong: false },
      { label: "x-height", y: metrics.xHeight, dashed: true, strong: false },
      { label: "Baseline", y: 0, dashed: false, strong: true },
      { label: "Descender", y: metrics.descender, dashed: false, strong: false },
    ];
    ctx.font = "500 11px 'IBM Plex Mono', monospace";
    for (const row of metricRows) {
      const sy = Math.round(fy(row.y)) + 0.5;
      ctx.strokeStyle = row.strong ? guide : guideSoft;
      ctx.lineWidth = row.strong ? 2 : 1.25;
      ctx.setLineDash(row.dashed ? [6, 5] : []);
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
      ctx.setLineDash([]);

      const text = `${row.label} ${Math.round(row.y)}`;
      const tw = ctx.measureText(text).width + 14;
      ctx.fillStyle = row.strong ? guide : card;
      ctx.strokeStyle = guide;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(8, sy - 10, tw, 20, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = row.strong ? card : guide;
      ctx.fillText(text, 15, sy + 4);
    }
  }, [size, metrics, viewTick, k, fx, fy]);

  const localPos = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const isPalmTouch = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const w = e.width || 0;
    const h = e.height || 0;
    return w > PALM_MAX_DIM || h > PALM_MAX_DIM || w * h > PALM_MAX_AREA;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const p = localPos(e.clientX, e.clientY);

    // 1. Touch pointers -> strictly touch modifiers (1-finger Alt/Cusp, 2-finger Undo/Pan), unless touchDrawFallback is enabled.
    if (e.pointerType === "touch") {
      if (isPalmTouch(e)) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      activeTouches.current.set(e.pointerId, p);

      const touchCount = activeTouches.current.size;
      if (!touchTap.current || touchCount === 1) {
        touchTap.current = {
          maxCount: touchCount,
          startTime: e.timeStamp,
          moved: false,
          startPts: new Map([[e.pointerId, p]]),
        };
      } else {
        touchTap.current.maxCount = Math.max(touchTap.current.maxCount, touchCount);
        touchTap.current.startPts.set(e.pointerId, p);
      }

      if (touchCount >= 2 && !activeDrawPointer.current) {
        const pts = [...activeTouches.current.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        touchPinch.current = {
          d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          z0: view.current.zoom,
          mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          cx0: view.current.cx,
          cy0: view.current.cy,
        };
      }

      if (activeDrawPointer.current || !touchDrawFallback) {
        // Finger resting on glass acts as live Alt/Cusp modifier for Apple Pencil.
        if (activeDrawPointer.current) {
          activeDrawPointer.current.breakCuspLocked = true;
        }
        syncEffectiveModifiers();
        return;
      }
      // Optional touch-draw fallback only when no Pencil is active and fallback was explicitly opted in
    }

    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    if (e.pointerType === "mouse" || e.pointerType === "pen") e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }

    // Spacebar or middle mouse pans viewport even in the middle of an open path
    if (e.button === 1 || stateRef.current.isSpaceHeld) {
      panDrag.current = {
        pointerId: e.pointerId,
        sx: p.x,
        sy: p.y,
        cx0: view.current.cx,
        cy0: view.current.cy,
      };
      return;
    }

    const fontPt = toFont(p.x, p.y);
    const tol = (e.pointerType === "pen" || e.pointerType === "touch" ? 22 : 16) / k();
    const curState = stateRef.current;

    // Smooth Brush Tool (S)
    if (curState.tool === "smooth") {
      const smoothRadius = Math.max(24, 34 / k());
      const ed = toEditorVectorPaths(curState.paths, curState.selectedNodeIds);
      const nextEd = smoothVectorPathsAlongBrush(ed, [[fontPt.x, fontPt.y]], smoothRadius);
      const changed = nextEd !== ed;
      if (changed) {
        const nextPaths = fromEditorVectorPaths(nextEd, curState.paths);
        commitState((prev) => ({ ...prev, paths: nextPaths }), false);
      }
      smoothDrag.current = {
        pointerId: e.pointerId,
        basePaths: curState.paths,
        lastFont: fontPt,
        radius: smoothRadius,
        moved: changed,
      };
      setSmoothCursor({ pt: [fontPt.x, fontPt.y], radius: smoothRadius });
      return;
    }

    // Whole-Path Selection Tool (V): TransformBox handles -> whole-path hit or interior -> marquee
    if (curState.tool === "select") {
      if (curState.selectedNodeIds.length >= 2) {
        const curBB = selectedBBox(toEditorVectorPaths(curState.paths, curState.selectedNodeIds));
        if (curBB) {
          const thit = hitTestTransformBox(p.x, p.y, curBB, fx, fy);
          if (thit) {
            transformDrag.current = {
              pointerId: e.pointerId,
              kind: thit.kind,
              basePaths: curState.paths,
              selectedNodeIds: curState.selectedNodeIds,
              pivot: thit.pivot,
              startFont: fontPt,
              startAngle: Math.atan2(fontPt.y - thit.pivot[1], fontPt.x - thit.pivot[0]),
              lockX: thit.kind === "scale" ? thit.lockX : false,
              lockY: thit.kind === "scale" ? thit.lockY : false,
              moved: false,
            };
            return;
          }
        }
      }
      const selHit = hitTestPenSelection(curState.paths, fontPt, tol * 1.15);

      if (selHit) {
        const pathObj = curState.paths.find((cp) => cp.id === selHit.pathId)!;
        const pathIds = pathObj.nodes.map((n) => n.id);
        const already = pathObj.nodes.every((n) => curState.selectedNodeIds.includes(n.id));
        const nextSel = already && !curState.isShiftHeld
          ? curState.selectedNodeIds
          : curState.isShiftHeld
            ? Array.from(new Set([...curState.selectedNodeIds, ...pathIds]))
            : pathIds;
        commitState((prev) => ({
          ...prev,
          activeNodeId: selHit.nodeId ?? pathIds[0] ?? null,
          selectedNodeIds: nextSel,
          draggingHandle: null,
        }));
        activeDrawPointer.current = {
          id: e.pointerId,
          type: e.pointerType,
          downScreen: p,
          lastFont: fontPt,
          movedEnough: false,
          breakCuspLocked: false,
          startedWithAlt: false,
          preMovePaths: curState.paths,
        };
        return;
      }

      marqueeDrag.current = {
        pointerId: e.pointerId,
        startFont: fontPt,
        endFont: fontPt,
        additive: curState.isShiftHeld || e.shiftKey,
        baseSelected: curState.isShiftHeld || e.shiftKey ? curState.selectedNodeIds : [],
      };
      setMarqueeBox({ xMin: fontPt.x, yMin: fontPt.y, xMax: fontPt.x, yMax: fontPt.y });
      return;
    }

    // Direct Selection Tool (A): hit individual node/handle, or marquee-select nodes
    if (curState.tool === "direct-select") {
      const hit = hitTestPenPaths(curState.paths, fontPt, tol, {
        activePathId: curState.activePathId,
        selectedNodeIds: curState.selectedNodeIds,
        includeAllHandles: true,
      });
      if (!hit) {
        marqueeDrag.current = {
          pointerId: e.pointerId,
          startFont: fontPt,
          endFont: fontPt,
          additive: curState.isShiftHeld || e.shiftKey,
          baseSelected: curState.isShiftHeld || e.shiftKey ? curState.selectedNodeIds : [],
        };
        setMarqueeBox({ xMin: fontPt.x, yMin: fontPt.y, xMax: fontPt.x, yMax: fontPt.y });
        return;
      }
    }

    const preMoveSnapshot =
      curState.tool === "direct-select" || curState.isCmdHeld || curState.isAltHeld ? curState.paths : null;

    commitState((prev) => penPointerDown(prev, fontPt, tol), true);

    activeDrawPointer.current = {
      id: e.pointerId,
      type: e.pointerType,
      downScreen: p,
      lastFont: fontPt,
      movedEnough: false,
      breakCuspLocked: stateRef.current.isAltHeld,
      startedWithAlt: stateRef.current.isAltHeld,
      preMovePaths: preMoveSnapshot,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = localPos(e.clientX, e.clientY);

    if (e.pointerType === "touch") {
      if (!activeTouches.current.has(e.pointerId)) return;
      activeTouches.current.set(e.pointerId, p);
      if (touchTap.current) {
        const s = touchTap.current.startPts.get(e.pointerId);
        if (s && Math.hypot(p.x - s.x, p.y - s.y) > 12) touchTap.current.moved = true;
      }
      if (touchPinch.current && activeTouches.current.size >= 2 && !activeDrawPointer.current) {
        const pts = [...activeTouches.current.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const nextZoom = Math.max(0.4, Math.min(8, touchPinch.current.z0 * (d / touchPinch.current.d0)));
        const k0 = ((size.h || 1) / VIEW_RANGE) * touchPinch.current.z0;
        const k1 = ((size.h || 1) / VIEW_RANGE) * nextZoom;
        view.current.zoom = nextZoom;
        view.current.cx = touchPinch.current.cx0 - (mid.x - touchPinch.current.mid0.x) / k1;
        view.current.cy = touchPinch.current.cy0 + (mid.y - touchPinch.current.mid0.y) / k0;
        setViewTick((t) => t + 1);
      }
      if (!touchDrawFallback || activeDrawPointer.current?.id !== e.pointerId) return;
    }

    // Active viewport pan
    if (panDrag.current && panDrag.current.pointerId === e.pointerId) {
      const K = k();
      view.current.cx = panDrag.current.cx0 - (p.x - panDrag.current.sx) / K;
      view.current.cy = panDrag.current.cy0 + (p.y - panDrag.current.sy) / K;
      setViewTick((t) => t + 1);
      return;
    }

    const fontPt = toFont(p.x, p.y);

    // TransformBox scale/rotate drag in Selection mode (V)
    const tf = transformDrag.current;
    if (tf && tf.pointerId === e.pointerId) {
      e.preventDefault();
      if (tf.kind === "scale") {
        const sDx = tf.startFont.x - tf.pivot[0];
        const sDy = tf.startFont.y - tf.pivot[1];
        const dx = fontPt.x - tf.pivot[0];
        const dy = fontPt.y - tf.pivot[1];
        const clamp = (v: number) => (Math.abs(v) < 0.05 ? (v < 0 ? -0.05 : 0.05) : v);
        let sx = !tf.lockX && Math.abs(sDx) > 1 ? clamp(dx / sDx) : 1;
        let sy = !tf.lockY && Math.abs(sDy) > 1 ? clamp(dy / sDy) : 1;
        if ((e.shiftKey || stateRef.current.isShiftHeld) && !tf.lockX && !tf.lockY) {
          const uni = Math.abs(Math.abs(sx) - 1) >= Math.abs(Math.abs(sy) - 1) ? Math.abs(sx) : Math.abs(sy);
          sx = Math.sign(sx || 1) * uni;
          sy = Math.sign(sy || 1) * uni;
        }
        if (Math.hypot(fontPt.x - tf.startFont.x, fontPt.y - tf.startFont.y) * k() > 2) tf.moved = true;
        if (tf.moved) {
          const nextEd = transformSelectedNodes(toEditorVectorPaths(tf.basePaths, tf.selectedNodeIds), {
            scaleX: sx,
            scaleY: sy,
            pivot: tf.pivot,
          });
          commitState((prev) => ({ ...prev, paths: fromEditorVectorPaths(nextEd, prev.paths) }), false);
        }
      } else {
        const curAngle = Math.atan2(fontPt.y - tf.pivot[1], fontPt.x - tf.pivot[0]);
        let deg = ((curAngle - tf.startAngle) * 180) / Math.PI;
        if (e.shiftKey || stateRef.current.isShiftHeld) deg = Math.round(deg / 15) * 15;
        if (Math.abs(deg) > 0.2) tf.moved = true;
        if (tf.moved) {
          const nextEd = transformSelectedNodes(toEditorVectorPaths(tf.basePaths, tf.selectedNodeIds), {
            rotateDeg: deg,
            pivot: tf.pivot,
          });
          commitState((prev) => ({ ...prev, paths: fromEditorVectorPaths(nextEd, prev.paths) }), false);
        }
      }
      return;
    }

    // Marquee selection drag
    const mq = marqueeDrag.current;
    if (mq && mq.pointerId === e.pointerId) {
      e.preventDefault();
      mq.endFont = fontPt;
      setMarqueeBox({ xMin: mq.startFont.x, yMin: mq.startFont.y, xMax: fontPt.x, yMax: fontPt.y });
      return;
    }

    // Smooth brush drag (S)
    const sm = smoothDrag.current;
    if (sm && sm.pointerId === e.pointerId) {
      e.preventDefault();
      setSmoothCursor({ pt: [fontPt.x, fontPt.y], radius: sm.radius });
      const dx = fontPt.x - sm.lastFont.x;
      const dy = fontPt.y - sm.lastFont.y;
      const dist = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(dist / Math.max(4, sm.radius * 0.4)));
      const samples: P[] = [];
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        samples.push([sm.lastFont.x + dx * t, sm.lastFont.y + dy * t]);
      }
      const ed = toEditorVectorPaths(stateRef.current.paths, stateRef.current.selectedNodeIds);
      const nextEd = smoothVectorPathsAlongBrush(ed, samples, sm.radius);
      if (nextEd !== ed) {
        sm.moved = true;
        const nextPaths = fromEditorVectorPaths(nextEd, stateRef.current.paths);
        commitState((prev) => ({ ...prev, paths: nextPaths }), false);
      }
      sm.lastFont = fontPt;
      return;
    }

    const draw = activeDrawPointer.current;

    // Floating stylus / mouse hover -> live rubber-band preview, TransformBox cursor, or Smooth ring
    if (!draw || draw.id !== e.pointerId) {
      if (stateRef.current.tool === "smooth") {
        setSmoothCursor({ pt: [fontPt.x, fontPt.y], radius: Math.max(24, 34 / k()) });
      } else {
        setSmoothCursor(null);
      }
      if (stateRef.current.tool === "select" && stateRef.current.selectedNodeIds.length >= 2) {
        const bb = selectedBBox(toEditorVectorPaths(stateRef.current.paths, stateRef.current.selectedNodeIds));
        const thit = bb ? hitTestTransformBox(p.x, p.y, bb, fx, fy) : null;
        setHoverCursor(transformCursorForHit(thit));
      } else {
        setHoverCursor(null);
      }
      commitState((prev) => penHoverMove(prev, fontPt));
      return;
    }

    e.preventDefault();
    const dragThresh = draw.type === "pen" || draw.type === "touch" ? 10 : 2;
    if (!draw.movedEnough) {
      if (Math.hypot(p.x - draw.downScreen.x, p.y - draw.downScreen.y) <= dragThresh) return;
      draw.movedEnough = true;
    }

    if (stateRef.current.isAltHeld) {
      draw.breakCuspLocked = true;
    }

    const delta = { x: fontPt.x - draw.lastFont.x, y: fontPt.y - draw.lastFont.y };
    draw.lastFont = fontPt;

    commitState(
      (prev) =>
        penDragMove(prev, fontPt, {
          delta,
          breakCusp: draw.breakCuspLocked || prev.isAltHeld,
        }),
      false,
    );
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    if (e.pointerType === "touch") {
      activeTouches.current.delete(e.pointerId);
      if (activeTouches.current.size < 2) touchPinch.current = null;
      syncEffectiveModifiers();

      if (activeTouches.current.size === 0 && touchTap.current) {
        const tap = touchTap.current;
        touchTap.current = null;
        if (!cancelled && !tap.moved && e.timeStamp - tap.startTime < 280) {
          if (tap.maxCount === 2) {
            lastFingerTapRef.current = null;
            handleUndo();
            return;
          }
          if (tap.maxCount === 1) {
            const tapPt = tap.startPts.get(e.pointerId);
            const now = e.timeStamp || performance.now();
            const prev = lastFingerTapRef.current;
            if (
              tapPt &&
              prev &&
              now - prev.time <= 360 &&
              Math.hypot(tapPt.x - prev.x, tapPt.y - prev.y) <= 44
            ) {
              lastFingerTapRef.current = null;
              handleUndo();
              return;
            }
            if (tapPt) lastFingerTapRef.current = { x: tapPt.x, y: tapPt.y, time: now };
          }
        }
      }
      if (!touchDrawFallback || activeDrawPointer.current?.id !== e.pointerId) return;
    }

    if (panDrag.current && panDrag.current.pointerId === e.pointerId) {
      panDrag.current = null;
      return;
    }

    const tf = transformDrag.current;
    if (tf && tf.pointerId === e.pointerId) {
      transformDrag.current = null;
      if (tf.moved) {
        commitState(
          (prev) => ({
            ...prev,
            undoStack: [...prev.undoStack.slice(-59), tf.basePaths],
            redoStack: [],
          }),
          true,
        );
      }
      return;
    }

    const mq = marqueeDrag.current;
    if (mq && mq.pointerId === e.pointerId) {
      marqueeDrag.current = null;
      setMarqueeBox(null);
      const box: BBox = { xMin: mq.startFont.x, yMin: mq.startFont.y, xMax: mq.endFont.x, yMax: mq.endFont.y };
      if (Math.abs(box.xMax - box.xMin) * k() > 4 || Math.abs(box.yMax - box.yMin) * k() > 4) {
        commitState((prev) => {
          const ed = selectNodesInBox(toEditorVectorPaths(prev.paths, mq.baseSelected), box, mq.additive);
          let nextSel = ed.flatMap((ep) => ep.nodes.filter((n) => n.isSelected).map((n) => n.id));
          if (prev.tool === "select") {
            const hitPaths = prev.paths.filter((p) => p.nodes.some((n) => nextSel.includes(n.id)));
            nextSel = hitPaths.flatMap((p) => p.nodes.map((n) => n.id));
          }
          return { ...prev, selectedNodeIds: nextSel };
        });
      } else if (!mq.additive) {
        commitState((prev) => ({ ...prev, selectedNodeIds: [], activeNodeId: null }));
      }
      return;
    }

    const sm = smoothDrag.current;
    if (sm && sm.pointerId === e.pointerId) {
      smoothDrag.current = null;
      if (sm.moved) {
        commitState(
          (prev) => ({
            ...prev,
            undoStack: [...prev.undoStack.slice(-59), sm.basePaths],
            redoStack: [],
          }),
          true,
        );
      }
      return;
    }

    const draw = activeDrawPointer.current;
    if (!draw || draw.id !== e.pointerId) return;
    activeDrawPointer.current = null;

    const didAltTapNode = !cancelled && !draw.movedEnough && draw.startedWithAlt && Boolean(stateRef.current.draggingHandle || stateRef.current.activeNodeId);
    commitState((prev) => {
      const next = penPointerUp(prev, { didAltTapNode });
      if (draw.movedEnough && draw.preMovePaths && (prev.tool === "select" || prev.tool === "direct-select")) {
        return {
          ...next,
          undoStack: [...next.undoStack.slice(-59), draw.preMovePaths],
          redoStack: [],
        };
      }
      return next;
    }, true);
  };

  // Draggable Option / Alt Puck handlers (hold >= 220ms releases; tap < 220ms toggles lock; drag moves puck)
  const onPuckDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const now = e.timeStamp || Date.now();
    puckDrag.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: puckPos.x,
      origY: puckPos.y,
      downAt: now,
      wasLocked: puckAltRef.current,
      moved: false,
    };
    puckAltRef.current = true;
    setPuckAlt(true);
    syncEffectiveModifiers();
  };

  const onPuckMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = puckDrag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - d.startClientX;
    const dy = d.startClientY - e.clientY;
    if (!d.moved && Math.hypot(dx, dy) > 8) {
      d.moved = true;
    }
    if (d.moved) {
      const maxW = Math.max(80, size.w - 130);
      const maxH = Math.max(80, size.h - 60);
      setPuckPos({
        x: Math.max(8, Math.min(maxW, d.origX + dx)),
        y: Math.max(8, Math.min(maxH, d.origY + dy)),
      });
    }
  };

  const onPuckUp = (e: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const d = puckDrag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    puckDrag.current = null;
    if (cancelled || d.moved) {
      puckAltRef.current = d.wasLocked;
      setPuckAlt(d.wasLocked);
      syncEffectiveModifiers();
      return;
    }
    const elapsed = (e.timeStamp || Date.now()) - d.downAt;
    const nextLocked = elapsed >= 220 ? false : !d.wasLocked;
    puckAltRef.current = nextLocked;
    setPuckAlt(nextLocked);
    syncEffectiveModifiers();
  };

  const activePath = penState.activePathId
    ? penState.paths.find((p) => p.id === penState.activePathId && !p.closed) ?? null
    : null;
  const lastActiveNode = activePath && activePath.nodes.length ? activePath.nodes[activePath.nodes.length - 1]! : null;
  const firstActiveNode = activePath && activePath.nodes.length >= 2 ? activePath.nodes[0]! : null;
  const closeHover = Boolean(
    firstActiveNode &&
      penState.hoverPos &&
      distPt(penState.hoverPos, firstActiveNode.point) <= 18 / k(),
  );
  // Auto-welding to other paths is disabled; only show close-loop cue on active Node 0.

  const transformBBox =
    penState.tool === "select" && penState.selectedNodeIds.length >= 2
      ? selectedBBox(toEditorVectorPaths(penState.paths, penState.selectedNodeIds))
      : null;

  const expandedContoursById = useMemo(() => {
    const map = new Map<string, Contour[]>();
    for (const p of penState.paths) {
      if (p.nodes.length < 2) continue;
      const st = normalizeVectorStyle(p.style);
      if (p.closed && p.nodes.length >= 3) {
        if (!st.fill && st.stroke) {
          map.set(p.id, expandStrokedPathToContour({ ...p, style: st }));
        }
      } else if (!p.closed && st.stroke) {
        map.set(p.id, expandStrokedPathToContour({ ...p, style: st }));
      }
    }
    return map;
  }, [penState.paths]);

  const rubberBandPreviewContours = useMemo(() => {
    if (!lastActiveNode || !penState.hoverPos || !penState.activeStyle.stroke) return [];
    return expandStrokedPathToContour({
      id: "__preview",
      closed: false,
      nodes: [lastActiveNode, { id: "__hover", point: penState.hoverPos, type: "corner" }],
      style: penState.activeStyle,
    });
  }, [lastActiveNode, penState.hoverPos, penState.activeStyle]);

  // Rubber-band curve from last settled node to hovering pointer
  const rubberBandD = useMemo(() => {
    if (!lastActiveNode || !penState.hoverPos || size.w === 0) return "";
    const p0x = fx(lastActiveNode.point.x);
    const p0y = fy(lastActiveNode.point.y);
    const p1x = fx(penState.hoverPos.x);
    const p1y = fy(penState.hoverPos.y);
    if (lastActiveNode.outHandle) {
      const c1x = fx(lastActiveNode.outHandle.x);
      const c1y = fy(lastActiveNode.outHandle.y);
      return `M${p0x} ${p0y}C${c1x} ${c1y} ${p1x} ${p1y} ${p1x} ${p1y}`;
    }
    return `M${p0x} ${p0y}L${p1x} ${p1y}`;
  }, [lastActiveNode, penState.hoverPos, size.w, fx, fy]);

  const selectedSet = new Set(penState.selectedNodeIds);
  const cursorStyle = penState.isSpaceHeld
    ? panDrag.current
      ? "grabbing"
      : "grab"
    : hoverCursor
      ? hoverCursor
      : penState.isCmdHeld || penState.tool === "select" || penState.tool === "direct-select"
        ? "default"
        : "crosshair";

  return (
    <div
      ref={wrapRef}
      className={cn(
        "relative h-full w-full overflow-hidden rounded-lg border bg-sheet touch-none overscroll-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]",
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        aria-label="Vector Pen canvas"
        role="img"
        className="absolute inset-0 h-full w-full touch-none overscroll-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
        style={{ width: size.w, height: size.h, cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onPointerLeave={() => commitState((prev) => penHoverMove(prev, null))}
        onWheel={(e) => {
          view.current.zoom = Math.max(0.4, Math.min(8, view.current.zoom * Math.exp(-e.deltaY * 0.0015)));
          setViewTick((t) => t + 1);
        }}
      />

      {size.w > 0 && size.h > 0 && (
        <svg viewBox={`0 0 ${size.w} ${size.h}`} className="pointer-events-none absolute inset-0 size-full select-none" aria-hidden>
          {ghost && (
            <text
              x={fx(350)}
              y={fy(0)}
              textAnchor="middle"
              fontSize={(ghostTamil ? 760 : 940) * k()}
              className={ghostTamil ? "fill-foreground font-tamil" : "fill-foreground font-serif"}
              opacity={ghostOpacity}
            >
              {ghost}
            </text>
          )}

          {/* 1. Render each path independently in creation order (solid opaque fill, no evenodd cancellation) */}
          {penState.paths.map((p) => {
            if (p.nodes.length < 2) return null;
            const st = normalizeVectorStyle(p.style);
            const isClosedFill = p.closed && p.nodes.length >= 3 && st.fill;
            const expanded = expandedContoursById.get(p.id);
            const fillD = isClosedFill
              ? penPathsToSvgD([p], (pt) => [fx(pt.x), fy(pt.y)])
              : expanded?.length
                ? toSvgD(expanded, ([x, y]) => [fx(x), fy(y)], 2)
                : "";
            const isSelectedOrActive =
              p.id === penState.activePathId || p.nodes.some((n) => selectedSet.has(n.id));
            const isGuideOnly = !st.fill && !st.stroke;

            return (
              <g key={p.id} data-testid={`pen-layer-${p.id}`}>
                {fillD && (
                  <path
                    data-testid={isClosedFill ? "pen-filled-path" : "pen-expanded-strokes"}
                    d={fillD}
                    fillRule="nonzero"
                    className={p.isCounterHole ? "fill-sheet transition-colors" : "fill-foreground transition-colors"}
                    opacity={1}
                  />
                )}
                {(isSelectedOrActive || isGuideOnly) && (
                  <path
                    d={penPathsToSvgD([p], (pt) => [fx(pt.x), fy(pt.y)])}
                    className={isGuideOnly ? "fill-none stroke-proof/55" : "fill-none stroke-proof/80"}
                    strokeWidth={1.5}
                    strokeDasharray={isGuideOnly ? "4 3" : undefined}
                  />
                )}
              </g>
            );
          })}

          {/* Live dashed rubber-band & terminal preview from last node to pointer */}
          {rubberBandPreviewContours.length > 0 && (
            <path
              d={toSvgD(rubberBandPreviewContours, ([x, y]) => [fx(x), fy(y)], 2)}
              className="fill-proof/15 stroke-proof/55"
              strokeWidth={1.25}
              strokeDasharray="4 3"
              fillRule="nonzero"
            />
          )}
          {rubberBandD && (
            <path
              d={rubberBandD}
              fill="none"
              className="stroke-proof/80"
              strokeWidth={1.5}
              strokeLinecap={penState.activeStyle.cap === "round" ? "round" : "butt"}
              strokeDasharray="4 3"
            />
          )}

          {/* Close-to-start circle ring next to Node 0 & hover badges */}
          {firstActiveNode && closeHover && (
            <circle
              cx={fx(firstActiveNode.point.x)}
              cy={fy(firstActiveNode.point.y)}
              r={10}
              fill="none"
              className="stroke-proof"
              strokeWidth={2}
            />
          )}
          {penState.hoverPos && closeHover && (
            <g transform={`translate(${fx(penState.hoverPos.x) + 13}, ${fy(penState.hoverPos.y) - 13})`}>
              <rect x={-7} y={-7} width={14} height={14} rx={3} className="fill-card/90 stroke-proof" strokeWidth={1.25} />
              <circle cx={0} cy={0} r={3.5} fill="none" className="stroke-proof" strokeWidth={1.6} />
            </g>
          )}

          {/* Marquee selection rectangle */}
          {marqueeBox && (
            <rect
              x={Math.min(fx(marqueeBox.xMin), fx(marqueeBox.xMax))}
              y={Math.min(fy(marqueeBox.yMin), fy(marqueeBox.yMax))}
              width={Math.abs(fx(marqueeBox.xMax) - fx(marqueeBox.xMin))}
              height={Math.abs(fy(marqueeBox.yMax) - fy(marqueeBox.yMin))}
              className="fill-guide/12 stroke-guide"
              strokeWidth={1.5}
              strokeDasharray="5 4"
            />
          )}

          {/* Selection Tool (V) 8-point Transform Bounding Box */}
          {transformBBox && <TransformBox bbox={transformBBox} fx={fx} fy={fy} />}

          {/* Smooth Tool (S) circular wand cursor */}
          {penState.tool === "smooth" && smoothCursor && (
            <g>
              <circle
                cx={fx(smoothCursor.pt[0])}
                cy={fy(smoothCursor.pt[1])}
                r={Math.max(6, smoothCursor.radius * k())}
                fill="none"
                className="stroke-proof/75"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
              <circle cx={fx(smoothCursor.pt[0])} cy={fy(smoothCursor.pt[1])} r={2.5} className="fill-proof" />
            </g>
          )}

          {/* Anchors & Bézier handles */}
          {penState.paths.map((path) =>
            path.nodes.map((node) => {
              const nx = fx(node.point.x);
              const ny = fy(node.point.y);
              const isNodeActive =
                selectedSet.has(node.id) ||
                path.id === penState.activePathId ||
                penState.isAltHeld ||
                penState.tool === "direct-select";
              const handleAmber = penState.isAltHeld && (selectedSet.has(node.id) || node.id === penState.activeNodeId);

              return (
                <g key={node.id}>
                  {isNodeActive && node.inHandle && (
                    <>
                      <line
                        x1={nx}
                        y1={ny}
                        x2={fx(node.inHandle.x)}
                        y2={fy(node.inHandle.y)}
                        className={handleAmber ? "stroke-amber-500" : "stroke-proof/70"}
                        strokeWidth={1.35}
                      />
                      <circle
                        cx={fx(node.inHandle.x)}
                        cy={fy(node.inHandle.y)}
                        r={4.25}
                        className={handleAmber ? "fill-amber-100 stroke-amber-500" : "fill-card stroke-proof"}
                        strokeWidth={1.5}
                      />
                    </>
                  )}
                  {isNodeActive && node.outHandle && (
                    <>
                      <line
                        x1={nx}
                        y1={ny}
                        x2={fx(node.outHandle.x)}
                        y2={fy(node.outHandle.y)}
                        className={handleAmber ? "stroke-amber-500" : "stroke-proof/70"}
                        strokeWidth={1.35}
                      />
                      <circle
                        cx={fx(node.outHandle.x)}
                        cy={fy(node.outHandle.y)}
                        r={4.25}
                        className={handleAmber ? "fill-amber-100 stroke-amber-500" : "fill-card stroke-proof"}
                        strokeWidth={1.5}
                      />
                    </>
                  )}

                  {node.type === "corner" ? (
                    <rect
                      x={nx - 4.5}
                      y={ny - 4.5}
                      width={9}
                      height={9}
                      rx={1}
                      className={selectedSet.has(node.id) ? "fill-proof stroke-sheet" : "fill-card stroke-proof"}
                      strokeWidth={1.75}
                    />
                  ) : (
                    <circle
                      cx={nx}
                      cy={ny}
                      r={4.75}
                      className={selectedSet.has(node.id) ? "fill-proof stroke-sheet" : "fill-card stroke-proof"}
                      strokeWidth={1.75}
                    />
                  )}
                </g>
              );
            }),
          )}
        </svg>
      )}

      {/* Affinity iPad Cusp / Alt HUD Badge */}
      {(fingerAltActive || penState.isAltHeld) && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-full border border-amber-500/45 bg-amber-500/15 px-3 py-1 font-mono text-xs font-semibold text-amber-600 shadow-sm backdrop-blur-sm dark:text-amber-300"
        >
          ⌥ Cusp Active
        </div>
      )}

      {/* Explicit Finish Path pill when open path is active */}
      {penState.activePathId && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2">
          <Button
            type="button"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              handleFinishPath();
            }}
            className="pointer-events-auto h-9 gap-1.5 rounded-full px-4 text-xs shadow-md touch-manipulation"
          >
            <Check className="size-3.5" />
            <span>Finish Path</span>
          </Button>
        </div>
      )}

      {/* Floating, draggable semi-transparent Option / Alt Puck */}
      <button
        type="button"
        aria-label="Option / Alt modifier puck"
        aria-pressed={penState.isAltHeld}
        style={{ left: puckPos.x, bottom: puckPos.y }}
        onPointerDown={onPuckDown}
        onPointerMove={onPuckMove}
        onPointerUp={(e) => onPuckUp(e, false)}
        onPointerCancel={(e) => onPuckUp(e, true)}
        className={cn(
          "absolute z-30 flex h-11 items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold shadow-lg backdrop-blur-md transition-colors touch-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]",
          puckAlt || penState.isAltHeld
            ? "border-amber-400 bg-amber-500/90 text-black"
            : "border-white/20 bg-neutral-900/75 text-neutral-100 hover:bg-neutral-900/90",
        )}
        title="Hold or tap for ⌥ Option / Alt (break handles / cusp). Drag to reposition."
      >
        <Move className="size-3.5 opacity-60" />
        <span>⌥ Option / Alt</span>
      </button>

      {/* Canvas zoom helpers */}
      <div className="absolute right-3 top-3 z-20 flex flex-col gap-1.5">
        <Button
          type="button"
          variant="sheet"
          size="icon"
          onClick={() => {
            view.current.zoom = Math.min(8, view.current.zoom * 1.25);
            setViewTick((t) => t + 1);
          }}
          aria-label="Zoom in"
        >
          <ZoomIn />
        </Button>
        <Button
          type="button"
          variant="sheet"
          size="icon"
          onClick={() => {
            view.current.zoom = Math.max(0.4, view.current.zoom * 0.8);
            setViewTick((t) => t + 1);
          }}
          aria-label="Zoom out"
        >
          <ZoomOut />
        </Button>
        <Button
          type="button"
          variant="sheet"
          size="icon"
          onClick={() => {
            view.current = { cx: 350, cy: VIEW_MID, zoom: 1 };
            setViewTick((t) => t + 1);
          }}
          aria-label="Reset view"
        >
          <Maximize2 />
        </Button>
      </div>
    </div>
  );
});

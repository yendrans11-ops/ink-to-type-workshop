// Square Apple Pencil / touch / mouse drawing surface spanning the whole em, with the project's metric guides.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Grid3X3, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toSvgD, type Contour } from "@/lib/typecraft/contours";
import {
  CANVAS_HEADROOM,
  CANVAS_SIDE_PAD,
  compactStroke,
  computeCombinedBounds,
  nibWidth,
  paintStroke,
  paintStrokes,
  translateUnifiedGeometry,
  unitsToPadY,
  type CaliperMode,
  type CapStyle,
  type CornerStyle,
  type SerifBracketStyle,
  type Stroke,
} from "@/lib/typecraft/drawing";
import type { Metrics } from "@/lib/typecraft/font";
import { TILE_ASCENDER, UNITS_PER_EM } from "@/lib/typecraft/trace";
import { getDrawPadReferenceFontSize } from "@/lib/typecraft/tamilScaling";
import { cn } from "@/lib/utils";
import { FittedGlyphGuide } from "./FittedGlyphGuide";
import type { NodeInspectorData } from "./NodeStylePopup";
import { DEFAULT_LASSO_THRESHOLD, resolveLasso, type CloseMode, type Point } from "@/lib/typecraft/lasso";
import { createLazyTether, stepLazyTether, type LazyTetherState } from "@/lib/typecraft/lazyTether";
import { latinLigatureByText } from "@/lib/typecraft/ligatures";
import { isSharpCorner, stabilizePencilSample, type PencilSample } from "@/lib/typecraft/pencilInput";
import {
  findCornerJoinTarget,
  fitEllipse,
  fitStraightLine,
  generateStyledQuickShapeStroke,
  HOLD_DELAY_MS,
  joinLineToStrokes,
  listQuickShapePins,
  MAX_JITTER_RADIUS,
  snapLineAngle,
  updatePolylineCornerStyle,
  updateQuickShapePin,
  type QuickShapePin,
  type StrokePoint,
} from "@/lib/typecraft/quickShape";

export type DrawTool = "pen" | "eraser" | "lasso" | "select" | "move";

type Props = {
  strokes: Stroke[];
  onStroke: (s: Stroke) => void;
  onReplaceStrokes?: (next: Stroke[]) => void;
  onReplaceGeometry?: (strokes: Stroke[], scanOutline?: Contour[] | null) => void;
  tool: DrawTool;
  brush: number;
  smooth: number;
  stabilization?: number;
  penStyle?: Stroke["penStyle"];
  nibAngle?: number;
  lassoCloseMode?: CloseMode;
  lassoThreshold?: number;
  lassoErase?: boolean;
  lazyEnabled?: boolean;
  lazyRadius?: number;
  quickShapeEnabled?: boolean;
  quickShapeHoldMs?: number;
  caliperMode?: CaliperMode;
  caliperStemWidth?: number;
  caliperBarWidth?: number;
  caliperStressDeg?: number;
  capStyle?: CapStyle;
  cornerStyle?: CornerStyle;
  onCornerStyleChange?: (c: CornerStyle) => void;
  serifBracket?: SerifBracketStyle;
  pencilOnly: boolean;
  onPencil: () => void;
  metrics: Metrics;
  ghost: string | null;
  ghostTamil?: boolean;
  ghostOpacity?: number | undefined;
  outline?: Contour[] | null;
  scanOutline?: Contour[] | null;
  bearings?: { left: number; right: number } | null;
  onUndo?: (() => void) | undefined;
  onRedo?: (() => void) | undefined;
  onToggleTool?: (() => void) | undefined;
  onSwipePrev?: (() => void) | undefined;
  onSwipeNext?: (() => void) | undefined;
  onNodeInspectorChange?: ((inspector: NodeInspectorData | null) => void) | undefined;
  className?: string;
};

const U = UNITS_PER_EM;
const PAD_X0 = -CANVAS_SIDE_PAD;
const PAD_Y0 = -CANVAS_HEADROOM;
const PAD_SPAN = U + CANVAS_HEADROOM; // 1120 × 1120 square viewport giving +120u ascender headroom (>200u above capHeight)

type DrawView = { scale: number; tx: number; ty: number };
const MIN_DRAW_ZOOM = 1;
const MAX_DRAW_ZOOM = 5;

function clampDrawView(scale: number, tx: number, ty: number, width: number, height: number): DrawView {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const s = Math.max(MIN_DRAW_ZOOM, Math.min(MAX_DRAW_ZOOM, scale));
  if (s <= 1.01) return { scale: 1, tx: 0, ty: 0 };
  return {
    scale: s,
    tx: Math.max(w * (1 - s), Math.min(0, tx)),
    ty: Math.max(h * (1 - s), Math.min(0, ty)),
  };
}

function zoomDrawView(current: DrawView, requestedScale: number, anchor: { x: number; y: number }, width: number, height: number): DrawView {
  const scale = Math.max(MIN_DRAW_ZOOM, Math.min(MAX_DRAW_ZOOM, requestedScale));
  const ratio = scale / current.scale;
  return clampDrawView(
    scale,
    anchor.x - (anchor.x - current.tx) * ratio,
    anchor.y - (anchor.y - current.ty) * ratio,
    width,
    height,
  );
}

type SnappedShapeState =
  | {
      kind: "line";
      anchor: StrokePoint;
      end: StrokePoint;
      snappedAxis: "horizontal" | "vertical" | null;
      angleRad: number;
      sourcePts: StrokePoint[];
      joinedAnchor?: boolean;
      joinedEnd?: boolean;
    }
  | {
      kind: "ellipse";
      cx: number;
      cy: number;
      baseRx: number;
      baseRy: number;
      rx: number;
      ry: number;
      rotation: number;
      isCircle: boolean;
      sourcePts: StrokePoint[];
    };

type ActiveStrokeState = {
  id: number;
  type: string;
  stroke: Stroke;
  rect: DOMRect;
  sample: PencilSample | null;
  prevSample: PencilSample | null;
  tether: LazyTetherState | null;
  stabilization: number;
  ink: string;
  holdTimer: ReturnType<typeof setTimeout> | null;
  holdAnchor: { x: number; y: number };
  snapped: SnappedShapeState | null;
};

type MoveDragState = {
  pointerId: number;
  pointerType: string;
  startClient: { x: number; y: number };
  rect: DOMRect;
  baseStrokes: Stroke[];
  baseScanOutline: Contour[] | null;
  moved: boolean;
};

const QUICKSHAPE_DRIFT_PX = MAX_JITTER_RADIUS;

function isClosedFreehandLoop(pts: number[], closeTol: number): boolean {
  const n = Math.floor(pts.length / 3);
  if (n < 4) return false;
  const x0 = pts[0]!;
  const y0 = pts[1]!;
  const xEnd = pts[(n - 1) * 3]!;
  const yEnd = pts[(n - 1) * 3 + 1]!;
  if (Math.hypot(xEnd - x0, yEnd - y0) > closeTol) return false;

  let arc = 0;
  let minX = x0, maxX = x0, minY = y0, maxY = y0;
  for (let i = 1; i < n; i++) {
    const px = pts[i * 3]!;
    const py = pts[i * 3 + 1]!;
    arc += Math.hypot(px - pts[(i - 1) * 3]!, py - pts[(i - 1) * 3 + 1]!);
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return arc >= 0.14 && maxX - minX >= 0.03 && maxY - minY >= 0.03;
}

export function DrawPad({
  strokes,
  onStroke,
  onReplaceStrokes,
  onReplaceGeometry,
  tool,
  brush,
  smooth,
  stabilization = 0.5,
  penStyle = "pen",
  nibAngle = 30,
  lassoCloseMode = "always",
  lassoThreshold = DEFAULT_LASSO_THRESHOLD,
  lassoErase = false,
  lazyEnabled = false,
  lazyRadius = 45,
  quickShapeEnabled = true,
  quickShapeHoldMs = HOLD_DELAY_MS,
  caliperMode = "off",
  caliperStemWidth = 60,
  caliperBarWidth = 20,
  caliperStressDeg = 0,
  capStyle = "flat",
  cornerStyle = "edged",
  onCornerStyleChange,
  serifBracket = "unbracketed",
  pencilOnly,
  onPencil,
  metrics,
  ghost,
  ghostTamil,
  ghostOpacity = 0.2,
  outline,
  scanOutline,
  bearings,
  onUndo,
  onRedo,
  onToggleTool,
  onSwipePrev,
  onSwipeNext,
  onNodeInspectorChange,
  className,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState(0);
  const [view, setView] = useState<DrawView>({ scale: 1, tx: 0, ty: 0 });
  const [showGrid, setShowGrid] = useState(true);
  const viewRef = useRef(view);
  viewRef.current = view;
  const active = useRef<ActiveStrokeState | null>(null);
  const moveDragRef = useRef<MoveDragState | null>(null);
  const [liveStrokes, setLiveStrokes] = useState<Stroke[] | null>(null);
  const liveStrokesRef = useRef<Stroke[] | null>(null);
  liveStrokesRef.current = liveStrokes;
  const [liveScanOutline, setLiveScanOutline] = useState<Contour[] | null | undefined>(undefined);
  const liveScanOutlineRef = useRef<Contour[] | null | undefined>(undefined);
  liveScanOutlineRef.current = liveScanOutline;
  const [isMoving, setIsMoving] = useState(false);
  const [isLetterSelected, setIsLetterSelected] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [lastJoinedIdx, setLastJoinedIdx] = useState<number | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPenTap = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastTouchDotRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const scanOutlineRef = useRef(scanOutline);
  scanOutlineRef.current = scanOutline;
  const snapConfigRef = useRef({
    tool,
    brush,
    smooth,
    penStyle,
    nibAngle,
    quickShapeEnabled,
    quickShapeHoldMs,
    caliperMode,
    caliperStemWidth,
    caliperBarWidth,
    caliperStressDeg,
    capStyle,
    cornerStyle,
    serifBracket,
  });
  snapConfigRef.current = {
    tool,
    brush,
    smooth,
    penStyle,
    nibAngle,
    quickShapeEnabled,
    quickShapeHoldMs,
    caliperMode,
    caliperStemWidth,
    caliperBarWidth,
    caliperStressDeg,
    capStyle,
    cornerStyle,
    serifBracket,
  };

  const onReplaceStrokesRef = useRef(onReplaceStrokes);
  onReplaceStrokesRef.current = onReplaceStrokes;
  const onReplaceGeometryRef = useRef(onReplaceGeometry);
  onReplaceGeometryRef.current = onReplaceGeometry;
  const onUndoRef = useRef(onUndo);
  onUndoRef.current = onUndo;
  const onRedoRef = useRef(onRedo);
  onRedoRef.current = onRedo;
  const onToggleToolRef = useRef(onToggleTool);
  onToggleToolRef.current = onToggleTool;
  const onSwipePrevRef = useRef(onSwipePrev);
  onSwipePrevRef.current = onSwipePrev;
  const onSwipeNextRef = useRef(onSwipeNext);
  onSwipeNextRef.current = onSwipeNext;

  const triggerFeedback = (msg: string) => {
    setFeedback(msg);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(null), 800);
  };

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setPx(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ink = () => (inkRef.current ? getComputedStyle(inkRef.current).color : "#000");
  const committed = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef(0);
  const ctx = () => {
    // Avoid `desynchronized: true` on transparent 2D canvases: Windows Edge/Chromium DWM swap chains
    // composite transparent regions as solid black inside `container-type: size` / `overflow-hidden`.
    const c = canvasRef.current?.getContext("2d");
    if (!c) return null;
    const dpr = window.devicePixelRatio || 1;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return c;
  };

  const applyPadTransform = (c: CanvasRenderingContext2D) => {
    c.translate((-PAD_X0 / PAD_SPAN) * px, (-PAD_Y0 / PAD_SPAN) * px);
    c.scale(U / PAD_SPAN, U / PAD_SPAN);
  };

  const redraw = (extra?: Stroke) => {
    const c = ctx();
    if (!c || !px) return;
    c.clearRect(0, 0, px, px);
    c.save();
    applyPadTransform(c);
    const current = liveStrokesRef.current ?? strokes;
    paintStrokes(c, extra ? [...current, extra] : current, px, ink());
    c.restore();
  };

  // Snapshot of the finished strokes so the live stroke repaints once per frame without redrawing everything.
  const snapshot = () => {
    const src = canvasRef.current;
    if (!src) return;
    const s = committed.current ?? document.createElement("canvas");
    s.width = src.width; s.height = src.height;
    s.getContext("2d")?.drawImage(src, 0, 0);
    committed.current = s;
  };
  const paintLive = () => {
    frame.current = 0;
    const a = active.current, c = ctx();
    if (!a || !c || !committed.current) return;
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.drawImage(committed.current, 0, 0);
    c.restore();
    c.save();
    applyPadTransform(c);

    if (a.stroke.kind === "lassoFill") {
      const pts = a.stroke.pts;
      const n = Math.floor(pts.length / 3);
      if (!n) return;
      const emPts: Point[] = [];
      for (let k = 0; k < n; k++) emPts.push([pts[k * 3]! * U, pts[k * 3 + 1]! * U]);
      const mode = a.stroke.closeMode ?? "always";
      const threshold = a.stroke.lassoThreshold ?? DEFAULT_LASSO_THRESHOLD;
      const resolved = resolveLasso(emPts, mode, threshold, a.stroke.smooth ?? 0.7);
      const startX = pts[0]! * px;
      const startY = pts[1]! * px;
      const endX = pts[(n - 1) * 3]! * px;
      const endY = pts[(n - 1) * 3 + 1]! * px;
      const gap = Math.hypot(emPts[n - 1]![0] - emPts[0]![0], emPts[n - 1]![1] - emPts[0]![1]);
      const withinThreshold = gap <= threshold;

      const drawTetherOverlay = () => {
        if (!a.tether || a.tether.radius <= 0) return;
        const tipX = (a.tether.tip.x / U) * px;
        const tipY = (a.tether.tip.y / U) * px;
        const penX = (a.tether.pen.x / U) * px;
        const penY = (a.tether.pen.y / U) * px;
        const rPx = (a.tether.radius / U) * px;
        c.save();
        c.strokeStyle = "rgba(59, 130, 246, 0.45)";
        c.lineWidth = 1.25;
        c.setLineDash([4, 4]);
        c.beginPath();
        c.arc(tipX, tipY, rPx, 0, Math.PI * 2);
        c.stroke();
        c.setLineDash([]);
        c.strokeStyle = "rgba(210, 65, 45, 0.85)";
        c.lineWidth = 1.75;
        c.beginPath();
        c.moveTo(tipX, tipY);
        c.lineTo(penX, penY);
        c.stroke();
        c.fillStyle = "rgba(210, 65, 45, 0.9)";
        c.beginPath();
        c.arc(tipX, tipY, 3, 0, Math.PI * 2);
        c.fill();
        c.restore();
      };

      if (resolved.closed && resolved.polygon.length >= 3) {
        c.save();
        c.fillStyle = a.stroke.erase ? "rgba(210, 65, 45, 0.28)" : a.ink;
        if (!a.stroke.erase) c.globalAlpha = 0.28;
        c.beginPath();
        c.moveTo((resolved.polygon[0]![0] / U) * px, (resolved.polygon[0]![1] / U) * px);
        for (let i = 1; i < resolved.polygon.length; i++) {
          c.lineTo((resolved.polygon[i]![0] / U) * px, (resolved.polygon[i]![1] / U) * px);
        }
        c.closePath();
        c.fill("nonzero");
        c.restore();

        // Dashed closing preview line from pen tip back to start point
        if (n >= 2) {
          c.save();
          c.strokeStyle = a.stroke.erase ? "rgba(210, 65, 45, 0.85)" : a.ink;
          c.globalAlpha = 0.65;
          c.lineWidth = 1.5;
          c.setLineDash([6, 5]);
          c.beginPath();
          c.moveTo(endX, endY);
          c.lineTo(startX, startY);
          c.stroke();
          c.restore();
        }
      } else {
        c.save();
        c.globalAlpha = 0.7;
        paintStroke(c, { ...a.stroke, kind: "stroke", erase: false }, px, a.ink, 0, false);
        c.restore();
      }

      // Live trace outline
      c.save();
      c.strokeStyle = a.stroke.erase ? "rgba(210, 65, 45, 0.9)" : a.ink;
      c.lineWidth = 1.5;
      c.lineJoin = "round";
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(startX, startY);
      for (let k = 1; k < n; k++) c.lineTo(pts[k * 3]! * px, pts[k * 3 + 1]! * px);
      c.stroke();
      c.restore();

      // Snap ring at start point when within threshold (or subtle start anchor when far)
      if (mode !== "off") {
        c.save();
        const activeSnap = n >= 3 && withinThreshold;
        c.strokeStyle = a.stroke.erase ? "rgba(210, 65, 45, 0.95)" : a.ink;
        c.fillStyle = activeSnap ? (a.stroke.erase ? "rgba(210, 65, 45, 0.2)" : "rgba(59, 130, 246, 0.18)") : "transparent";
        c.lineWidth = activeSnap ? 2 : 1.25;
        c.beginPath();
        c.arc(startX, startY, activeSnap ? 9 : 4, 0, Math.PI * 2);
        if (activeSnap) c.fill();
        c.stroke();
        c.restore();
      }
      drawTetherOverlay();
      c.restore();
      return;
    }

    paintStroke(c, a.stroke, px, a.ink, 0, false);
    if (snapConfigRef.current.tool === "pen" && !a.stroke.erase && !a.snapped && isClosedFreehandLoop(a.stroke.pts, joinTolerance())) {
      const nPts = Math.floor(a.stroke.pts.length / 3);
      c.save();
      c.fillStyle = a.ink;
      c.globalAlpha = 0.22;
      c.beginPath();
      c.moveTo(a.stroke.pts[0]! * px, a.stroke.pts[1]! * px);
      for (let i = 1; i < nPts; i++) c.lineTo(a.stroke.pts[i * 3]! * px, a.stroke.pts[i * 3 + 1]! * px);
      c.closePath();
      c.fill("nonzero");
      c.globalAlpha = 1;
      c.strokeStyle = "rgba(59, 130, 246, 0.9)";
      c.lineWidth = 2;
      c.beginPath();
      c.arc(a.stroke.pts[0]! * px, a.stroke.pts[1]! * px, 7, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }
    if (a.snapped) {
      c.save();
      c.strokeStyle = "rgba(59, 130, 246, 0.85)";
      c.fillStyle = "rgba(59, 130, 246, 0.9)";
      c.lineWidth = 1.5;
      c.setLineDash([5, 5]);
      if (a.snapped.kind === "line") {
        const x1 = a.snapped.anchor.x * px;
        const y1 = a.snapped.anchor.y * px;
        const x2 = a.snapped.end.x * px;
        const y2 = a.snapped.end.y * px;
        c.beginPath();
        c.moveTo(x1, y1);
        c.lineTo(x2, y2);
        c.stroke();
        c.setLineDash([]);
        for (const [hx, hy, joined] of [
          [x1, y1, !!a.snapped.joinedAnchor],
          [x2, y2, !!a.snapped.joinedEnd],
        ] as const) {
          c.save();
          if (joined) {
            c.fillStyle = "rgba(16, 185, 129, 0.95)";
            c.strokeStyle = "rgba(16, 185, 129, 0.45)";
            c.lineWidth = 4;
            c.beginPath();
            c.arc(hx, hy, 7, 0, Math.PI * 2);
            c.stroke();
          }
          c.beginPath();
          c.arc(hx, hy, joined ? 4.5 : 4, 0, Math.PI * 2);
          c.fill();
          c.restore();
        }
      } else {
        const cx = a.snapped.cx * px;
        const cy = a.snapped.cy * px;
        c.beginPath();
        c.ellipse(cx, cy, a.snapped.rx * px, a.snapped.ry * px, a.snapped.rotation, 0, Math.PI * 2);
        c.stroke();
        c.setLineDash([]);
        c.beginPath();
        c.moveTo(cx - 5, cy);
        c.lineTo(cx + 5, cy);
        c.moveTo(cx, cy - 5);
        c.lineTo(cx, cy + 5);
        c.stroke();
      }
      c.restore();
    }
    if (a.tether && a.tether.radius > 0) {
      const tipX = (a.tether.tip.x / U) * px;
      const tipY = (a.tether.tip.y / U) * px;
      const penX = (a.tether.pen.x / U) * px;
      const penY = (a.tether.pen.y / U) * px;
      const rPx = (a.tether.radius / U) * px;
      c.save();
      c.strokeStyle = "rgba(59, 130, 246, 0.45)";
      c.lineWidth = 1.25;
      c.setLineDash([4, 4]);
      c.beginPath();
      c.arc(tipX, tipY, rPx, 0, Math.PI * 2);
      c.stroke();
      c.setLineDash([]);
      c.strokeStyle = "rgba(210, 65, 45, 0.85)";
      c.lineWidth = 1.75;
      c.beginPath();
      c.moveTo(tipX, tipY);
      c.lineTo(penX, penY);
      c.stroke();
      c.fillStyle = "rgba(210, 65, 45, 0.9)";
      c.beginPath();
      c.arc(tipX, tipY, 3, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    c.restore();
  };
  const schedule = () => { if (!frame.current) frame.current = requestAnimationFrame(paintLive); };
  useEffect(() => () => {
    if (frame.current) cancelAnimationFrame(frame.current);
    if (active.current?.holdTimer) clearTimeout(active.current.holdTimer);
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !px) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(px * dpr);
    c.height = Math.round(px * dpr);
    redraw();
  }, [px]); // eslint-disable-line react-hooks/exhaustive-deps

  const displayedStrokes = liveStrokes ?? strokes;
  const displayedScanOutline = liveScanOutline !== undefined ? liveScanOutline : scanOutline;
  const combinedBounds = useMemo(
    () => computeCombinedBounds(displayedStrokes, displayedScanOutline),
    [displayedStrokes, displayedScanOutline],
  );
  const hasCombinedBounds = combinedBounds !== null;

  useEffect(() => {
    if (!active.current) redraw();
  }, [strokes, liveStrokes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tool === "move") {
      setIsLetterSelected(hasCombinedBounds);
    } else {
      setIsLetterSelected(false);
      if (moveDragRef.current || liveStrokesRef.current !== null || liveScanOutlineRef.current !== undefined || isMoving) {
        moveDragRef.current = null;
        liveStrokesRef.current = null;
        liveScanOutlineRef.current = undefined;
        setLiveStrokes(null);
        setLiveScanOutline(undefined);
        setIsMoving(false);
      }
    }
  }, [tool, hasCombinedBounds, isMoving]);

  // Multi-finger gesture listener (2-finger pan/pinch-zoom, 2-finger tap undo, 3-finger tap redo with palm rejection guard)
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    interface TouchTracking {
      startCount: number;
      maxCount: number;
      startTime: number;
      startX: number;
      startY: number;
      moved: boolean;
      pinching: boolean;
      startDist: number;
      startMidX: number;
      startMidY: number;
      lastMidX: number;
      lastMidY: number;
      maxDistDelta: number;
      startView: { scale: number; tx: number; ty: number };
    }

    let gesture: TouchTracking | null = null;
    let lastSingleTap: { x: number; y: number; time: number } | null = null;

    const pinchMetrics = (touches: TouchList, rect: DOMRect) => {
      const a = touches[0]!;
      const b = touches[1]!;
      const dx = b.clientX - a.clientX;
      const dy = b.clientY - a.clientY;
      return {
        dist: Math.hypot(dx, dy),
        midX: (a.clientX + b.clientX) / 2 - rect.left,
        midY: (a.clientY + b.clientY) / 2 - rect.top,
      };
    };

    const clampView = (scale: number, tx: number, ty: number) =>
      clampDrawView(scale, tx, ty, wrap.clientWidth || 1, wrap.clientHeight || 1);

    const onTouchStart = (e: TouchEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-draw-controls]")) return;
      const count = e.touches.length;
      if (count >= 2) {
        // Multi-touch detected! Palm rejection guard: immediately cancel and discard any in-flight touch stroke.
        if (active.current && active.current.type === "touch") {
          if (active.current.holdTimer) clearTimeout(active.current.holdTimer);
          active.current = null;
          if (frame.current) {
            cancelAnimationFrame(frame.current);
            frame.current = 0;
          }
          redraw();
        }
        if (moveDragRef.current && moveDragRef.current.pointerType === "touch") {
          moveDragRef.current = null;
          liveStrokesRef.current = null;
          liveScanOutlineRef.current = undefined;
          setLiveStrokes(null);
          setLiveScanOutline(undefined);
          setIsMoving(false);
          redraw();
        }

        const primary = e.touches[0]!;
        const rect = wrap.getBoundingClientRect();
        const pm = pinchMetrics(e.touches, rect);
        if (!gesture) {
          gesture = {
            startCount: count,
            maxCount: count,
            startTime: performance.now(),
            startX: primary.clientX,
            startY: primary.clientY,
            moved: false,
            pinching: count === 2,
            startDist: Math.max(1, pm.dist),
            startMidX: pm.midX,
            startMidY: pm.midY,
            lastMidX: pm.midX,
            lastMidY: pm.midY,
            maxDistDelta: 0,
            startView: { ...viewRef.current },
          };
        } else {
          gesture.maxCount = Math.max(gesture.maxCount, count);
          if (count === 2 && !gesture.pinching) {
            gesture.pinching = true;
            gesture.startDist = Math.max(1, pm.dist);
            gesture.startMidX = pm.midX;
            gesture.startMidY = pm.midY;
            gesture.lastMidX = pm.midX;
            gesture.lastMidY = pm.midY;
            gesture.maxDistDelta = 0;
            gesture.startView = { ...viewRef.current };
          } else if (count >= 3) {
            gesture.pinching = false;
          }
        }
        e.preventDefault();
      } else if (count === 1) {
        const primary = e.touches[0]!;
        gesture = {
          startCount: 1,
          maxCount: 1,
          startTime: performance.now(),
          startX: primary.clientX,
          startY: primary.clientY,
          moved: false,
          pinching: false,
          startDist: 1,
          startMidX: 0,
          startMidY: 0,
          lastMidX: 0,
          lastMidY: 0,
          maxDistDelta: 0,
          startView: { ...viewRef.current },
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!gesture) return;
      if (e.touches.length > gesture.maxCount) {
        gesture.maxCount = e.touches.length;
        if (gesture.maxCount >= 2 && active.current && active.current.type === "touch") {
          if (active.current.holdTimer) clearTimeout(active.current.holdTimer);
          active.current = null;
          if (frame.current) {
            cancelAnimationFrame(frame.current);
            frame.current = 0;
          }
          redraw();
        }
        if (gesture.maxCount >= 2 && moveDragRef.current && moveDragRef.current.pointerType === "touch") {
          moveDragRef.current = null;
          liveStrokesRef.current = null;
          liveScanOutlineRef.current = undefined;
          setLiveStrokes(null);
          setLiveScanOutline(undefined);
          setIsMoving(false);
          redraw();
        }
      }
      if (e.touches.length === 2 && gesture.maxCount === 2) {
        const rect = wrap.getBoundingClientRect();
        const pm = pinchMetrics(e.touches, rect);
        gesture.lastMidX = pm.midX;
        gesture.lastMidY = pm.midY;
        const midMove = Math.hypot(pm.midX - gesture.startMidX, pm.midY - gesture.startMidY);
        const distChange = Math.abs(pm.dist - gesture.startDist);
        gesture.maxDistDelta = Math.max(gesture.maxDistDelta, distChange);
        if (midMove > 14 || distChange > 14) {
          gesture.moved = true;
        }
        // Only pinch/pan if fingers separate or canvas is already zoomed in; parallel swipe advances character.
        const isParallelSwipe = viewRef.current.scale <= 1.02 && gesture.maxDistDelta < 24;
        if (gesture.moved && gesture.pinching && !isParallelSwipe) {
          const factor = pm.dist / gesture.startDist;
          const nextScale = Math.max(1, Math.min(5, gesture.startView.scale * factor));
          const ratio = nextScale / gesture.startView.scale;
          const nextTx = pm.midX - (gesture.startMidX - gesture.startView.tx) * ratio;
          const nextTy = pm.midY - (gesture.startMidY - gesture.startView.ty) * ratio;
          setView(clampView(nextScale, nextTx, nextTy));
        }
        e.preventDefault();
        return;
      }
      const primary = e.touches[0];
      if (primary) {
        const dist = Math.hypot(primary.clientX - gesture.startX, primary.clientY - gesture.startY);
        if (dist > 18) {
          gesture.moved = true;
        }
      }
      if (gesture.maxCount >= 2) {
        e.preventDefault();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!gesture) return;
      if (e.touches.length === 0) {
        const duration = performance.now() - gesture.startTime;
        const count = gesture.maxCount;
        const isTap = !gesture.moved && duration <= 250;
        const swipeDx = gesture.lastMidX - gesture.startMidX;
        const swipeDy = gesture.lastMidY - gesture.startMidY;

        if (isTap) {
          if (count === 1) {
            const now = e.timeStamp || performance.now();
            if (
              lastSingleTap &&
              now - lastSingleTap.time <= 360 &&
              Math.hypot(gesture.startX - lastSingleTap.x, gesture.startY - lastSingleTap.y) <= 44
            ) {
              lastSingleTap = null;
              e.preventDefault();
              triggerFeedback("Undo");
              onUndoRef.current?.();
              if (lastTouchDotRef.current && now - lastTouchDotRef.current.time <= 450) {
                lastTouchDotRef.current = null;
                onUndoRef.current?.();
              }
            } else {
              lastSingleTap = { x: gesture.startX, y: gesture.startY, time: now };
            }
          } else if (count === 2) {
            lastSingleTap = null;
            e.preventDefault();
            triggerFeedback("Undo");
            onUndoRef.current?.();
          } else if (count === 3) {
            lastSingleTap = null;
            e.preventDefault();
            triggerFeedback("Redo");
            onRedoRef.current?.();
          }
        } else if (
          count === 2 &&
          duration <= 450 &&
          viewRef.current.scale <= 1.02 &&
          gesture.maxDistDelta < 24 &&
          Math.abs(swipeDx) >= 65 &&
          Math.abs(swipeDx) > Math.abs(swipeDy) * 1.5
        ) {
          e.preventDefault();
          if (swipeDx < 0) {
            triggerFeedback("Next →");
            onSwipeNextRef.current?.();
          } else {
            triggerFeedback("← Prev");
            onSwipePrevRef.current?.();
          }
        }
        gesture = null;
      }
    };

    const onTouchCancel = () => {
      gesture = null;
    };

    wrap.addEventListener("touchstart", onTouchStart, { passive: false });
    wrap.addEventListener("touchmove", onTouchMove, { passive: false });
    wrap.addEventListener("touchend", onTouchEnd, { passive: false });
    wrap.addEventListener("touchcancel", onTouchCancel, { passive: false });

    return () => {
      wrap.removeEventListener("touchstart", onTouchStart);
      wrap.removeEventListener("touchmove", onTouchMove);
      wrap.removeEventListener("touchend", onTouchEnd);
      wrap.removeEventListener("touchcancel", onTouchCancel);
    };
  }, []);

  // Native non-passive wheel handling keeps trackpad pinch and mouse-wheel zoom inside the drawing pad.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onWheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-draw-controls]")) return;
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      const current = viewRef.current;
      const next = zoomDrawView(
        current,
        current.scale * Math.exp(-dy * 0.0015),
        { x: e.clientX - rect.left, y: e.clientY - rect.top },
        rect.width,
        rect.height,
      );
      viewRef.current = next;
      setView(next);
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const wrap = wrapRef.current;
    const width = wrap?.clientWidth || 1;
    const height = wrap?.clientHeight || 1;
    const current = viewRef.current;
    const next = zoomDrawView(current, current.scale * factor, { x: width / 2, y: height / 2 }, width, height);
    viewRef.current = next;
    setView(next);
  };

  const resetZoom = () => {
    const next = { scale: 1, tx: 0, ty: 0 };
    viewRef.current = next;
    setView(next);
  };

  const point = (e: { clientX: number; clientY: number; pressure: number; pointerType: string }, rect?: DOMRect) => {
    const r = rect ?? canvasRef.current?.getBoundingClientRect();
    if (!r || !r.width || !r.height) return [0, 0, 0.5] as const;
    const pressure = e.pointerType === "pen" ? e.pressure || 0.5 : 0.5;
    return [
      (PAD_X0 + ((e.clientX - r.left) / r.width) * PAD_SPAN) / U,
      (PAD_Y0 + ((e.clientY - r.top) / r.height) * PAD_SPAN) / U,
      pressure,
    ] as const;
  };

  const clearHoldTimer = (a: ActiveStrokeState | null) => {
    if (a?.holdTimer) {
      clearTimeout(a.holdTimer);
      a.holdTimer = null;
    }
  };

  const caliperLineWidth = (snappedAxis: "horizontal" | "vertical" | null) => {
    const cfg = snapConfigRef.current;
    if (cfg.caliperMode !== "locked") return cfg.brush;
    return snappedAxis === "horizontal" ? cfg.caliperBarWidth : cfg.caliperStemWidth;
  };

  const joinTolerance = () => Math.max(0.05, (snapConfigRef.current.brush / U) * 1.4);

  const buildSnappedStroke = (
    shape: "line" | "ellipse",
    geometry: { p1: StrokePoint; p2: StrokePoint } | { cx: number; cy: number; rx: number; ry: number; rotation?: number },
    thickness: number,
    sourcePts: StrokePoint[],
    contrastThickness?: number,
  ) => {
    const cfg = snapConfigRef.current;
    return generateStyledQuickShapeStroke(shape, geometry, thickness, sourcePts, {
      penStyle: cfg.penStyle,
      nibAngle: cfg.nibAngle,
      smooth: cfg.smooth,
      capStyle: cfg.capStyle,
      ...(contrastThickness !== undefined ? { contrastThickness } : null),
      ...(cfg.caliperMode === "locked" ? { serifBracket: cfg.serifBracket, stressDeg: cfg.caliperStressDeg } : null),
    });
  };

  const trySnapQuickShape = (a: ActiveStrokeState) => {
    if (active.current !== a || a.snapped) return;
    const cfg = snapConfigRef.current;
    if (!cfg.quickShapeEnabled || cfg.tool !== "pen") return;
    const raw = a.stroke.pts;
    const count = Math.floor(raw.length / 3);
    if (count < 3) return;
    const pts: StrokePoint[] = [];
    for (let i = 0; i < count; i++) {
      pts.push({ x: raw[i * 3]!, y: raw[i * 3 + 1]!, pressure: raw[i * 3 + 2]! });
    }
    const axisSnapDeg = cfg.caliperMode === "locked" ? 15 : 8;
    const tol = joinTolerance();

    const line = fitStraightLine(pts, { axisSnapDeg });
    if (line) {
      const startPt = pts[0]!;
      const endPt = pts[pts.length - 1]!;
      const sameDir = (endPt.x - startPt.x) * (line.p2.x - line.p1.x) + (endPt.y - startPt.y) * (line.p2.y - line.p1.y) >= 0;
      const orderedPts = sameDir ? pts : pts.slice().reverse();
      let anchor = sameDir ? line.p1 : line.p2;
      let end = sameDir ? line.p2 : line.p1;
      const canJoinCorners = cfg.penStyle === "pen";
      const anchorHit = canJoinCorners ? findCornerJoinTarget(strokesRef.current, anchor, tol) : null;
      if (anchorHit) {
        anchor = { x: anchorHit.x, y: anchorHit.y, pressure: 0.5 };
      }
      const endHit = canJoinCorners && !anchorHit ? findCornerJoinTarget(strokesRef.current, end, tol) : null;
      if (endHit) {
        end = { x: endHit.x, y: endHit.y, pressure: 0.5 };
      }
      const snappedAfterJoin = snapLineAngle(Math.atan2(end.y - anchor.y, end.x - anchor.x), axisSnapDeg);
      const w = caliperLineWidth(snappedAfterJoin.snappedAxis);
      a.snapped = {
        kind: "line",
        anchor,
        end,
        snappedAxis: snappedAfterJoin.snappedAxis,
        angleRad: snappedAfterJoin.angleRad,
        sourcePts: orderedPts,
        joinedAnchor: !!anchorHit,
        joinedEnd: !!endHit,
      };
      a.stroke = buildSnappedStroke("line", { p1: anchor, p2: end }, w, orderedPts);
      try { navigator.vibrate?.(15); } catch { /* ignore unsupported vibrate */ }
      triggerFeedback(
        anchorHit || endHit
          ? `Corner Joined · ${w}u`
          : snappedAfterJoin.snappedAxis === "horizontal"
            ? `Snapped · Horizontal (${w}u)`
            : snappedAfterJoin.snappedAxis === "vertical"
              ? `Snapped · Vertical (${w}u)`
              : `Snapped · Line (${w}u)`,
      );
      schedule();
      return;
    }

    const ellipse = fitEllipse(pts, { axisSnapDeg });
    if (ellipse) {
      const stemW = cfg.caliperMode === "locked" ? cfg.caliperStemWidth : cfg.brush;
      const contrastW = cfg.caliperMode === "locked" ? cfg.caliperBarWidth : undefined;
      a.snapped = {
        kind: "ellipse",
        cx: ellipse.cx,
        cy: ellipse.cy,
        baseRx: ellipse.rx,
        baseRy: ellipse.ry,
        rx: ellipse.rx,
        ry: ellipse.ry,
        rotation: ellipse.rotation,
        isCircle: ellipse.isCircle,
        sourcePts: pts,
      };
      a.stroke = buildSnappedStroke("ellipse", ellipse, stemW, pts, contrastW);
      try { navigator.vibrate?.(15); } catch { /* ignore unsupported vibrate */ }
      triggerFeedback(ellipse.isCircle ? "Circle Snapped" : "Oval Snapped");
      schedule();
    }
  };

  const restartHoldTimer = (a: ActiveStrokeState) => {
    clearHoldTimer(a);
    const cfg = snapConfigRef.current;
    if (!cfg.quickShapeEnabled || cfg.tool !== "pen") return;
    a.holdTimer = setTimeout(() => trySnapQuickShape(a), cfg.quickShapeHoldMs);
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "touch" && pencilOnly) return;
    // A resting palm reports a large contact area; a fingertip is small.
    if (e.pointerType === "touch" && Math.max(e.width, e.height) > 40) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType === "pen") {
      onPencil();
      // A palm that landed first is not a stroke.
      if (active.current && active.current.type === "touch") {
        const old = active.current;
        clearHoldTimer(old);
        active.current = null;
        try { e.currentTarget.releasePointerCapture(old.id); } catch { /* already released */ }
        redraw();
      }
    }
    if (active.current) {
      if (e.pointerType === "touch" && active.current.type === "touch") {
        const old = active.current;
        clearHoldTimer(old);
        active.current = null;
        try { e.currentTarget.releasePointerCapture(old.id); } catch { /* already released */ }
        redraw();
      }
      return;
    }
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const [x, y, rawPressure] = point(e, rect);
    if (tool === "move") {
      if (moveDragRef.current) {
        if (e.pointerType === "pen" && moveDragRef.current.pointerType === "touch") {
          moveDragRef.current = null;
          liveStrokesRef.current = null;
          liveScanOutlineRef.current = undefined;
          setLiveStrokes(null);
          setLiveScanOutline(undefined);
          setIsMoving(false);
        } else {
          return;
        }
      }
      e.preventDefault();
      if (!combinedBounds) {
        setIsLetterSelected(false);
        return;
      }
      const margin = (24 / Math.max(1, rect.width)) * (PAD_SPAN / U);
      const inside =
        x >= combinedBounds.minX - margin &&
        x <= combinedBounds.maxX + margin &&
        y >= combinedBounds.minY - margin &&
        y <= combinedBounds.maxY + margin;
      if (!inside) {
        setIsLetterSelected(false);
        return;
      }
      setIsLetterSelected(true);
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        /* ignore unsupported capture */
      }
      setHover(null);
      setSelectedPinId(null);
      const baseStrokes = strokesRef.current;
      const baseScanOutline = scanOutlineRef.current ? structuredClone(scanOutlineRef.current) : null;
      moveDragRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startClient: { x: e.clientX, y: e.clientY },
        rect,
        baseStrokes,
        baseScanOutline,
        moved: false,
      };
      liveStrokesRef.current = baseStrokes;
      liveScanOutlineRef.current = baseScanOutline;
      setLiveStrokes(baseStrokes);
      setLiveScanOutline(baseScanOutline);
      setIsMoving(true);
      return;
    }
    if (tool === "select") {
      // In Select mode, clicking near an endpoint/corner pin opens its popup; clicking empty pad closes it.
      const hitTol = Math.max(0.03, (28 / Math.max(1, rect.width)) * (PAD_SPAN / U));
      let bestPin: QuickShapePin | null = null;
      let bestDist = Infinity;
      for (const pin of listQuickShapePins(strokes)) {
        const d = Math.hypot(pin.x - x, pin.y - y);
        if (d <= hitTol && d < bestDist) {
          bestDist = d;
          bestPin = pin;
        }
      }
      setSelectedPinId(bestPin ? bestPin.id : null);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const locked = tool === "pen" && caliperMode === "locked";
    const pressure = locked ? 0.5 : rawPressure;
    const stroke: Stroke = tool === "lasso"
      ? {
          kind: "lassoFill",
          closeMode: lassoCloseMode,
          lassoThreshold,
          size: brush,
          erase: lassoErase || e.altKey,
          penStyle,
          smooth,
          pts: [x, y, rawPressure],
        }
      : {
          kind: "stroke",
          size: locked ? caliperStemWidth : brush,
          erase: tool === "eraser",
          penStyle: tool === "eraser" ? "pen" : penStyle,
          ...(tool === "pen" && penStyle === "flat" ? { nibAngle } : null),
          ...(locked ? { capStyle } : null),
          smooth,
          pts: [x, y, pressure],
        };
    setHover(null);
    setSelectedPinId(null);
    snapshot();
    const tether = lazyEnabled && lazyRadius > 0 ? createLazyTether(x * U, y * U, pressure, lazyRadius) : null;
    const initialSample = { x, y, pressure, time: e.timeStamp };
    const nextActive: ActiveStrokeState = {
      id: e.pointerId,
      type: e.pointerType,
      stroke,
      rect,
      sample: initialSample,
      prevSample: null,
      tether,
      stabilization,
      ink: ink(),
      holdTimer: null,
      holdAnchor: { x: e.clientX, y: e.clientY },
      snapped: null,
    };
    active.current = nextActive;
    restartHoldTimer(nextActive);
    schedule();
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = moveDragRef.current;
    if (drag) {
      if (drag.pointerId !== e.pointerId) return;
      e.preventDefault();
      const dx = drag.rect.width ? (e.clientX - drag.startClient.x) / (drag.rect.width * (U / PAD_SPAN)) : 0;
      const dy = drag.rect.height ? (e.clientY - drag.startClient.y) / (drag.rect.height * (U / PAD_SPAN)) : 0;
      if (Math.hypot(dx, dy) > 0.002) drag.moved = true;
      const { strokes: nextStrokes, scanOutline: nextScanOutline } = translateUnifiedGeometry(
        drag.baseStrokes,
        drag.baseScanOutline,
        dx,
        dy,
      );
      liveStrokesRef.current = nextStrokes;
      liveScanOutlineRef.current = nextScanOutline;
      setLiveStrokes(nextStrokes);
      setLiveScanOutline(nextScanOutline);
      return;
    }
    const a = active.current;
    if (!a) {
      // Hover ring only while not drawing, so React never re-renders mid-stroke.
      if (e.pointerType !== "touch") {
        const [x, y] = point(e);
        setHover({ x, y });
      }
      return;
    }
    if (a.id !== e.pointerId) return;
    e.preventDefault();

    if (a.snapped) {
      const [x, y] = point(e, a.rect);
      const cfg = snapConfigRef.current;
      const axisSnapDeg = cfg.caliperMode === "locked" ? 15 : 8;
      if (a.snapped.kind === "line") {
        const anchor = a.snapped.anchor;
        const canJoinCorners = cfg.penStyle === "pen";
        const hit = canJoinCorners && !a.snapped.joinedAnchor ? findCornerJoinTarget(strokesRef.current, { x, y }, joinTolerance() * 0.85) : null;
        if (hit && Math.hypot(hit.x - anchor.x, hit.y - anchor.y) > 0.01) {
          const end: StrokePoint = { x: hit.x, y: hit.y, pressure: 0.5 };
          const snapped = snapLineAngle(Math.atan2(end.y - anchor.y, end.x - anchor.x), axisSnapDeg);
          a.snapped.end = end;
          a.snapped.joinedEnd = true;
          a.snapped.snappedAxis = snapped.snappedAxis;
          a.snapped.angleRad = snapped.angleRad;
          a.stroke = buildSnappedStroke("line", { p1: anchor, p2: end }, caliperLineWidth(snapped.snappedAxis), a.snapped.sourcePts);
        } else {
          const dist = Math.hypot(x - anchor.x, y - anchor.y);
          if (dist > 0.005) {
            const snapped = snapLineAngle(Math.atan2(y - anchor.y, x - anchor.x), axisSnapDeg);
            const end: StrokePoint = {
              x: anchor.x + snapped.ux * dist,
              y: anchor.y + snapped.uy * dist,
              pressure: 0.5,
            };
            a.snapped.end = end;
            a.snapped.joinedEnd = false;
            a.snapped.snappedAxis = snapped.snappedAxis;
            a.snapped.angleRad = snapped.angleRad;
            a.stroke = buildSnappedStroke("line", { p1: anchor, p2: end }, caliperLineWidth(snapped.snappedAxis), a.snapped.sourcePts);
          }
        }
      } else {
        const dx = x - a.snapped.cx;
        const dy = y - a.snapped.cy;
        const cosR = Math.cos(a.snapped.rotation);
        const sinR = Math.sin(a.snapped.rotation);
        const du = dx * cosR + dy * sinR;
        const dv = -dx * sinR + dy * cosR;
        const dLen = Math.hypot(du, dv);
        if (dLen > 0.015) {
          let nextRx = a.snapped.baseRx;
          let nextRy = a.snapped.baseRy;
          if (a.snapped.isCircle) {
            nextRx = dLen;
            nextRy = dLen;
          } else {
            const rAtAngle = 1 / Math.hypot((du / dLen) / a.snapped.baseRx, (dv / dLen) / a.snapped.baseRy);
            const scale = dLen / rAtAngle;
            const wu = (du / dLen) * (du / dLen);
            const wv = (dv / dLen) * (dv / dLen);
            nextRx = Math.max(0.015, a.snapped.baseRx * (1 + (scale - 1) * (0.35 + 0.65 * wu)));
            nextRy = Math.max(0.015, a.snapped.baseRy * (1 + (scale - 1) * (0.35 + 0.65 * wv)));
          }
          a.snapped.rx = nextRx;
          a.snapped.ry = nextRy;
          const stemW = cfg.caliperMode === "locked" ? cfg.caliperStemWidth : cfg.brush;
          const contrastW = cfg.caliperMode === "locked" ? cfg.caliperBarWidth : undefined;
          a.stroke = buildSnappedStroke(
            "ellipse",
            { cx: a.snapped.cx, cy: a.snapped.cy, rx: nextRx, ry: nextRy, rotation: a.snapped.rotation },
            stemW,
            a.snapped.sourcePts,
            contrastW,
          );
        }
      }
      schedule();
      return;
    }

    if (Math.hypot(e.clientX - a.holdAnchor.x, e.clientY - a.holdAnchor.y) > QUICKSHAPE_DRIFT_PX) {
      a.holdAnchor = { x: e.clientX, y: e.clientY };
      restartHoldTimer(a);
    }

    const st = a.stroke;
    const locked = snapConfigRef.current.tool === "pen" && snapConfigRef.current.caliperMode === "locked";
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      let [x, y, p] = point({ ...ev, clientX: ev.clientX, clientY: ev.clientY, pressure: ev.pressure, pointerType: a.type }, a.rect);
      if (a.type === "pen") {
        const cornerTurn = !!(a.prevSample && a.sample && isSharpCorner(a.prevSample, a.sample, { x, y }));
        const sample = stabilizePencilSample(a.sample, { x, y, pressure: ev.pressure, time: ev.timeStamp }, a.stabilization, a.prevSample);
        if (sample === a.sample) continue;
        a.prevSample = a.sample;
        a.sample = sample;
        x = sample.x; y = sample.y; p = locked ? 0.5 : sample.pressure;
        if (cornerTurn && st.pts.length >= 6) {
          const prevX = st.pts[st.pts.length - 3]!;
          const prevY = st.pts[st.pts.length - 2]!;
          if (Math.hypot(a.prevSample!.x - prevX, a.prevSample!.y - prevY) > 1e-4) {
            st.pts[st.pts.length - 3] = a.prevSample!.x;
            st.pts[st.pts.length - 2] = a.prevSample!.y;
          }
        }
      } else {
        const nPts = st.pts.length;
        if (nPts >= 6) {
          const p2 = { x: st.pts[nPts - 6]!, y: st.pts[nPts - 5]! };
          const p1 = { x: st.pts[nPts - 3]!, y: st.pts[nPts - 2]! };
          if (isSharpCorner(p2, p1, { x, y })) {
            a.prevSample = { x: p1.x, y: p1.y, pressure: st.pts[nPts - 1]!, time: ev.timeStamp };
            a.sample = { x, y, pressure: p, time: ev.timeStamp };
          }
        }
      }
      if (a.tether) {
        const step = stepLazyTether(a.tether, x * U, y * U, p);
        a.tether = step.state;
        if (!step.moved) continue;
        x = step.state.tip.x / U;
        y = step.state.tip.y / U;
        p = locked ? 0.5 : step.state.tip.pressure;
      }
      const n = st.pts.length;
      const prevX = st.pts[n - 3] ?? x, prevY = st.pts[n - 2] ?? y, prevP = st.pts[n - 1] ?? p;
      if (Math.hypot(x - prevX, y - prevY) < 0.0003) continue;
      st.pts.push(x, y, locked ? 0.5 : a.type === "pen" ? p : prevP + (p - prevP) * 0.35);
    }
    schedule();
  };

  const finish = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const drag = moveDragRef.current;
    if (drag) {
      if (drag.pointerId !== e.pointerId) return;
      const committedStrokes = liveStrokesRef.current ?? drag.baseStrokes;
      const committedScanOutline = liveScanOutlineRef.current;
      moveDragRef.current = null;
      liveStrokesRef.current = null;
      liveScanOutlineRef.current = undefined;
      setLiveStrokes(null);
      setLiveScanOutline(undefined);
      setIsMoving(false);
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        /* already released */
      }
      if (!cancelled && drag.moved) {
        if (onReplaceGeometryRef.current) {
          onReplaceGeometryRef.current(committedStrokes, committedScanOutline);
        } else if (onReplaceStrokesRef.current) {
          onReplaceStrokesRef.current(committedStrokes);
        }
      } else {
        redraw();
      }
      return;
    }
    const a = active.current;
    if (!a || a.id !== e.pointerId) return;
    clearHoldTimer(a);
    let skipCommit = false;
    if (!cancelled) {
      // Preserve snapped geometry or the Lazy tether tip / filtered Pencil tip.
      if (!a.snapped && !a.tether) {
        const [x, y] = a.type === "pen" && a.sample ? [a.sample.x, a.sample.y] : point(e, a.rect);
        const n = a.stroke.pts.length;
        a.stroke.pts.push(x, y, a.stroke.pts[n - 1] ?? 0.5);
      }
      const n = a.stroke.pts.length;
      const startX = a.stroke.pts[0] ?? 0;
      const startY = a.stroke.pts[1] ?? 0;
      const endX = a.stroke.pts[n - 3] ?? startX;
      const endY = a.stroke.pts[n - 2] ?? startY;
      const isShortTap = n <= 6 && Math.hypot(endX - startX, endY - startY) < 0.015;

      if (!a.snapped && a.type === "pen") {
        const now = performance.now();
        if (isShortTap && lastPenTap.current && (now - lastPenTap.current.time < 350) && Math.hypot(startX - lastPenTap.current.x, startY - lastPenTap.current.y) < 0.03) {
          lastPenTap.current = null;
          triggerFeedback(tool === "pen" ? "Eraser" : "Pen");
          onToggleToolRef.current?.();
        } else if (isShortTap) {
          lastPenTap.current = { x: startX, y: startY, time: now };
        }
      } else if (a.type === "touch") {
        const now = e.timeStamp || performance.now();
        if (
          isShortTap &&
          lastTouchDotRef.current &&
          now - lastTouchDotRef.current.time <= 360 &&
          Math.hypot(startX - lastTouchDotRef.current.x, startY - lastTouchDotRef.current.y) <= 0.045
        ) {
          // Second quick finger tap is double-tap undo, not a stray dot
          skipCommit = true;
        } else if (isShortTap) {
          lastTouchDotRef.current = { x: startX, y: startY, time: now };
        } else {
          lastTouchDotRef.current = null;
        }
      }
    }
    active.current = null;
    if (frame.current) { cancelAnimationFrame(frame.current); frame.current = 0; }
    if (cancelled || skipCommit) return redraw();
    if (a.stroke.quickShape?.type === "line" && onReplaceStrokes) {
      const joined = joinLineToStrokes(strokes, a.stroke, joinTolerance(), snapConfigRef.current.cornerStyle);
      if (joined) {
        const joinedStroke = joined.strokes[joined.joinedIndex];
        const didFill = joinedStroke?.quickShape?.type === "polyline" && Boolean(joinedStroke.quickShape.filled);
        setLastJoinedIdx(joined.joinedIndex);
        triggerFeedback(didFill ? "Shape Filled" : `Joined · ${snapConfigRef.current.cornerStyle} corner`);
        onReplaceStrokes(joined.strokes.map(compactStroke));
        return;
      }
    }
    let finalStroke = a.stroke;
    if (snapConfigRef.current.tool === "pen" && !a.stroke.erase) {
      if (a.stroke.quickShape?.type === "ellipse" && snapConfigRef.current.caliperMode !== "locked") {
        finalStroke = { ...a.stroke, quickShape: { ...a.stroke.quickShape, filled: true } };
        triggerFeedback("Shape Filled");
      } else if (!a.snapped && isClosedFreehandLoop(a.stroke.pts, joinTolerance())) {
        finalStroke = {
          ...a.stroke,
          kind: "lassoFill",
          closeMode: "always",
          lassoThreshold: Math.max(40, Math.round(joinTolerance() * U)),
        };
        triggerFeedback("Shape Filled");
      }
    }
    onStroke(compactStroke(finalStroke));
  };

  const lines = [
    { key: "ascender", label: "Upper hook", v: metrics.ascender, strong: false },
    { key: "cap", label: "Cap / Consonant", v: metrics.capHeight, strong: false },
    { key: "x", label: "x-height", v: metrics.xHeight, strong: false },
    { key: "base", label: "Baseline", v: 0, strong: true },
    { key: "desc", label: "Descender", v: metrics.descender, strong: false },
  ].map((l) => ({ ...l, y: unitsToPadY(l.v) * U }));

  const m = 24;
  const gridSteps = Array.from({ length: 12 }, (_, i) => i * 100 - 100);
  const xMinPad = PAD_X0;
  const xMaxPad = PAD_X0 + PAD_SPAN;
  const yMinPad = PAD_Y0;
  const yMaxPad = PAD_Y0 + PAD_SPAN;
  const nib = ((tool === "pen" && caliperMode === "locked" ? caliperStemWidth : nibWidth(brush, 0.5)) / U) * 100;
  const latinLig = !ghostTamil && ghost ? latinLigatureByText(ghost) : undefined;
  const joinBridgeY = unitsToPadY(metrics.xHeight) * U;
  const activeJoinedIdx =
    lastJoinedIdx !== null && strokes[lastJoinedIdx]?.quickShape?.type === "polyline"
      ? lastJoinedIdx
      : (() => {
          for (let i = strokes.length - 1; i >= 0; i--) {
            if (strokes[i]?.quickShape?.type === "polyline") return i;
          }
          return null;
        })();
  const activeJoinedStroke = activeJoinedIdx !== null ? strokes[activeJoinedIdx] : undefined;
  const activeCornerStyle =
    activeJoinedStroke?.quickShape?.type === "polyline" ? activeJoinedStroke.quickShape.cornerStyle : cornerStyle;
  const quickPins: QuickShapePin[] = onReplaceStrokes && tool === "select" ? listQuickShapePins(strokes) : [];
  const selectedPin = selectedPinId && tool === "select" ? quickPins.find((p) => p.id === selectedPinId) ?? null : null;

  const pinId = selectedPin?.id ?? null;
  const pinStrokeIdx = selectedPin?.strokeIndex ?? -1;
  const pinKind = selectedPin?.kind ?? null;
  const pinCornerIdx = selectedPin?.cornerIndex;
  const pinWidth = selectedPin?.width ?? 0;
  const pinTerminal = selectedPin?.terminalStyle;
  const pinCorner = selectedPin?.cornerStyle;

  const onCornerStyleChangeRef = useRef(onCornerStyleChange);
  onCornerStyleChangeRef.current = onCornerStyleChange;
  const onInspectorRef = useRef(onNodeInspectorChange);
  onInspectorRef.current = onNodeInspectorChange;

  useEffect(() => {
    const cb = onInspectorRef.current;
    if (!cb) return;
    if (tool !== "select" || !pinId || !pinKind || pinStrokeIdx < 0 || !onReplaceStrokesRef.current) {
      cb(null);
      return;
    }
    cb({
      title: pinKind === "corner" ? "Corner Joint" : pinKind === "start" ? "Stroke Start" : "Stroke End",
      isTerminal: pinKind !== "corner",
      isCorner: pinKind === "corner",
      width: pinWidth,
      ...(pinTerminal ? { terminalStyle: pinTerminal } : null),
      ...(pinCorner ? { cornerStyle: pinCorner } : null),
      onTerminalStyleChange: (terminalStyle) =>
        onReplaceStrokesRef.current?.(updateQuickShapePin(strokesRef.current, pinStrokeIdx, pinKind, pinCornerIdx, { terminalStyle })),
      onCornerStyleChange: (cs) => {
        onCornerStyleChangeRef.current?.(cs);
        onReplaceStrokesRef.current?.(updateQuickShapePin(strokesRef.current, pinStrokeIdx, pinKind, pinCornerIdx, { cornerStyle: cs }));
      },
      onWidthChange: (width) =>
        onReplaceStrokesRef.current?.(updateQuickShapePin(strokesRef.current, pinStrokeIdx, pinKind, pinCornerIdx, { width })),
      onClose: () => setSelectedPinId(null),
    });
  }, [tool, pinId, pinStrokeIdx, pinKind, pinCornerIdx, pinWidth, pinTerminal, pinCorner]);

  useEffect(() => () => onInspectorRef.current?.(null), []);

  return (
    <div ref={wrapRef} className={cn("relative aspect-square w-full touch-none select-none overflow-hidden overscroll-none rounded-xl border-2 bg-sheet shadow-sheet [-webkit-touch-callout:none] [-webkit-user-select:none]", className)}>
      <span ref={inkRef} className="hidden text-ink" aria-hidden />
      <div
        className="absolute inset-0 origin-top-left touch-none select-none [-webkit-user-select:none]"
        style={view.scale !== 1 || view.tx !== 0 || view.ty !== 0 ? { transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` } : undefined}
      >
        <svg viewBox={`${PAD_X0} ${PAD_Y0} ${PAD_SPAN} ${PAD_SPAN}`} className="absolute inset-0 size-full" aria-hidden>
          <path d={`M${xMinPad} ${yMinPad}H${xMaxPad}V${yMaxPad}H${xMinPad}Z M${xMinPad + m} ${yMinPad + m}V${yMaxPad - m}H${xMaxPad - m}V${yMinPad + m}Z`} fillRule="evenodd" className="fill-muted/70" />
          {showGrid && (
            <g data-testid="drawing-grid">
              {gridSteps.map((t) => (
                <g key={`grid-${t}`} className={t % 500 === 0 ? "stroke-muted-foreground/25" : "stroke-muted-foreground/15"} strokeWidth={t % 500 === 0 ? 1.5 : 0.75}>
                  <line x1={t} x2={t} y1={yMinPad} y2={yMaxPad} />
                  <line x1={xMinPad} x2={xMaxPad} y1={t} y2={t} />
                </g>
              ))}
              {gridSteps.map((t) => (
                <line key={`tick-${t}`} x1={xMinPad} x2={xMinPad + (t % 500 === 0 ? 18 : 10)} y1={unitsToPadY(TILE_ASCENDER - t) * U} y2={unitsToPadY(TILE_ASCENDER - t) * U} className="stroke-muted-foreground/40" strokeWidth={1.5} />
              ))}
              <line x1={U / 2} x2={U / 2} y1={yMinPad + m} y2={yMaxPad - m} className="stroke-guide-soft" strokeWidth={1.5} strokeDasharray="6 10" />
              {latinLig && (
                <g aria-hidden>
                  {/* Dual-character rhythm guides & organic crossbar/join bridge for Anti-Robot ligatures */}
                  <line x1={U * 0.25} x2={U * 0.25} y1={yMinPad + m} y2={yMaxPad - m} className="stroke-guide-soft/60" strokeWidth={1.25} strokeDasharray="4 10" />
                  <line x1={U * 0.75} x2={U * 0.75} y1={yMinPad + m} y2={yMaxPad - m} className="stroke-guide-soft/60" strokeWidth={1.25} strokeDasharray="4 10" />
                  <path
                    d={`M${U * 0.3} ${joinBridgeY} Q${U * 0.5} ${joinBridgeY - 48} ${U * 0.7} ${joinBridgeY}`}
                    fill="none"
                    className="stroke-proof/45"
                    strokeWidth={2.5}
                    strokeDasharray="10 8"
                  />
                </g>
              )}
              {lines.map((l) => (
                <line key={l.key} x1={xMinPad} x2={xMaxPad} y1={l.y} y2={l.y} className={l.strong ? "stroke-guide" : "stroke-guide-soft"} strokeWidth={l.strong ? 4 : 2.5} strokeDasharray={l.strong || l.key === "ascender" || l.key === "desc" ? undefined : "14 12"} />
              ))}
            </g>
          )}
          {ghost && (
            <FittedGlyphGuide
              text={ghost}
              baseline={unitsToPadY(0) * U}
              fontSize={getDrawPadReferenceFontSize(ghost, !!ghostTamil)}
              tamil={!!ghostTamil}
              headroomTop={PAD_Y0 + 36}
              className="fill-foreground"
              opacity={ghostOpacity}
            />
          )}
        </svg>
        {displayedScanOutline && (
          <svg viewBox={`${PAD_X0} ${PAD_Y0} ${PAD_SPAN} ${PAD_SPAN}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden>
            <path data-testid="scan-ink" d={toSvgD(displayedScanOutline, ([x, y]) => [x, TILE_ASCENDER - y], 1)} className="fill-foreground stroke-none" fillRule="nonzero" />
          </svg>
        )}
        <canvas
          ref={canvasRef}
          className={cn(
            "absolute inset-0 size-full touch-none overscroll-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]",
            tool === "eraser"
              ? "cursor-cell"
              : tool === "select"
                ? "cursor-default"
                : tool === "move"
                  ? isMoving
                    ? "cursor-grabbing"
                    : isLetterSelected
                      ? "cursor-grab"
                      : "cursor-default"
                  : "cursor-crosshair",
          )}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={(e) => finish(e, false)}
          onPointerCancel={(e) => finish(e, true)}
          onPointerLeave={() => setHover(null)}
          aria-label="Drawing pad"
          role="img"
        />
        <svg viewBox={`${PAD_X0} ${PAD_Y0} ${PAD_SPAN} ${PAD_SPAN}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          {!isMoving && !displayedScanOutline && outline && outline.length > 0 && (
            <path d={toSvgD(outline, ([x, y]) => [x, TILE_ASCENDER - y], 1)} className={displayedStrokes.length ? "fill-proof/10 stroke-proof" : "fill-foreground stroke-none"} strokeWidth={2.5} fillRule="nonzero" />
          )}
          {bearings && (
            <g className="stroke-proof" strokeWidth={2} strokeDasharray="4 8">
              <line x1={bearings.left} x2={bearings.left} y1={yMinPad + m} y2={yMaxPad - m} />
              <line x1={bearings.right} x2={bearings.right} y1={yMinPad + m} y2={yMaxPad - m} />
            </g>
          )}
          {tool === "move" && isLetterSelected && combinedBounds && (
            <g data-testid="move-bounds" className="pointer-events-none" aria-hidden>
              <rect
                x={combinedBounds.minX * U}
                y={combinedBounds.minY * U}
                width={Math.max(1, (combinedBounds.maxX - combinedBounds.minX) * U)}
                height={Math.max(1, (combinedBounds.maxY - combinedBounds.minY) * U)}
                className="fill-proof/5 stroke-proof"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                rx={3}
              />
              {/* Corner handle dots */}
              {(
                [
                  [combinedBounds.minX, combinedBounds.minY],
                  [combinedBounds.maxX, combinedBounds.minY],
                  [combinedBounds.minX, combinedBounds.maxY],
                  [combinedBounds.maxX, combinedBounds.maxY],
                ] as const
              ).map(([hx, hy], idx) => (
                <rect
                  key={idx}
                  x={hx * U - 4}
                  y={hy * U - 4}
                  width={8}
                  height={8}
                  className="fill-sheet stroke-proof"
                  strokeWidth={1.5}
                />
              ))}
            </g>
          )}
          {hover && !active.current && tool !== "select" && tool !== "move" && (
            tool === "pen" && penStyle === "flat" ? (
              <line
                x1={hover.x * U - Math.cos((nibAngle * Math.PI) / 180) * Math.max(8, (nib / 100) * U * 0.65)}
                y1={hover.y * U - Math.sin((nibAngle * Math.PI) / 180) * Math.max(8, (nib / 100) * U * 0.65)}
                x2={hover.x * U + Math.cos((nibAngle * Math.PI) / 180) * Math.max(8, (nib / 100) * U * 0.65)}
                y2={hover.y * U + Math.sin((nibAngle * Math.PI) / 180) * Math.max(8, (nib / 100) * U * 0.65)}
                className="stroke-ink/60"
                strokeWidth={Math.max(4, (nib / 100) * U * 0.14)}
                strokeLinecap="butt"
              />
            ) : (
              <circle
                cx={hover.x * U}
                cy={hover.y * U}
                r={tool === "lasso" ? 6 : Math.max(2, (nib / 100) * U * 0.5)}
                className={tool === "eraser" || (tool === "lasso" && lassoErase) ? "fill-none stroke-destructive" : "fill-none stroke-ink/40"}
                strokeWidth={1.5}
              />
            )
          )}
        </svg>
        {quickPins.map((pin) => {
          const leftPct = ((pin.x * U - PAD_X0) / PAD_SPAN) * 100;
          const topPct = ((pin.y * U - PAD_Y0) / PAD_SPAN) * 100;
          const selected = selectedPinId === pin.id;
          return (
            <button
              key={pin.id}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedPinId(selected ? null : pin.id);
              }}
              style={{ left: `${leftPct}%`, top: `${topPct}%` }}
              className={cn(
                "absolute z-20 -translate-x-1/2 -translate-y-1/2 transition-transform touch-manipulation",
                pin.kind === "corner" ? "size-3 rotate-45 rounded-[2px]" : "size-3 rounded-full",
                selected
                  ? "scale-125 border-2 border-white bg-primary ring-2 ring-primary/50"
                  : "border border-white/90 bg-blue-500/85 hover:scale-125 hover:bg-primary",
              )}
              aria-label={pin.kind === "corner" ? "Edit corner joint" : `Edit stroke ${pin.kind} endpoint`}
              title={pin.kind === "corner" ? "Click to change corner (Edged / Rounded / Slab)" : "Click to change end (Sans / Serif / Slab)"}
            />
          );
        })}
      </div>
      <div
        data-draw-controls="true"
        role="group"
        aria-label="Drawing view controls"
        className="absolute left-3 top-3 z-30 flex items-center gap-1 rounded-xl border border-border/80 bg-background/95 p-1 shadow-md backdrop-blur"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <Button type="button" variant="ghost" size="icon" className="size-11" onClick={() => zoomBy(0.8)} disabled={view.scale <= MIN_DRAW_ZOOM} aria-label="Zoom out" title="Zoom out">
          <ZoomOut />
        </Button>
        <span data-testid="draw-zoom-level" className="w-11 text-center font-mono text-[0.65rem] tabular-nums text-muted-foreground">{Math.round(view.scale * 100)}%</span>
        <Button type="button" variant="ghost" size="icon" className="size-11" onClick={() => zoomBy(1.25)} disabled={view.scale >= MAX_DRAW_ZOOM} aria-label="Zoom in" title="Zoom in">
          <ZoomIn />
        </Button>
        <Button
          type="button"
          variant={showGrid ? "secondary" : "ghost"}
          size="icon"
          className="size-11"
          onClick={() => setShowGrid((value) => !value)}
          aria-label="Drawing grid"
          aria-pressed={showGrid}
          title={showGrid ? "Grid on — tap to hide" : "Grid off — tap to show"}
        >
          <Grid3X3 />
        </Button>
      </div>

      <div className="pointer-events-none absolute inset-0 font-mono text-[0.62rem] leading-none text-muted-foreground sm:text-[0.7rem]">
        {showGrid && lines.map((l) => (
          <span key={l.key} className={cn("absolute right-2 rounded bg-sheet/80 px-1 py-0.5", l.strong && "text-guide")} style={{ top: `${(((l.y - PAD_Y0) / PAD_SPAN) * view.scale * (px || 1) + view.ty) / (px || 1) * 100}%`, translate: (l.y - PAD_Y0) < PAD_SPAN * 0.06 ? "0 30%" : "0 -115%" }}>
            {l.label} {l.v}
          </span>
        ))}
      </div>

      {view.scale > 1 && (
        <button
          type="button"
          data-draw-controls="true"
          onClick={(e) => { e.stopPropagation(); resetZoom(); }}
          className="absolute right-3 bottom-3 z-10 flex h-9 items-center gap-1.5 rounded-full border border-border/80 bg-background/95 px-3 text-xs font-mono font-medium text-foreground shadow-md backdrop-blur hover:bg-accent touch-none select-none [-webkit-user-select:none]"
          aria-label="Reset zoom"
        >
          {Math.round(view.scale * 100)}% · Reset
        </button>
      )}

      {tool !== "select" && activeJoinedIdx !== null && onReplaceStrokes && (
        <div
          className="absolute bottom-3 left-3 z-10 flex items-center gap-1 rounded-full border border-border/80 bg-background/95 p-1 text-xs shadow-md backdrop-blur touch-manipulation"
          onPointerDown={(e) => e.stopPropagation()}
          role="group"
          aria-label="Edit joined corner style"
        >
          <span className="px-2 font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Corner</span>
          {(["edged", "rounded", "slab"] as const).map((style) => (
            <button
              key={style}
              type="button"
              onClick={() => {
                onCornerStyleChange?.(style);
                onReplaceStrokes(updatePolylineCornerStyle(strokes, activeJoinedIdx, style));
                triggerFeedback(`Corner: ${style}`);
              }}
              aria-pressed={activeCornerStyle === style}
              className={cn(
                "rounded-full px-2.5 py-1 text-[0.7rem] font-medium capitalize transition-colors touch-manipulation",
                activeCornerStyle === style
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {style}
            </button>
          ))}
        </div>
      )}

      {/* Visual Gesture Feedback Pill */}
      {feedback && (
        <div className="pointer-events-none absolute inset-x-0 top-4 z-20 flex justify-center">
          <div className="rounded-full bg-foreground/90 px-3.5 py-1 text-xs font-medium text-background shadow-lg backdrop-blur animate-in fade-in zoom-in-95 duration-150">
            {feedback}
          </div>
        </div>
      )}
    </div>
  );
}

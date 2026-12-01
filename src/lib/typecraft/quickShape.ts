// Procreate-style QuickShape geometric recognizer and Caliper stroke builder.
// Pure functions operating on Point / StrokePoint sequences (pixels, font units, or normalized pad fractions).
import type { CapStyle, CornerStyle, SerifBracketStyle, Stroke, TerminalStyle } from "./drawing";

export const HOLD_DELAY_MS = 2000;
export const MAX_JITTER_RADIUS = 16;

export interface Point {
  x: number;
  y: number;
  pressure?: number;
  time?: number;
}

export type StrokePoint = {
  x: number;
  y: number;
  pressure: number;
  time?: number;
};

export type SnappedShape =
  | { type: "line"; start: Point; end: Point; isOrthogonal: boolean }
  | { type: "circle"; center: Point; radius: number }
  | { type: "ellipse"; center: Point; rx: number; ry: number; rotation: number };

export type LineFitResult = {
  p1: StrokePoint;
  p2: StrokePoint;
  angleRad: number;
  snappedAxis: "horizontal" | "vertical" | null;
};

export type EllipseFitResult = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotation: number;
  isCircle: boolean;
};

export type QuickShapeResult =
  | ({ shape: "line" } & LineFitResult)
  | ({ shape: "ellipse" } & EllipseFitResult);

/** Resamples a polyline to `count` evenly spaced points along arc length. */
function resamplePolyline(points: StrokePoint[], count: number): StrokePoint[] {
  if (points.length <= 1) return points.slice();
  const cum: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
    cum.push(total);
  }
  if (total <= 1e-8) return [points[0]!];
  const out: StrokePoint[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / (count - 1)) * total;
    while (seg < points.length - 2 && cum[seg + 1]! < target) seg++;
    const segLen = cum[seg + 1]! - cum[seg]!;
    const t = segLen > 1e-9 ? (target - cum[seg]!) / segLen : 0;
    const a = points[seg]!;
    const b = points[seg + 1]!;
    out.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      pressure: a.pressure + (b.pressure - a.pressure) * t,
    });
  }
  return out;
}

/**
 * Checks whether the final `holdThresholdMs` window of a stroke stayed within a `maxDriftPx` radius/box.
 */
export function isHoldGesture(
  points: Point[],
  holdThresholdMs = HOLD_DELAY_MS,
  maxDriftPx = MAX_JITTER_RADIUS,
): boolean {
  if (points.length < 2) return false;
  const last = points[points.length - 1]!;
  const firstTime = points[0]!.time ?? 0;
  const lastTime = last.time ?? 0;
  if (lastTime - firstTime < holdThresholdMs) return false;

  const cutoff = lastTime - holdThresholdMs;
  let startIdx = 0;
  for (let i = points.length - 1; i >= 0; i--) {
    if ((points[i]!.time ?? 0) <= cutoff) {
      startIdx = i;
      break;
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = startIdx; i < points.length; i++) {
    const pt = points[i]!;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return maxX - minX <= maxDriftPx && maxY - minY <= maxDriftPx;
}

/** Snaps a raw vector angle to 0°/90°/180°/270° if within `axisSnapDeg`. */
export function snapLineAngle(angleRad: number, axisSnapDeg = 8): {
  angleRad: number;
  ux: number;
  uy: number;
  snappedAxis: "horizontal" | "vertical" | null;
} {
  const nearestQuarter = Math.round(angleRad / (Math.PI / 2)) * (Math.PI / 2);
  const diffDeg = (Math.abs(angleRad - nearestQuarter) * 180) / Math.PI;
  if (diffDeg <= axisSnapDeg) {
    const horizontal = Math.abs(Math.cos(nearestQuarter)) >= Math.abs(Math.sin(nearestQuarter));
    return {
      angleRad: nearestQuarter,
      ux: horizontal ? Math.sign(Math.cos(nearestQuarter)) || 1 : 0,
      uy: horizontal ? 0 : Math.sign(Math.sin(nearestQuarter)) || 1,
      snappedAxis: horizontal ? "horizontal" : "vertical",
    };
  }
  return {
    angleRad,
    ux: Math.cos(angleRad),
    uy: Math.sin(angleRad),
    snappedAxis: null,
  };
}

function toStrokePoints(points: Point[]): StrokePoint[] {
  return points.map((p) => ({
    x: p.x,
    y: p.y,
    pressure: p.pressure ?? 0.5,
    ...(p.time !== undefined ? { time: p.time } : null),
  }));
}

/**
 * Fits a straight line using total least squares (PCA) and rejects curved or looped paths.
 * Snaps near-orthogonal lines (within ±`axisSnapDeg`) to strict 0° or 90° axes.
 */
export function fitStraightLine(
  points: Point[],
  opts: { maxDeviationRatio?: number; axisSnapDeg?: number } = {},
): LineFitResult | null {
  if (points.length < 2) return null;
  const maxDeviationRatio = opts.maxDeviationRatio ?? 0.18;
  const axisSnapDeg = opts.axisSnapDeg ?? 8;
  const normPts = toStrokePoints(points);

  const first = normPts[0]!;
  const last = normPts[normPts.length - 1]!;
  let arcLen = 0;
  for (let i = 1; i < normPts.length; i++) {
    arcLen += Math.hypot(normPts[i]!.x - normPts[i - 1]!.x, normPts[i]!.y - normPts[i - 1]!.y);
  }
  const chordLen = Math.hypot(last.x - first.x, last.y - first.y);
  if (arcLen <= 1e-6 || chordLen <= 1e-6) return null;

  // Reject closed loops / U-turns / heavily backtracked paths early.
  if (chordLen < arcLen * 0.6) return null;

  const samples = resamplePolyline(normPts, Math.min(48, Math.max(normPts.length, 12)));
  let mx = 0;
  let my = 0;
  for (const p of samples) {
    mx += p.x;
    my += p.y;
  }
  mx /= samples.length;
  my /= samples.length;

  let cxx = 0;
  let cxy = 0;
  let cyy = 0;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  const rawAngle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  let ux = Math.cos(rawAngle);
  let uy = Math.sin(rawAngle);
  if ((last.x - first.x) * ux + (last.y - first.y) * uy < 0) {
    ux = -ux;
    uy = -uy;
  }

  let tMin = Infinity;
  let tMax = -Infinity;
  let maxPerp = 0;
  for (const p of normPts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    const t = dx * ux + dy * uy;
    const perp = Math.abs(-dx * uy + dy * ux);
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    if (perp > maxPerp) maxPerp = perp;
  }

  const lineLen = tMax - tMin;
  if (lineLen <= 1e-6) return null;
  if (maxPerp / lineLen >= maxDeviationRatio) return null;
  if (chordLen < lineLen * 0.7) return null;

  const snapped = snapLineAngle(Math.atan2(uy, ux), axisSnapDeg);
  const midT = (tMin + tMax) * 0.5;
  const cx = mx + ux * midT;
  const cy = my + uy * midT;
  const half = lineLen * 0.5;

  return {
    p1: { x: cx - snapped.ux * half, y: cy - snapped.uy * half, pressure: 0.5 },
    p2: { x: cx + snapped.ux * half, y: cy + snapped.uy * half, pressure: 0.5 },
    angleRad: snapped.angleRad,
    snappedAxis: snapped.snappedAxis,
  };
}

/**
 * Fits a closed or near-closed loop to an ellipse (snapping near-circular loops to circles).
 * Rejects open or non-elliptical freehand shapes (e.g. 'S', 'C', 'M', 'g', zigzags).
 */
export function fitEllipse(
  points: Point[],
  opts: { axisSnapDeg?: number; circleRatio?: number } = {},
): EllipseFitResult | null {
  if (points.length < 5) return null;
  const axisSnapDeg = opts.axisSnapDeg ?? 8;
  const circleRatio = opts.circleRatio ?? 0.84;
  const normPts = toStrokePoints(points);

  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinY = Infinity;
  let bMaxY = -Infinity;
  let arcLen = 0;
  for (let i = 0; i < normPts.length; i++) {
    const p = normPts[i]!;
    if (p.x < bMinX) bMinX = p.x;
    if (p.x > bMaxX) bMaxX = p.x;
    if (p.y < bMinY) bMinY = p.y;
    if (p.y > bMaxY) bMaxY = p.y;
    if (i > 0) arcLen += Math.hypot(p.x - normPts[i - 1]!.x, p.y - normPts[i - 1]!.y);
  }
  const bSpan = Math.max(bMaxX - bMinX, bMaxY - bMinY);
  const bDiag = Math.hypot(bMaxX - bMinX, bMaxY - bMinY);
  if (bSpan <= 1e-6 || arcLen <= bSpan * 1.8) return null;

  const first = normPts[0]!;
  const last = normPts[normPts.length - 1]!;
  const endGap = Math.hypot(last.x - first.x, last.y - first.y);
  const samples = resamplePolyline(normPts, 64);

  let mx = 0;
  let my = 0;
  for (const p of samples) {
    mx += p.x;
    my += p.y;
  }
  mx /= samples.length;
  my /= samples.length;

  let cxx = 0;
  let cxy = 0;
  let cyy = 0;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  cxx /= samples.length;
  cxy /= samples.length;
  cyy /= samples.length;

  let rotation = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let sumU2 = 0;
  let sumV2 = 0;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    const u = dx * cosR + dy * sinR;
    const v = -dx * sinR + dy * cosR;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    sumU2 += u * u;
    sumV2 += v * v;
  }

  const du = (minU + maxU) * 0.5;
  const dv = (minV + maxV) * 0.5;
  const cx = mx + du * cosR - dv * sinR;
  const cy = my + du * sinR + dv * cosR;

  let rx = 0.5 * (Math.sqrt(2 * (sumU2 / samples.length)) + (maxU - minU) * 0.5);
  let ry = 0.5 * (Math.sqrt(2 * (sumV2 / samples.length)) + (maxV - minV) * 0.5);
  if (rx <= 1e-6 || ry <= 1e-6) return null;
  if (Math.min(rx, ry) / Math.max(rx, ry) < 0.25) return null;

  // Verify closed loop angular deflection (>= 300° or <= 38% gap with consistent loop direction)
  let totalSweep = 0;
  let forwardPos = 0;
  let forwardNeg = 0;
  let prevAng = Math.atan2(samples[0]!.y - cy, samples[0]!.x - cx);
  for (let i = 1; i < samples.length; i++) {
    const ang = Math.atan2(samples[i]!.y - cy, samples[i]!.x - cx);
    let dAng = ang - prevAng;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    totalSweep += dAng;
    if (dAng > 0) forwardPos += dAng;
    else forwardNeg += -dAng;
    prevAng = ang;
  }
  const sweepDeg = (Math.abs(totalSweep) * 180) / Math.PI;
  if (endGap > bDiag * 0.38 && sweepDeg < 300) return null;
  if (sweepDeg < 245) return null;
  const minorityDir = totalSweep >= 0 ? forwardNeg : forwardPos;
  if (minorityDir > 0.8) return null;

  // Normalize radial fit against unit circle in rotated ellipse coordinates and check radial variance (< 22%).
  let sumNorm = 0;
  const norms: number[] = [];
  for (const p of samples) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const u = dx * cosR + dy * sinR;
    const v = -dx * sinR + dy * cosR;
    const r = Math.hypot(u / rx, v / ry);
    norms.push(r);
    sumNorm += r;
  }
  const meanScale = sumNorm / samples.length;
  if (meanScale <= 1e-4) return null;
  rx *= meanScale;
  ry *= meanScale;

  let sumSqErr = 0;
  let maxErr = 0;
  for (const r of norms) {
    const err = Math.abs(r / meanScale - 1);
    sumSqErr += err * err;
    if (err > maxErr) maxErr = err;
  }
  const rmsErr = Math.sqrt(sumSqErr / norms.length);
  if (rmsErr > 0.22 || maxErr > 0.38) return null;

  let isCircle = false;
  if (Math.min(rx, ry) / Math.max(rx, ry) > circleRatio) {
    const r = (rx + ry) * 0.5;
    rx = r;
    ry = r;
    rotation = 0;
    isCircle = true;
  } else {
    while (rotation > Math.PI / 2) rotation -= Math.PI;
    while (rotation < -Math.PI / 2) rotation += Math.PI;
    const rotDeg = (Math.abs(rotation) * 180) / Math.PI;
    if (rotDeg <= axisSnapDeg) {
      rotation = 0;
    } else if (Math.abs(rotDeg - 90) <= axisSnapDeg) {
      [rx, ry] = [ry, rx];
      rotation = 0;
    }
  }

  return { cx, cy, rx, ry, rotation, isCircle };
}

/**
 * Analyzes an in-flight stroke for Procreate-style QuickShape snapping (`line`, `circle`, or `ellipse`).
 * Works cleanly on both pixel coordinates and normalized pad coordinates.
 */
export function analyzeStrokeForSnap(
  points: Point[],
  opts: { axisSnapDeg?: number; minSpan?: number } = {},
): SnappedShape | null {
  if (points.length < 5) return null;
  const axisSnapDeg = opts.axisSnapDeg ?? 8;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY);
  const minSpan = opts.minSpan ?? (Math.max(Math.abs(maxX), Math.abs(maxY)) <= 2 ? 0.015 : 15);
  if (bboxDiag < minSpan) return null;

  const circleOrEllipse = fitEllipse(points, { axisSnapDeg, circleRatio: 0.82 });
  if (circleOrEllipse) {
    if (circleOrEllipse.isCircle) {
      return {
        type: "circle",
        center: { x: circleOrEllipse.cx, y: circleOrEllipse.cy },
        radius: circleOrEllipse.rx,
      };
    }
    return {
      type: "ellipse",
      center: { x: circleOrEllipse.cx, y: circleOrEllipse.cy },
      rx: circleOrEllipse.rx,
      ry: circleOrEllipse.ry,
      rotation: circleOrEllipse.rotation,
    };
  }

  const line = fitStraightLine(points, { axisSnapDeg });
  if (line) {
    return {
      type: "line",
      start: { x: line.p1.x, y: line.p1.y },
      end: { x: line.p2.x, y: line.p2.y },
      isOrthogonal: line.snappedAxis !== null,
    };
  }

  return null;
}

/** Converts a snapped QuickShape into evenly sampled stroke points. */
export function shapeToStrokePoints(
  shape: SnappedShape,
  sampleCount = 64,
  defaultPressure = 0.5,
): StrokePoint[] {
  if (shape.type === "line") {
    const pts: StrokePoint[] = [];
    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      pts.push({
        x: shape.start.x + (shape.end.x - shape.start.x) * t,
        y: shape.start.y + (shape.end.y - shape.start.y) * t,
        pressure: defaultPressure,
      });
    }
    return pts;
  }

  const pts: StrokePoint[] = [];
  const rx = shape.type === "circle" ? shape.radius : shape.rx;
  const ry = shape.type === "circle" ? shape.radius : shape.ry;
  const rot = shape.type === "ellipse" ? shape.rotation : 0;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  for (let i = 0; i <= sampleCount; i++) {
    const theta = (i / sampleCount) * Math.PI * 2;
    const lx = rx * Math.cos(theta);
    const ly = ry * Math.sin(theta);
    pts.push({
      x: shape.center.x + lx * cosR - ly * sinR,
      y: shape.center.y + lx * sinR + ly * cosR,
      pressure: defaultPressure,
    });
  }
  return pts;
}

/** Recognizes either a straight line or an ellipse/circle from a completed hold stroke. */
export function recognizeQuickShape(
  points: Point[],
  opts: { axisSnapDeg?: number } = {},
): QuickShapeResult | null {
  const line = fitStraightLine(points, opts);
  if (line) return { shape: "line", ...line };
  const ellipse = fitEllipse(points, opts);
  if (ellipse) return { shape: "ellipse", ...ellipse };
  return null;
}

/**
 * Generates a discrete `Stroke` carrying crisp QuickShape geometry & Caliper width/cap metadata
 * so canvas live preview, rasterization (`strokesToTile`), instant fonts, and OTF export stay aligned.
 */
export function generateCaliperStroke(
  shape: "line" | "ellipse",
  geometry:
    | { p1: StrokePoint; p2: StrokePoint }
    | { cx: number; cy: number; rx: number; ry: number; rotation?: number },
  thickness: number,
  cap: CapStyle = "flat",
  contrastThickness?: number,
  opts?: { serifBracket?: SerifBracketStyle; stressDeg?: number },
): Stroke {
  if (shape === "line" && "p1" in geometry) {
    const { p1, p2 } = geometry;
    const samplePts = shapeToStrokePoints({ type: "line", start: p1, end: p2, isOrthogonal: false }, 16, 0.5);
    const pts = samplePts.flatMap((pt) => [pt.x, pt.y, pt.pressure]);
    return {
      kind: "stroke",
      size: thickness,
      smooth: 0,
      penStyle: "pen",
      capStyle: cap,
      quickShape: {
        type: "line",
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        ...(opts?.serifBracket ? { serifBracket: opts.serifBracket } : null),
      },
      pts,
    };
  }

  const eg = geometry as { cx: number; cy: number; rx: number; ry: number; rotation?: number };
  const rot = eg.rotation ?? 0;
  const samplePts = shapeToStrokePoints(
    { type: "ellipse", center: { x: eg.cx, y: eg.cy }, rx: eg.rx, ry: eg.ry, rotation: rot },
    48,
    0.5,
  );
  const pts = samplePts.flatMap((pt) => [pt.x, pt.y, pt.pressure]);
  return {
    kind: "stroke",
    size: thickness,
    smooth: 0,
    penStyle: "pen",
    capStyle: cap,
    quickShape: {
      type: "ellipse",
      cx: eg.cx,
      cy: eg.cy,
      rx: eg.rx,
      ry: eg.ry,
      rotation: rot,
      ...(contrastThickness !== undefined && contrastThickness !== thickness ? { contrast: contrastThickness } : null),
      ...(opts?.stressDeg ? { stressDeg: opts.stressDeg } : null),
    },
    pts,
  };
}

function samplePressureAt(sourcePts: StrokePoint[], t: number): number {
  if (!sourcePts.length) return 0.5;
  if (sourcePts.length === 1) return sourcePts[0]!.pressure;
  const pos = Math.max(0, Math.min(1, t)) * (sourcePts.length - 1);
  const idx = Math.floor(pos);
  const frac = pos - idx;
  const a = sourcePts[idx]!.pressure;
  const b = sourcePts[Math.min(sourcePts.length - 1, idx + 1)]!.pressure;
  return a + (b - a) * frac;
}

/**
 * Generates a snapped QuickShape stroke while preserving non-round pen styles
 * ("brush", "calligraphy", or angled "flat" tip) and their pressure profile.
 */
export function generateStyledQuickShapeStroke(
  shape: "line" | "ellipse",
  geometry:
    | { p1: StrokePoint; p2: StrokePoint }
    | { cx: number; cy: number; rx: number; ry: number; rotation?: number },
  thickness: number,
  sourcePts: StrokePoint[],
  opts: {
    penStyle?: Stroke["penStyle"];
    nibAngle?: number;
    smooth?: number;
    capStyle?: CapStyle;
    contrastThickness?: number;
    serifBracket?: SerifBracketStyle;
    stressDeg?: number;
  } = {},
): Stroke {
  const penStyle = opts.penStyle ?? "pen";
  if (penStyle === "pen") {
    return generateCaliperStroke(shape, geometry, thickness, opts.capStyle ?? "flat", opts.contrastThickness, {
      ...(opts.serifBracket ? { serifBracket: opts.serifBracket } : null),
      ...(opts.stressDeg ? { stressDeg: opts.stressDeg } : null),
    });
  }

  const steps = shape === "line" ? 24 : 48;
  const snappedShape: SnappedShape =
    shape === "line" && "p1" in geometry
      ? { type: "line", start: geometry.p1, end: geometry.p2, isOrthogonal: false }
      : {
          type: "ellipse",
          center: { x: (geometry as { cx: number }).cx, y: (geometry as { cy: number }).cy },
          rx: (geometry as { rx: number }).rx,
          ry: (geometry as { ry: number }).ry,
          rotation: (geometry as { rotation?: number }).rotation ?? 0,
        };
  const basePts = shapeToStrokePoints(snappedShape, steps, 0.5);
  const pts = basePts.flatMap((pt, idx) => [pt.x, pt.y, samplePressureAt(sourcePts, idx / steps)]);

  return {
    kind: "stroke",
    size: thickness,
    smooth: Math.max(0.2, opts.smooth ?? 0.35),
    penStyle,
    ...(penStyle === "flat" ? { nibAngle: opts.nibAngle ?? 0 } : null),
    pts,
  };
}

export type CornerJoinTarget = {
  strokeIndex: number;
  end: "start" | "end";
  x: number;
  y: number;
  dist: number;
};

function strokeAsPolyline(s: Stroke): { points: { x: number; y: number }[]; widths: number[]; serifBracket?: SerifBracketStyle } | null {
  if (!s.quickShape) return null;
  if (s.quickShape.type === "line") {
    return {
      points: [
        { x: s.quickShape.x1, y: s.quickShape.y1 },
        { x: s.quickShape.x2, y: s.quickShape.y2 },
      ],
      widths: [s.size],
      ...(s.quickShape.serifBracket ? { serifBracket: s.quickShape.serifBracket } : null),
    };
  }
  if (s.quickShape.type === "polyline" && s.quickShape.points.length >= 2) {
    return {
      points: s.quickShape.points.map((p) => ({ ...p })),
      widths: s.quickShape.widths.slice(),
      ...(s.quickShape.serifBracket ? { serifBracket: s.quickShape.serifBracket } : null),
    };
  }
  return null;
}

/** Finds the closest open endpoint of any existing QuickShape line or polyline within `tolerance`. */
export function findCornerJoinTarget(
  strokes: Stroke[],
  pt: { x: number; y: number },
  tolerance = 0.055,
): CornerJoinTarget | null {
  let best: CornerJoinTarget | null = null;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i]!;
    if (s.erase) continue;
    const poly = strokeAsPolyline(s);
    if (!poly) continue;
    const first = poly.points[0]!;
    const last = poly.points[poly.points.length - 1]!;
    const dStart = Math.hypot(pt.x - first.x, pt.y - first.y);
    const dEnd = Math.hypot(pt.x - last.x, pt.y - last.y);
    if (dStart <= tolerance && (!best || dStart < best.dist)) {
      best = { strokeIndex: i, end: "start", x: first.x, y: first.y, dist: dStart };
    }
    if (dEnd <= tolerance && (!best || dEnd < best.dist)) {
      best = { strokeIndex: i, end: "end", x: last.x, y: last.y, dist: dEnd };
    }
  }
  return best;
}

/** Builds centerline points for a polyline QuickShape stroke. */
export function buildPolylineStroke(
  points: { x: number; y: number }[],
  widths: number[],
  cornerStyle: CornerStyle,
  capStyle: CapStyle,
  serifBracket?: SerifBracketStyle,
): Stroke {
  const pts: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const steps = 10;
    for (let k = i === 0 ? 0 : 1; k <= steps; k++) {
      const t = k / steps;
      pts.push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 0.5);
    }
  }
  return {
    kind: "stroke",
    size: widths[0] ?? 60,
    smooth: 0,
    penStyle: "pen",
    capStyle,
    quickShape: {
      type: "polyline",
      points: points.map((p) => ({ x: p.x, y: p.y })),
      widths: widths.slice(),
      cornerStyle,
      ...(serifBracket ? { serifBracket } : null),
    },
    pts,
  };
}

/**
 * If a newly snapped line starts or ends within `tolerance` of an existing line/polyline corner endpoint,
 * merges both into a single editable `polyline` stroke sharing the exact corner vertex.
 */
export function joinLineToStrokes(
  strokes: Stroke[],
  lineStroke: Stroke,
  tolerance = 0.055,
  cornerStyle: CornerStyle = "edged",
): { strokes: Stroke[]; joinedIndex: number } | null {
  if (lineStroke.quickShape?.type !== "line") return null;
  const p1 = { x: lineStroke.quickShape.x1, y: lineStroke.quickShape.y1 };
  const p2 = { x: lineStroke.quickShape.x2, y: lineStroke.quickShape.y2 };

  const startTarget = findCornerJoinTarget(strokes, p1, tolerance);
  const endTarget = findCornerJoinTarget(strokes, p2, tolerance);
  const target =
    startTarget && (!endTarget || startTarget.dist <= endTarget.dist)
      ? { hit: startTarget, newEnd: p2 }
      : endTarget
        ? { hit: endTarget, newEnd: p1 }
        : null;
  if (!target) return null;

  const existing = strokes[target.hit.strokeIndex]!;
  const poly = strokeAsPolyline(existing);
  if (!poly) return null;

  const points = poly.points.slice();
  const widths = poly.widths.slice();
  if (target.hit.end === "start") {
    points.reverse();
    widths.reverse();
  }
  // Avoid zero-length stub if pointer hardly moved past joint
  const tail = points[points.length - 1]!;
  if (Math.hypot(target.newEnd.x - tail.x, target.newEnd.y - tail.y) <= 1e-4) return null;

  points.push(target.newEnd);
  widths.push(lineStroke.size);

  const closesPolygon =
    points.length >= 4 && Math.hypot(points[0]!.x - target.newEnd.x, points[0]!.y - target.newEnd.y) <= tolerance;
  if (closesPolygon) {
    points[points.length - 1] = { x: points[0]!.x, y: points[0]!.y };
  }

  const merged = buildPolylineStroke(
    points,
    widths,
    cornerStyle,
    lineStroke.capStyle ?? existing.capStyle ?? "flat",
    lineStroke.quickShape.serifBracket ?? poly.serifBracket,
  );
  if (closesPolygon && merged.quickShape?.type === "polyline") {
    merged.quickShape.filled = true;
  }
  const next = strokes.slice();
  next[target.hit.strokeIndex] = merged;
  return { strokes: next, joinedIndex: target.hit.strokeIndex };
}

/** Changes the `cornerStyle` ("edged" | "rounded" | "slab") of a joined polyline stroke. */
export function updatePolylineCornerStyle(
  strokes: Stroke[],
  strokeIndex: number,
  cornerStyle: CornerStyle,
): Stroke[] {
  const target = strokes[strokeIndex];
  if (!target?.quickShape || target.quickShape.type !== "polyline") return strokes;
  const next = strokes.slice();
  next[strokeIndex] = {
    ...target,
    quickShape: {
      ...target.quickShape,
      cornerStyle,
    },
  };
  return next;
}

export type QuickShapePin = {
  id: string;
  strokeIndex: number;
  kind: "start" | "end" | "corner";
  cornerIndex?: number;
  x: number;
  y: number;
  width: number;
  terminalStyle?: TerminalStyle;
  cornerStyle?: CornerStyle;
};

function capBracketToTerminal(cap: CapStyle | undefined, bracket: SerifBracketStyle | undefined): TerminalStyle {
  if (cap === "round") return "round";
  if (cap === "slab") {
    if (bracket === "unbracketed") return "modern";
    return bracket === "refined" || bracket === "angled" ? "serif" : "slab";
  }
  return "sans";
}

function terminalToCapBracket(t: TerminalStyle): { cap: CapStyle; bracket: SerifBracketStyle } {
  if (t === "sans") return { cap: "flat", bracket: "unbracketed" };
  if (t === "round") return { cap: "round", bracket: "unbracketed" };
  if (t === "modern") return { cap: "slab", bracket: "unbracketed" };
  if (t === "serif") return { cap: "slab", bracket: "refined" };
  return { cap: "slab", bracket: "block" };
}

/** Enumerates clickable endpoint & corner nodes across QuickShape line/polyline/bezier strokes. */
export function listQuickShapePins(strokes: Stroke[]): QuickShapePin[] {
  const pins: QuickShapePin[] = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i]!;
    if (s.erase || !s.quickShape) continue;
    const qs = s.quickShape;
    if (qs.type === "line") {
      pins.push(
        {
          id: `${i}-start`,
          strokeIndex: i,
          kind: "start",
          x: qs.x1,
          y: qs.y1,
          width: s.size,
          terminalStyle: capBracketToTerminal(qs.startCap ?? s.capStyle, qs.startBracket ?? qs.serifBracket),
        },
        {
          id: `${i}-end`,
          strokeIndex: i,
          kind: "end",
          x: qs.x2,
          y: qs.y2,
          width: s.size,
          terminalStyle: capBracketToTerminal(qs.endCap ?? s.capStyle, qs.endBracket ?? qs.serifBracket),
        },
      );
    } else if (qs.type === "polyline" && qs.points.length >= 2) {
      const lastIdx = qs.points.length - 1;
      for (let k = 0; k < qs.points.length; k++) {
        const pt = qs.points[k]!;
        if (k === 0) {
          pins.push({
            id: `${i}-start`,
            strokeIndex: i,
            kind: "start",
            x: pt.x,
            y: pt.y,
            width: qs.widths[0] ?? s.size,
            terminalStyle: capBracketToTerminal(qs.startCap ?? s.capStyle, qs.startBracket ?? qs.serifBracket),
          });
        } else if (k === lastIdx) {
          pins.push({
            id: `${i}-end`,
            strokeIndex: i,
            kind: "end",
            x: pt.x,
            y: pt.y,
            width: qs.widths[qs.widths.length - 1] ?? s.size,
            terminalStyle: capBracketToTerminal(qs.endCap ?? s.capStyle, qs.endBracket ?? qs.serifBracket),
          });
        } else {
          pins.push({
            id: `${i}-corner-${k - 1}`,
            strokeIndex: i,
            kind: "corner",
            cornerIndex: k - 1,
            x: pt.x,
            y: pt.y,
            width: qs.widths[Math.min(k - 1, qs.widths.length - 1)] ?? s.size,
            cornerStyle: qs.cornerStyles?.[k - 1] ?? qs.cornerStyle,
          });
        }
      }
    }
  }
  return pins;
}

/** Updates terminal style, corner style, or width at a clicked QuickShape endpoint/corner anytime. */
export function updateQuickShapePin(
  strokes: Stroke[],
  strokeIndex: number,
  kind: "start" | "end" | "corner",
  cornerIndex: number | undefined,
  patch: { terminalStyle?: TerminalStyle; cornerStyle?: CornerStyle; width?: number },
): Stroke[] {
  const s = strokes[strokeIndex];
  if (!s?.quickShape) return strokes;
  const qs = s.quickShape;
  const next = strokes.slice();

  if (qs.type === "line") {
    const capPatch = patch.terminalStyle ? terminalToCapBracket(patch.terminalStyle) : null;
    next[strokeIndex] = {
      ...s,
      ...(patch.width !== undefined ? { size: patch.width } : null),
      quickShape: {
        ...qs,
        ...(kind === "start" && capPatch ? { startCap: capPatch.cap, startBracket: capPatch.bracket } : null),
        ...(kind === "end" && capPatch ? { endCap: capPatch.cap, endBracket: capPatch.bracket } : null),
      },
    };
    return next;
  }

  if (qs.type === "polyline") {
    const capPatch = patch.terminalStyle ? terminalToCapBracket(patch.terminalStyle) : null;
    const widths = patch.width !== undefined ? qs.widths.map(() => patch.width!) : qs.widths.slice();
    const cornerStyles =
      patch.cornerStyle !== undefined
        ? Array.from({ length: Math.max(0, qs.points.length - 2) }, (_, idx) =>
            idx === cornerIndex ? patch.cornerStyle! : qs.cornerStyles?.[idx] ?? qs.cornerStyle,
          )
        : qs.cornerStyles?.slice();

    next[strokeIndex] = {
      ...s,
      ...(patch.width !== undefined ? { size: patch.width } : null),
      quickShape: {
        ...qs,
        widths,
        ...(patch.cornerStyle !== undefined && cornerIndex === undefined ? { cornerStyle: patch.cornerStyle } : null),
        ...(cornerStyles ? { cornerStyles } : null),
        ...(kind === "start" && capPatch ? { startCap: capPatch.cap, startBracket: capPatch.bracket } : null),
        ...(kind === "end" && capPatch ? { endCap: capPatch.cap, endBracket: capPatch.bracket } : null),
      },
    };
    return next;
  }

  return strokes;
}

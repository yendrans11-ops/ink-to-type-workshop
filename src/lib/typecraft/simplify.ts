// Extrema-preserving Douglas-Peucker simplification + cubic Bézier curve refitting for font paths.
import { cubicAt, type P } from "./contours";
import { computeCurvatureHandles, nextVectorId, simplifyPoints, type VectorNode, type VectorPath } from "./vectorEditor";

export interface SimplifyResult {
  paths: VectorPath[];
  beforeCount: number;
  afterCount: number;
  reductionPct: number;
}

const EPS = 1e-4;

function isExtremaAt(pts: P[], idx: number, closed: boolean): boolean {
  const n = pts.length;
  if (n < 3) return true;
  if (!closed && (idx === 0 || idx === n - 1)) return true;
  const prev = pts[(idx - 1 + n) % n]!;
  const cur = pts[idx]!;
  const next = pts[(idx + 1) % n]!;

  const dx1 = cur[0] - prev[0];
  const dx2 = next[0] - cur[0];
  const dy1 = cur[1] - prev[1];
  const dy2 = next[1] - cur[1];

  // Local horizontal/vertical extremum (0°, 90°, 180°, 270° tangents)
  const xExt = (dx1 > EPS && dx2 < -EPS) || (dx1 < -EPS && dx2 > EPS);
  const yExt = (dy1 > EPS && dy2 < -EPS) || (dy1 < -EPS && dy2 > EPS);
  if (xExt || yExt) return true;

  // Sharp corner detection (< 130°)
  const l1 = Math.hypot(dx1, dy1);
  const l2 = Math.hypot(dx2, dy2);
  if (l1 > EPS && l2 > EPS) {
    const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
    if (dot < Math.cos((50 * Math.PI) / 180)) return true;
  }
  return false;
}

function simplifySinglePath(path: VectorPath, tolerance: number): VectorPath {
  if (path.nodes.length <= 3) return path;

  // Sample path densely enough to locate true curve extrema + corner vertices
  const samples: { pt: P; lock: boolean; corner: boolean }[] = [];
  const count = path.closed ? path.nodes.length : path.nodes.length - 1;
  for (let i = 0; i < count; i++) {
    const a = path.nodes[i]!;
    const b = path.nodes[(i + 1) % path.nodes.length]!;
    const p0: P = [a.x, a.y];
    const p1: P = [b.x, b.y];
    if (a.outHandle || b.inHandle) {
      const c1: P = [a.outHandle?.x ?? a.x, a.outHandle?.y ?? a.y];
      const c2: P = [b.inHandle?.x ?? b.x, b.inHandle?.y ?? b.y];
      const STEPS = 10;
      for (let s = 0; s < STEPS; s++) {
        const pt = cubicAt(p0, c1, c2, p1, s / STEPS);
        samples.push({ pt, lock: s === 0 && a.type === "corner", corner: s === 0 && a.type === "corner" });
      }
    } else {
      samples.push({ pt: p0, lock: a.type === "corner", corner: a.type === "corner" });
    }
  }
  if (!path.closed) {
    const last = path.nodes[path.nodes.length - 1]!;
    samples.push({ pt: [last.x, last.y], lock: true, corner: last.type === "corner" });
  }

  if (samples.length < 4) return path;
  const rawPts = samples.map((s) => s.pt);
  const lockedIndices: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i]!.lock || isExtremaAt(rawPts, i, path.closed)) {
      lockedIndices.push(i);
    }
  }
  if (lockedIndices.length === 0) lockedIndices.push(0);

  // Run RDP strictly between consecutive locked extrema/corner points
  const kept: { pt: P; corner: boolean }[] = [];
  if (path.closed) {
    for (let li = 0; li < lockedIndices.length; li++) {
      const start = lockedIndices[li]!;
      const end = lockedIndices[(li + 1) % lockedIndices.length]!;
      const slice: P[] = [];
      let cur = start;
      let guard = 0;
      while (guard++ <= samples.length) {
        slice.push(rawPts[cur]!);
        if (cur === end) break;
        cur = (cur + 1) % samples.length;
      }
      const simplified = slice.length >= 2 ? simplifyPoints(slice, Math.max(0.5, tolerance)) : slice;
      for (let si = 0; si < simplified.length - (li === lockedIndices.length - 1 && simplified.length > 1 ? 1 : 1); si++) {
        kept.push({ pt: simplified[si]!, corner: si === 0 && Boolean(samples[start]!.corner) });
      }
    }
  } else {
    if (lockedIndices[0] !== 0) lockedIndices.unshift(0);
    if (lockedIndices[lockedIndices.length - 1] !== samples.length - 1) lockedIndices.push(samples.length - 1);
    for (let li = 0; li < lockedIndices.length - 1; li++) {
      const start = lockedIndices[li]!;
      const end = lockedIndices[li + 1]!;
      const slice = rawPts.slice(start, end + 1);
      const simplified = simplifyPoints(slice, Math.max(0.5, tolerance));
      for (let si = 0; si < simplified.length - 1; si++) {
        kept.push({ pt: simplified[si]!, corner: si === 0 && Boolean(samples[start]!.corner) });
      }
    }
    const lastS = samples[samples.length - 1]!;
    kept.push({ pt: lastS.pt, corner: lastS.corner });
  }

  // Deduplicate ultra-close nodes cleanly
  const finalPts: { pt: P; corner: boolean }[] = [];
  for (const item of kept) {
    const prev = finalPts[finalPts.length - 1];
    if (!prev || Math.hypot(prev.pt[0] - item.pt[0], prev.pt[1] - item.pt[1]) > 1) {
      finalPts.push(item);
    }
  }
  if (finalPts.length < (path.closed ? 3 : 2)) return path;

  const rawNodes: VectorNode[] = finalPts.map((k, idx) => ({
    id: nextVectorId("sp"),
    x: k.pt[0],
    y: k.pt[1],
    type: k.corner || (!path.closed && (idx === 0 || idx === finalPts.length - 1)) ? "corner" : "smooth",
    isSelected: Boolean(path.nodes[0]?.isSelected),
  }));

  return {
    ...path,
    nodes: computeCurvatureHandles(rawNodes, path.closed, 0.28),
  };
}

/** Simplifies redundant vector anchor points while locking curve extrema (0°, 90°, 180°, 270°) & corners. */
export function simplifyVectorPaths(paths: VectorPath[], tolerance = 6): SimplifyResult {
  const beforeCount = paths.reduce((acc, p) => acc + p.nodes.length, 0);
  const hasSelection = paths.some((p) => p.nodes.some((n) => n.isSelected));
  const nextPaths = paths.map((path) => {
    if (hasSelection && !path.nodes.some((n) => n.isSelected)) return path;
    return simplifySinglePath(path, tolerance);
  });
  const afterCount = nextPaths.reduce((acc, p) => acc + p.nodes.length, 0);
  const reductionPct = beforeCount > 0 ? Math.max(0, Math.round(((beforeCount - afterCount) / beforeCount) * 100)) : 0;
  return { paths: nextPaths, beforeCount, afterCount, reductionPct };
}

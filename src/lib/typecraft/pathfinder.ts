// Geometric 2D Boolean operations (Unite, Subtract/Minus Front, Intersect, Exclude) on VectorPath[].
import { cubicAt, reverseContour, signedArea, type Contour, type P } from "./contours";
import {
  computeCurvatureHandles,
  contoursToVectorPaths,
  nextVectorId,
  pointInPolygon,
  simplifyPoints,
  type VectorNode,
  type VectorPath,
} from "./vectorEditor";

export type PathfinderOp = "unite" | "subtract" | "intersect" | "exclude";

type Poly = P[];
type Seg2 = { a: P; b: P };

const EPS = 1e-4;
const KEY_SCALE = 100;

function ptDist(a: P, b: P): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function ptKey(p: P): string {
  return `${Math.round(p[0] * KEY_SCALE)},${Math.round(p[1] * KEY_SCALE)}`;
}

function polySignedArea(poly: Poly): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function ensureOrientation(poly: Poly, ccw: boolean): Poly {
  const area = polySignedArea(poly);
  if ((ccw && area < 0) || (!ccw && area > 0)) return [...poly].reverse();
  return poly;
}

function flattenVectorPath(path: VectorPath, stepsPerCurve = 16): Poly {
  const n = path.nodes.length;
  if (n < 2) return [];
  const pts: P[] = [];
  const count = path.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = path.nodes[i]!;
    const b = path.nodes[(i + 1) % n]!;
    const p0: P = [a.x, a.y];
    const p1: P = [b.x, b.y];
    if (a.outHandle || b.inHandle) {
      const c1: P = [a.outHandle?.x ?? a.x, a.outHandle?.y ?? a.y];
      const c2: P = [b.inHandle?.x ?? b.x, b.inHandle?.y ?? b.y];
      for (let s = 0; s < stepsPerCurve; s++) {
        pts.push(cubicAt(p0, c1, c2, p1, s / stepsPerCurve));
      }
    } else {
      pts.push(p0);
    }
  }
  if (!path.closed) {
    const last = path.nodes[n - 1]!;
    pts.push([last.x, last.y]);
  }
  // Remove tiny duplicate adjacent vertices
  const clean: Poly = [];
  for (const pt of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || ptDist(prev, pt) > 0.05) clean.push(pt);
  }
  if (clean.length > 2 && ptDist(clean[0]!, clean[clean.length - 1]!) <= 0.05) clean.pop();
  return clean;
}

function pointOnSegmentDist(p: P, a: P, b: P): { t: number; dist: number; proj: P } {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-9) return { t: 0, dist: ptDist(p, a), proj: a };
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2));
  const proj: P = [a[0] + vx * t, a[1] + vy * t];
  return { t, dist: ptDist(p, proj), proj };
}

function segIntersectionT(a1: P, a2: P, b1: P, b2: P): { ta: number; tb: number; pt: P } | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-8) return null;
  const rx = b1[0] - a1[0];
  const ry = b1[1] - a1[1];
  const ta = (rx * dby - ry * dbx) / denom;
  const tb = (rx * day - ry * dax) / denom;
  if (ta < -1e-6 || ta > 1 + 1e-6 || tb < -1e-6 || tb > 1 + 1e-6) return null;
  const cta = Math.max(0, Math.min(1, ta));
  const ctb = Math.max(0, Math.min(1, tb));
  return { ta: cta, tb: ctb, pt: [a1[0] + dax * cta, a1[1] + day * cta] };
}

function splitPolygonAgainst(subject: Poly, clip: Poly): { segs: Seg2[]; hadCrossings: boolean } {
  const subSegs: Seg2[] = [];
  let hadCrossings = false;
  for (let i = 0; i < subject.length; i++) {
    const a = subject[i]!;
    const b = subject[(i + 1) % subject.length]!;
    const ts: { t: number; pt: P }[] = [
      { t: 0, pt: a },
      { t: 1, pt: b },
    ];
    for (let j = 0; j < clip.length; j++) {
      const c = clip[j]!;
      const d = clip[(j + 1) % clip.length]!;
      const hit = segIntersectionT(a, b, c, d);
      if (hit) {
        if (hit.ta > EPS && hit.ta < 1 - EPS) hadCrossings = true;
        if (hit.tb > EPS && hit.tb < 1 - EPS) hadCrossings = true;
        ts.push({ t: hit.ta, pt: hit.pt });
      } else {
        // Handle collinear / coincident overlap: split segment at clip endpoints lying on a-b
        const pc = pointOnSegmentDist(c, a, b);
        if (pc.dist < 0.05 && pc.t > EPS && pc.t < 1 - EPS) {
          hadCrossings = true;
          ts.push({ t: pc.t, pt: pc.proj });
        }
        const pd = pointOnSegmentDist(d, a, b);
        if (pd.dist < 0.05 && pd.t > EPS && pd.t < 1 - EPS) {
          hadCrossings = true;
          ts.push({ t: pd.t, pt: pd.proj });
        }
      }
    }
    ts.sort((u, v) => u.t - v.t);
    for (let k = 0; k < ts.length - 1; k++) {
      const u = ts[k]!;
      const v = ts[k + 1]!;
      if (ptDist(u.pt, v.pt) > 0.05) {
        subSegs.push({ a: u.pt, b: v.pt });
      }
    }
  }
  return { segs: subSegs, hadCrossings };
}

function stitchSegmentsToPolys(segments: Seg2[]): Poly[] {
  const used = new Array<boolean>(segments.length).fill(false);
  const byStart = new Map<string, number[]>();
  segments.forEach((s, idx) => {
    const key = ptKey(s.a);
    const list = byStart.get(key) ?? [];
    list.push(idx);
    byStart.set(key, list);
  });

  const loops: Poly[] = [];
  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = true;
    const loop: Poly = [segments[startIdx]!.a];
    let curEnd = segments[startIdx]!.b;
    let guard = 0;

    while (guard++ < segments.length + 4) {
      if (ptDist(curEnd, loop[0]!) <= 0.25 && loop.length >= 3) break;
      loop.push(curEnd);

      // Find exact key match first, then nearest unused segment start within tolerance
      const candidates = byStart.get(ptKey(curEnd)) ?? [];
      let nextIdx = candidates.find((idx) => !used[idx]);
      if (nextIdx === undefined) {
        let bestDist = 0.5;
        for (let idx = 0; idx < segments.length; idx++) {
          if (used[idx]) continue;
          const d = ptDist(curEnd, segments[idx]!.a);
          if (d < bestDist) {
            bestDist = d;
            nextIdx = idx;
          }
        }
      }
      if (nextIdx === undefined) break;
      used[nextIdx] = true;
      curEnd = segments[nextIdx]!.b;
    }

    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

function polyToVectorPath(poly: Poly): VectorPath {
  const n = poly.length;
  if (n < 3) {
    return {
      id: nextVectorId("path"),
      closed: true,
      nodes: [],
    };
  }

  // Step 1: Detect sharp corners (> 42° change in direction)
  const cornerThresholdCos = Math.cos((42 * Math.PI) / 180);
  const isCorner = new Array<boolean>(n).fill(false);
  const cornerIndices: number[] = [];

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n]!;
    const cur = poly[i]!;
    const next = poly[(i + 1) % n]!;
    const v1x = cur[0] - prev[0];
    const v1y = cur[1] - prev[1];
    const v2x = next[0] - cur[0];
    const v2y = next[1] - cur[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > EPS && l2 > EPS) {
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (dot < cornerThresholdCos) {
        isCorner[i] = true;
        cornerIndices.push(i);
      }
    }
  }

  if (cornerIndices.length === 0) cornerIndices.push(0);

  // Step 2: Run Ramer-Douglas-Peucker between consecutive corner points (tolerance = 2.5 font units)
  const simplifiedPts: { pt: P; corner: boolean }[] = [];
  for (let ci = 0; ci < cornerIndices.length; ci++) {
    const start = cornerIndices[ci]!;
    const end = cornerIndices[(ci + 1) % cornerIndices.length]!;
    const slice: P[] = [];
    let cur = start;
    let guard = 0;
    while (guard <= n) {
      slice.push(poly[cur]!);
      if (guard > 0 && cur === end) break;
      guard++;
      cur = (cur + 1) % n;
    }

    // Simplify smooth curve sections; straight cuts collapse to start & end points
    const simplifiedSlice = slice.length > 2 ? simplifyPoints(slice, 2.5) : slice;
    const keepCount = Math.max(1, simplifiedSlice.length - 1);
    for (let s = 0; s < keepCount; s++) {
      simplifiedPts.push({
        pt: simplifiedSlice[s]!,
        corner: s === 0 && Boolean(isCorner[start]),
      });
    }
  }

  // Remove any remaining ultra-close duplicate nodes (< 1.2 font units)
  const cleanPts: { pt: P; corner: boolean }[] = [];
  for (const sp of simplifiedPts) {
    const prev = cleanPts[cleanPts.length - 1];
    if (!prev || Math.hypot(prev.pt[0] - sp.pt[0], prev.pt[1] - sp.pt[1]) >= 1.2) {
      cleanPts.push(sp);
    }
  }
  if (
    cleanPts.length > 3 &&
    Math.hypot(
      cleanPts[0]!.pt[0] - cleanPts[cleanPts.length - 1]!.pt[0],
      cleanPts[0]!.pt[1] - cleanPts[cleanPts.length - 1]!.pt[1],
    ) < 1.2
  ) {
    cleanPts.pop();
  }

  if (cleanPts.length < 3) {
    cleanPts.length = 0;
    for (const idx of cornerIndices) cleanPts.push({ pt: poly[idx]!, corner: true });
  }

  // Step 3: Convert to clean VectorNodes and refit smooth Bézier handles
  const rawNodes: VectorNode[] = cleanPts.map((p) => ({
    id: nextVectorId("pf"),
    x: p.pt[0],
    y: p.pt[1],
    type: p.corner ? ("corner" as const) : ("smooth" as const),
    isSelected: true,
  }));

  return {
    id: nextVectorId("path"),
    closed: true,
    nodes: computeCurvatureHandles(rawNodes, true, 0.28),
  };
}

function booleanPair(polyA: Poly, polyB: Poly, op: PathfinderOp): { polys: Poly[]; cwFlags: boolean[] } {
  const aCCW = ensureOrientation(polyA, true);
  const bCCW = ensureOrientation(polyB, true);
  const splitA = splitPolygonAgainst(aCCW, bCCW);
  const splitB = splitPolygonAgainst(bCCW, aCCW);
  const hasCrossing = splitA.hadCrossings || splitB.hadCrossings;

  if (!hasCrossing) {
    const bInA = pointInPolygon(bCCW[0]!, aCCW);
    const aInB = pointInPolygon(aCCW[0]!, bCCW);

    if (bInA) {
      // B is strictly inside A
      if (op === "unite") return { polys: [aCCW], cwFlags: [false] };
      if (op === "intersect") return { polys: [bCCW], cwFlags: [false] };
      // subtract or exclude: outer A (CCW) + inner hole B (CW)
      return { polys: [aCCW, ensureOrientation(bCCW, false)], cwFlags: [false, true] };
    }
    if (aInB) {
      // A is strictly inside B
      if (op === "unite") return { polys: [bCCW], cwFlags: [false] };
      if (op === "intersect") return { polys: [aCCW], cwFlags: [false] };
      if (op === "subtract") return { polys: [], cwFlags: [] };
      return { polys: [bCCW, ensureOrientation(aCCW, false)], cwFlags: [false, true] };
    }
    // Disjoint shapes
    if (op === "intersect") return { polys: [], cwFlags: [] };
    if (op === "subtract") return { polys: [aCCW], cwFlags: [false] };
    return { polys: [aCCW, bCCW], cwFlags: [false, false] };
  }

  const kept: Seg2[] = [];
  const seenSeg = new Set<string>();
  const inOp = (inA: boolean, inB: boolean): boolean => {
    switch (op) {
      case "unite":
        return inA || inB;
      case "intersect":
        return inA && inB;
      case "subtract":
        return inA && !inB;
      case "exclude":
        return inA !== inB;
    }
  };
  const pushUniqueSeg = (a: P, b: P) => {
    const k = `${ptKey(a)}->${ptKey(b)}`;
    if (seenSeg.has(k)) return;
    seenSeg.add(k);
    kept.push({ a, b });
  };

  for (const seg of [...splitA.segs, ...splitB.segs]) {
    const dx = seg.b[0] - seg.a[0];
    const dy = seg.b[1] - seg.a[1];
    const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;
    const mid: P = [(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2];
    const delta = Math.min(0.05, len * 0.1);
    const nx = (-dy / len) * delta;
    const ny = (dx / len) * delta;
    const probeL: P = [mid[0] + nx, mid[1] + ny];
    const probeR: P = [mid[0] - nx, mid[1] - ny];
    const resL = inOp(pointInPolygon(probeL, aCCW), pointInPolygon(probeL, bCCW));
    const resR = inOp(pointInPolygon(probeR, aCCW), pointInPolygon(probeR, bCCW));
    if (resL && !resR) {
      pushUniqueSeg(seg.a, seg.b);
    } else if (!resL && resR) {
      pushUniqueSeg(seg.b, seg.a);
    }
  }

  const stitched = stitchSegmentsToPolys(kept).filter((loop) => Math.abs(polySignedArea(loop)) > 1);
  return {
    polys: stitched,
    cwFlags: stitched.map((loop) => polySignedArea(loop) < 0),
  };
}

/**
 * Runs geometric Pathfinder Boolean operations (`unite`, `subtract`, `intersect`, `exclude`)
 * across selected closed paths (or all closed paths if none are explicitly selected).
 */
export function applyPathfinder(paths: VectorPath[], op: PathfinderOp): VectorPath[] {
  const closedPaths = paths.filter((p) => p.closed && p.nodes.length >= 3);
  if (closedPaths.length < 2) return paths;

  const selectedClosed = closedPaths.filter((p) => p.nodes.some((n) => n.isSelected));
  const targetPaths = selectedClosed.length >= 2 ? selectedClosed : closedPaths;
  const targetIds = new Set(targetPaths.map((p) => p.id));
  const untouched = paths.filter((p) => !targetIds.has(p.id));

  let accPolys: Poly[] = [flattenVectorPath(targetPaths[0]!)].filter((p) => p.length >= 3);
  let accCWs: boolean[] = [false];

  for (let i = 1; i < targetPaths.length; i++) {
    const cutter = flattenVectorPath(targetPaths[i]!);
    if (cutter.length < 3) continue;

    if (op === "subtract") {
      const nextPolys: Poly[] = [];
      const nextCWs: boolean[] = [];
      for (let j = 0; j < accPolys.length; j++) {
        if (accCWs[j]) {
          // Existing hole stays a hole
          nextPolys.push(accPolys[j]!);
          nextCWs.push(true);
          continue;
        }
        const res = booleanPair(accPolys[j]!, cutter, "subtract");
        nextPolys.push(...res.polys);
        nextCWs.push(...res.cwFlags);
      }
      accPolys = nextPolys;
      accCWs = nextCWs;
    } else if (accPolys.length >= 1) {
      const base = accPolys[0]!;
      const res = booleanPair(base, cutter, op);
      accPolys = [...res.polys, ...accPolys.slice(1)];
      accCWs = [...res.cwFlags, ...accCWs.slice(1)];
    }
  }

  const converted: VectorPath[] = accPolys.map((poly, idx) => {
    const vp = polyToVectorPath(poly);
    if (!accCWs[idx]) return vp;
    // Preserve CW orientation for inner counter holes
    const contour: Contour = {
      start: [vp.nodes[0]!.x, vp.nodes[0]!.y],
      segs: vp.nodes.map((node, ni) => {
        const next = vp.nodes[(ni + 1) % vp.nodes.length]!;
        if (node.outHandle || next.inHandle) {
          return {
            t: "C" as const,
            c1: [node.outHandle?.x ?? node.x, node.outHandle?.y ?? node.y] as P,
            c2: [next.inHandle?.x ?? next.x, next.inHandle?.y ?? next.y] as P,
            p: [next.x, next.y] as P,
          };
        }
        return { t: "L" as const, p: [next.x, next.y] as P };
      }),
    };
    const area = signedArea(contour);
    if (area > 0) {
      return contoursToVectorPaths([reverseContour(contour)])[0] ?? vp;
    }
    return vp;
  });

  return [...untouched, ...converted];
}

// Apple Pencil / touch drawing: strokes live in a square pad that spans the whole em (ascender at the top edge,
// descender at the bottom), exactly like a template box, so a drawn glyph rasterises into the same tile the
// scanner produces and goes through the same Potrace tracing.
import { getStroke } from "perfect-freehand";
import { bboxOf, cubicAt, mapContours, type Contour } from "./contours";
import { DEFAULT_LASSO_THRESHOLD, resolveLasso, type CloseMode, type Point } from "./lasso";
import { TILE, TILE_ASCENDER, UNITS_PER_EM } from "./trace";

export type CapStyle = "flat" | "round" | "slab";
export type CornerStyle = "edged" | "rounded" | "slab";
export type CaliperMode = "off" | "locked";
export type SerifBracketStyle = "angled" | "refined" | "unbracketed" | "block";
export type TerminalStyle = "sans" | "serif" | "modern" | "slab" | "round";

export type BezierStrokeNode = {
  x: number;
  y: number;
  inX?: number;
  inY?: number;
  outX?: number;
  outY?: number;
  width?: number;
  terminalStyle?: TerminalStyle;
  cornerStyle?: CornerStyle;
};

export type QuickShapeGeometry =
  | {
      type: "line";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      serifBracket?: SerifBracketStyle;
      startCap?: CapStyle;
      endCap?: CapStyle;
      startBracket?: SerifBracketStyle;
      endBracket?: SerifBracketStyle;
    }
  | {
      type: "polyline";
      points: { x: number; y: number }[];
      widths: number[];
      cornerStyle: CornerStyle;
      cornerStyles?: CornerStyle[];
      serifBracket?: SerifBracketStyle;
      startCap?: CapStyle;
      endCap?: CapStyle;
      startBracket?: SerifBracketStyle;
      endBracket?: SerifBracketStyle;
      filled?: boolean;
    }
  | {
      type: "bezierPath";
      closed: boolean;
      nodes: BezierStrokeNode[];
      cornerStyle?: CornerStyle;
    }
  | {
      type: "ellipse";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotation: number;
      contrast?: number;
      stressDeg?: number;
      filled?: boolean;
    };

/** One pen or lasso-fill stroke. `pts` is flat [x, y, pressure, …] with x/y as 0–1 fractions of the pad; `size` is the nib width in font units. */
export type Stroke = {
  kind?: "stroke" | "lassoFill";
  closeMode?: CloseMode;
  lassoThreshold?: number;
  size: number;
  erase?: boolean;
  pts: number[];
  smooth?: number;
  penStyle?: "pen" | "brush" | "calligraphy" | "flat";
  nibAngle?: number;
  capStyle?: CapStyle;
  quickShape?: QuickShapeGeometry;
};

/** Default smoothing (perfect-freehand streamline) for new strokes; 0 = raw, 1 = very smooth. */
export const DEFAULT_SMOOTH = 0.35;

function resolveLassoStroke(st: Stroke) {
  const n = Math.floor(st.pts.length / 3);
  const emPts: Point[] = [];
  for (let k = 0; k < n; k++) emPts.push([st.pts[k * 3]! * UNITS_PER_EM, st.pts[k * 3 + 1]! * UNITS_PER_EM]);
  return resolveLasso(
    emPts,
    st.closeMode ?? "far",
    st.lassoThreshold ?? DEFAULT_LASSO_THRESHOLD,
    st.smooth ?? DEFAULT_SMOOTH,
  );
}

type SegGeom = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  len: number;
  hw: number;
};

function rayIntersect(
  ax: number,
  ay: number,
  aux: number,
  auy: number,
  bx: number,
  by: number,
  bux: number,
  buy: number,
): [number, number] | null {
  const det = aux * buy - auy * bux;
  if (Math.abs(det) < 1e-5) return null;
  const t = ((bx - ax) * buy - (by - ay) * bux) / det;
  return [ax + aux * t, ay + auy * t];
}

function appendTerminalCap(
  out: [number, number][],
  x: number,
  y: number,
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  hw: number,
  cap: CapStyle,
  len: number,
  isEnd: boolean,
  serifBracket: SerifBracketStyle = "block",
) {
  // Outward unit axis pointing away from the segment at this tip.
  const outX = isEnd ? ux : -ux;
  const outY = isEnd ? uy : -uy;
  // Sweep sign so left->right at end and right->left at start stay consistent in CCW/CW polygon order.
  const lSide = isEnd ? 1 : -1;
  const rSide = -lSide;

  if (cap === "round") {
    const startAng = Math.atan2(lSide * ny, lSide * nx);
    const cross = lSide * nx * outY - lSide * ny * outX;
    const sweep = cross >= 0 ? Math.PI : -Math.PI;
    const steps = 12;
    for (let i = 0; i <= steps; i++) {
      const a = startAng + (i / steps) * sweep;
      out.push([x + Math.cos(a) * hw, y + Math.sin(a) * hw]);
    }
    return;
  }

  if (cap === "slab") {
    const isModernHairline = serifBracket === "unbracketed";
    const wingScale = serifBracket === "block" ? 1.0 : isModernHairline ? 0.92 : serifBracket === "refined" ? 0.8 : 0.78;
    const wing = Math.max(hw * wingScale, 14 / UNITS_PER_EM);
    const sh = hw + wing;
    const thicknessScale = serifBracket === "block" ? 0.72 : isModernHairline ? 0.28 : 0.5;
    const minThickness = (isModernHairline ? 7 : 14) / UNITS_PER_EM;
    const slabT = Math.min(len * 0.28, Math.max(hw * thicknessScale, minThickness));
    const ix = x - outX * slabT;
    const iy = y - outY * slabT;
    const bracketDx = serifBracket === "refined" ? outX * (slabT * 0.42) : serifBracket === "angled" ? outX * (slabT * 0.28) : 0;

    if (serifBracket === "refined" || serifBracket === "angled") {
      // Bracketed transition from stem edge into serif pad
      out.push([ix - outX * (slabT * 0.35) + lSide * nx * hw, iy - outY * (slabT * 0.35) + lSide * ny * hw]);
      out.push([ix + bracketDx * 0.2 + lSide * nx * sh, iy + bracketDx * 0.2 + lSide * ny * sh]);
    } else {
      out.push([ix + lSide * nx * hw, iy + lSide * ny * hw]);
      out.push([ix + lSide * nx * sh, iy + lSide * ny * sh]);
    }

    const angleShift = serifBracket === "angled" && !isEnd ? outX * (slabT * 0.22) : 0;
    out.push([x - angleShift + lSide * nx * sh, y - angleShift + lSide * ny * sh]);
    out.push([x + rSide * nx * sh, y + rSide * ny * sh]);

    if (serifBracket === "refined" || serifBracket === "angled") {
      out.push([ix + bracketDx * 0.2 + rSide * nx * sh, iy + bracketDx * 0.2 + rSide * ny * sh]);
      out.push([ix - outX * (slabT * 0.35) + rSide * nx * hw, iy - outY * (slabT * 0.35) + rSide * ny * hw]);
    } else {
      out.push([ix + rSide * nx * sh, iy + rSide * ny * sh]);
      out.push([ix + rSide * nx * hw, iy + rSide * ny * hw]);
    }
    return;
  }

  out.push([x + lSide * nx * hw, y + lSide * ny * hw]);
  out.push([x + rSide * nx * hw, y + rSide * ny * hw]);
}

function appendCornerJoin(
  out: [number, number][],
  vx: number,
  vy: number,
  a: SegGeom,
  b: SegGeom,
  side: 1 | -1,
  isOuter: boolean,
  cornerStyle: CornerStyle,
) {
  const pax = vx + side * a.nx * a.hw;
  const pay = vy + side * a.ny * a.hw;
  const pbx = vx + side * b.nx * b.hw;
  const pby = vy + side * b.ny * b.hw;
  const miter = rayIntersect(pax, pay, a.ux, a.uy, pbx, pby, b.ux, b.uy);
  const maxR = 3.8 * Math.max(a.hw, b.hw);

  if (!isOuter) {
    if (miter && Math.hypot(miter[0] - vx, miter[1] - vy) <= Math.min(a.len, b.len) * 0.95 + Math.max(a.hw, b.hw)) {
      out.push(miter);
    } else {
      out.push([pax, pay], [vx, vy], [pbx, pby]);
    }
    return;
  }

  if (cornerStyle === "rounded") {
    const angA = Math.atan2(side * a.ny, side * a.nx);
    const angB = Math.atan2(side * b.ny, side * b.nx);
    let dAng = angB - angA;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const r = a.hw + (b.hw - a.hw) * t;
      const ang = angA + dAng * t;
      out.push([vx + Math.cos(ang) * r, vy + Math.sin(ang) * r]);
    }
    return;
  }

  if (cornerStyle === "slab") {
    const sumX = side * (a.nx + b.nx);
    const sumY = side * (a.ny + b.ny);
    const sumLen = Math.hypot(sumX, sumY);
    const bx = sumLen > 1e-5 ? sumX / sumLen : miter ? (miter[0] - vx) / (Math.hypot(miter[0] - vx, miter[1] - vy) || 1) : side * a.nx;
    const by = sumLen > 1e-5 ? sumY / sumLen : miter ? (miter[1] - vy) / (Math.hypot(miter[0] - vx, miter[1] - vy) || 1) : side * a.ny;
    const px = -by;
    const py = bx;
    const miterDist = miter ? Math.min(maxR, Math.hypot(miter[0] - vx, miter[1] - vy)) : Math.max(a.hw, b.hw);
    const padExt = Math.max(Math.max(a.hw, b.hw) * 0.45, 12 / UNITS_PER_EM);
    const slabDist = miterDist + padExt;
    const pA = (pax - vx) * px + (pay - vy) * py;
    const pB = (pbx - vx) * px + (pby - vy) * py;
    const span = Math.max(Math.abs(pA), Math.abs(pB), Math.max(a.hw, b.hw) * 0.9);
    const signA = pA >= 0 ? 1 : -1;
    out.push(
      [pax, pay],
      [vx + bx * slabDist + px * signA * span, vy + by * slabDist + py * signA * span],
      [vx + bx * slabDist - px * signA * span, vy + by * slabDist - py * signA * span],
      [pbx, pby],
    );
    return;
  }

  // "edged": sharp miter corner (beveled cleanly only on extreme acute hairpins)
  if (miter) {
    const mDist = Math.hypot(miter[0] - vx, miter[1] - vy);
    if (mDist <= maxR) {
      out.push(miter);
      return;
    }
    const cx = miter[0] - vx;
    const cy = miter[1] - vy;
    const uxB = cx / mDist;
    const uyB = cy / mDist;
    const limitX = vx + uxB * maxR;
    const limitY = vy + uyB * maxR;
    const perpX = -uyB;
    const perpY = uxB;
    const c1 = rayIntersect(pax, pay, a.ux, a.uy, limitX, limitY, perpX, perpY);
    const c2 = rayIntersect(pbx, pby, b.ux, b.uy, limitX, limitY, perpX, perpY);
    if (c1 && c2) {
      out.push(c1, c2);
      return;
    }
  }
  out.push([pax, pay], [pbx, pby]);
}

function terminalToCapAndBracket(
  t: TerminalStyle | undefined,
  fallbackCap: CapStyle,
  fallbackBracket: SerifBracketStyle,
): { cap: CapStyle; bracket: SerifBracketStyle } {
  if (t === "sans") return { cap: "flat", bracket: "unbracketed" };
  if (t === "round") return { cap: "round", bracket: "unbracketed" };
  if (t === "modern") return { cap: "slab", bracket: "unbracketed" };
  if (t === "serif") return { cap: "slab", bracket: "refined" };
  if (t === "slab") return { cap: "slab", bracket: "block" };
  return { cap: fallbackCap, bracket: fallbackBracket };
}

function polylineOutline(
  vertices: { x: number; y: number }[],
  widths: number[],
  cap: CapStyle,
  cornerStyle: CornerStyle,
  serifBracket: SerifBracketStyle = "block",
  opts: {
    startCap?: CapStyle;
    endCap?: CapStyle;
    startBracket?: SerifBracketStyle;
    endBracket?: SerifBracketStyle;
    cornerStyles?: CornerStyle[];
  } = {},
): [number, number][] {
  const segs: SegGeom[] = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const p1 = vertices[i]!;
    const p2 = vertices[i + 1]!;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const w = widths[i] ?? widths[0] ?? 60;
    segs.push({
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      ux,
      uy,
      nx: -uy,
      ny: ux,
      len,
      hw: Math.max(1 / UNITS_PER_EM, (w / UNITS_PER_EM) * 0.5),
    });
  }

  if (!segs.length) {
    const v = vertices[0] ?? { x: 0.5, y: 0.5 };
    const hw = Math.max(1 / UNITS_PER_EM, ((widths[0] ?? 60) / UNITS_PER_EM) * 0.5);
    const poly: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      poly.push([v.x + Math.cos(a) * hw, v.y + Math.sin(a) * hw]);
    }
    return poly;
  }

  const leftChain: [number, number][] = [];
  const rightChain: [number, number][] = [];

  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i]!;
    const b = segs[i + 1]!;
    const cross = a.ux * b.uy - a.uy * b.ux;
    if (Math.abs(cross) < 1e-4 && a.ux * b.ux + a.uy * b.uy > 0) {
      leftChain.push([a.x2 + a.nx * ((a.hw + b.hw) * 0.5), a.y2 + a.ny * ((a.hw + b.hw) * 0.5)]);
      rightChain.push([a.x2 - a.nx * ((a.hw + b.hw) * 0.5), a.y2 - a.ny * ((a.hw + b.hw) * 0.5)]);
    } else {
      // In y-down coords with n = (-uy, ux): cross > 0 turns clockwise (right), so -n (rightChain) is OUTER and +n (leftChain) is INNER.
      const leftOuter = cross < 0;
      const jointCorner = opts.cornerStyles?.[i] ?? cornerStyle;
      appendCornerJoin(leftChain, a.x2, a.y2, a, b, 1, leftOuter, jointCorner);
      appendCornerJoin(rightChain, a.x2, a.y2, a, b, -1, !leftOuter, jointCorner);
    }
  }

  const poly: [number, number][] = [];
  const first = segs[0]!;
  const last = segs[segs.length - 1]!;
  const startCap = opts.startCap ?? cap;
  const endCap = opts.endCap ?? cap;
  const startBracket = opts.startBracket ?? serifBracket;
  const endBracket = opts.endBracket ?? serifBracket;
  // Start cap ends cleanly at first's +n (left side), then runs leftChain -> end cap -> reversed rightChain.
  appendTerminalCap(poly, first.x1, first.y1, first.ux, first.uy, first.nx, first.ny, first.hw, startCap, first.len, false, startBracket);
  for (const pt of leftChain) poly.push(pt);
  appendTerminalCap(poly, last.x2, last.y2, last.ux, last.uy, last.nx, last.ny, last.hw, endCap, last.len, true, endBracket);
  for (let i = rightChain.length - 1; i >= 0; i--) poly.push(rightChain[i]!);
  return poly;
}

function bezierPathOutline(
  nodes: BezierStrokeNode[],
  closed: boolean,
  defaultWidth: number,
  fallbackCap: CapStyle,
  fallbackCorner: CornerStyle,
): [number, number][] {
  if (!nodes.length) return [];
  if (nodes.length === 1) {
    const n = nodes[0]!;
    return polylineOutline([n], [n.width ?? defaultWidth], fallbackCap, fallbackCorner);
  }

  const polyPts: { x: number; y: number }[] = [{ x: nodes[0]!.x, y: nodes[0]!.y }];
  const segWidths: number[] = [];
  const vertexCornerStyles: CornerStyle[] = [];

  const segCount = closed ? nodes.length : nodes.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i]!;
    const b = nodes[(i + 1) % nodes.length]!;
    const wA = a.width ?? defaultWidth;
    const wB = b.width ?? defaultWidth;
    const hasCurve = a.outX !== undefined || a.outY !== undefined || b.inX !== undefined || b.inY !== undefined;
    const subSteps = hasCurve ? 24 : Math.abs(wA - wB) > 2 ? 6 : 1;

    for (let s = 1; s <= subSteps; s++) {
      const tMid = (s - 0.5) / subSteps;
      const tEnd = s / subSteps;
      const pt = hasCurve
        ? cubicAt(
            [a.x, a.y],
            [a.outX ?? a.x, a.outY ?? a.y],
            [b.inX ?? b.x, b.inY ?? b.y],
            [b.x, b.y],
            tEnd,
          )
        : [a.x + (b.x - a.x) * tEnd, a.y + (b.y - a.y) * tEnd];
      polyPts.push({ x: pt[0]!, y: pt[1]! });
      segWidths.push(wA + (wB - wA) * tMid);
      if (s < subSteps) {
        vertexCornerStyles.push("rounded");
      } else if (i < segCount - 1) {
        const isSmoothNode = b.inX !== undefined || b.outX !== undefined;
        vertexCornerStyles.push(b.cornerStyle ?? (isSmoothNode ? "rounded" : fallbackCorner));
      }
    }
  }

  if (!closed) {
    const startStyle = terminalToCapAndBracket(nodes[0]!.terminalStyle, fallbackCap, "block");
    const endStyle = terminalToCapAndBracket(nodes[nodes.length - 1]!.terminalStyle, fallbackCap, "block");
    return polylineOutline(polyPts, segWidths, fallbackCap, fallbackCorner, "block", {
      startCap: startStyle.cap,
      endCap: endStyle.cap,
      startBracket: startStyle.bracket,
      endBracket: endStyle.bracket,
      cornerStyles: vertexCornerStyles,
    });
  }

  // Closed Bezier path: build clean outer & inner offset chains across every segment, then connect with zero-width seam.
  const segs: SegGeom[] = [];
  for (let i = 0; i < polyPts.length - 1; i++) {
    const p1 = polyPts[i]!;
    const p2 = polyPts[i + 1]!;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    segs.push({
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      ux,
      uy,
      nx: -uy,
      ny: ux,
      len,
      hw: Math.max(1 / UNITS_PER_EM, ((segWidths[i] ?? defaultWidth) / UNITS_PER_EM) * 0.5),
    });
  }
  if (!segs.length) return [];

  const closeCorner = nodes[0]!.cornerStyle ?? fallbackCorner;
  const cornerAt = [...vertexCornerStyles, closeCorner];
  const leftLoop: [number, number][] = [];
  const rightLoop: [number, number][] = [];

  for (let i = 0; i < segs.length; i++) {
    const a = segs[i]!;
    const b = segs[(i + 1) % segs.length]!;
    const cross = a.ux * b.uy - a.uy * b.ux;
    if (Math.abs(cross) < 1e-4 && a.ux * b.ux + a.uy * b.uy > 0) {
      leftLoop.push([a.x2 + a.nx * ((a.hw + b.hw) * 0.5), a.y2 + a.ny * ((a.hw + b.hw) * 0.5)]);
      rightLoop.push([a.x2 - a.nx * ((a.hw + b.hw) * 0.5), a.y2 - a.ny * ((a.hw + b.hw) * 0.5)]);
    } else {
      const leftOuter = cross < 0;
      const cStyle = cornerAt[i] ?? fallbackCorner;
      appendCornerJoin(leftLoop, a.x2, a.y2, a, b, 1, leftOuter, cStyle);
      appendCornerJoin(rightLoop, a.x2, a.y2, a, b, -1, !leftOuter, cStyle);
    }
  }
  if (!leftLoop.length || !rightLoop.length) return [];
  const ring: [number, number][] = [...leftLoop, leftLoop[0]!, rightLoop[0]!];
  for (let i = rightLoop.length - 1; i >= 0; i--) {
    ring.push(rightLoop[i]!);
  }
  return ring;
}

function quickShapeOutline(st: Stroke): [number, number][] {
  const qs = st.quickShape!;
  const cap = st.capStyle ?? "flat";
  const hw = Math.max(1 / UNITS_PER_EM, (st.size / UNITS_PER_EM) * 0.5);

  if (qs.type === "line") {
    return polylineOutline(
      [
        { x: qs.x1, y: qs.y1 },
        { x: qs.x2, y: qs.y2 },
      ],
      [st.size],
      cap,
      "edged",
      qs.serifBracket,
      {
        ...(qs.startCap ? { startCap: qs.startCap } : null),
        ...(qs.endCap ? { endCap: qs.endCap } : null),
        ...(qs.startBracket ? { startBracket: qs.startBracket } : null),
        ...(qs.endBracket ? { endBracket: qs.endBracket } : null),
      },
    );
  }

  if (qs.type === "polyline") {
    if (qs.filled && qs.points.length >= 3) {
      const uniquePts =
        qs.points.length >= 4 &&
        Math.hypot(qs.points[0]!.x - qs.points[qs.points.length - 1]!.x, qs.points[0]!.y - qs.points[qs.points.length - 1]!.y) <= 1e-3
          ? qs.points.slice(0, -1)
          : qs.points;
      return uniquePts.map((pt): [number, number] => [pt.x, pt.y]);
    }
    return polylineOutline(qs.points, qs.widths, cap, qs.cornerStyle, qs.serifBracket, {
      ...(qs.startCap ? { startCap: qs.startCap } : null),
      ...(qs.endCap ? { endCap: qs.endCap } : null),
      ...(qs.startBracket ? { startBracket: qs.startBracket } : null),
      ...(qs.endBracket ? { endBracket: qs.endBracket } : null),
      ...(qs.cornerStyles ? { cornerStyles: qs.cornerStyles } : null),
    });
  }

  if (qs.type === "bezierPath") {
    return bezierPathOutline(qs.nodes, qs.closed, st.size, cap, qs.cornerStyle ?? "edged");
  }

  // Hollow ellipse/circle ring encoded as outer loop + inner reverse loop connected cleanly by zero-width bridge,
  // or solid filled ellipse when `qs.filled` is true.
  const hb = Math.max(1 / UNITS_PER_EM, ((qs.contrast ?? st.size) / UNITS_PER_EM) * 0.5);
  const cosR = Math.cos(qs.rotation);
  const sinR = Math.sin(qs.rotation);
  const stressRad = ((qs.stressDeg ?? 0) * Math.PI) / 180;
  const cosS = Math.cos(stressRad);
  const sinS = Math.sin(stressRad);
  const steps = 64;
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  const rxSafe = Math.max(1e-4, qs.rx);
  const rySafe = Math.max(1e-4, qs.ry);

  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const lx = rxSafe * c;
    const ly = rySafe * s;
    const px = qs.cx + lx * cosR - ly * sinR;
    const py = qs.cy + lx * sinR + ly * cosR;

    // Outward unit normal in local and world space.
    const nLocalX = c / rxSafe;
    const nLocalY = s / rySafe;
    const nLen = Math.hypot(nLocalX, nLocalY) || 1;
    const ulx = nLocalX / nLen;
    const uly = nLocalY / nLen;
    const nx = ulx * cosR - uly * sinR;
    const ny = ulx * sinR + uly * cosR;

    const snx = nx * cosS + ny * sinS;
    const sny = -nx * sinS + ny * cosS;
    const halfT = qs.filled ? 0 : Math.hypot(snx * hw, sny * hb);
    outer.push([px + nx * halfT, py + ny * halfT]);
    if (!qs.filled) {
      const inDist = Math.min(halfT, Math.min(rxSafe, rySafe) * 0.92);
      inner.push([px - nx * inDist, py - ny * inDist]);
    }
  }

  if (qs.filled) return outer;

  const ring: [number, number][] = [...outer];
  for (let i = inner.length - 1; i >= 0; i--) {
    ring.push(inner[i]!);
  }
  return ring;
}

/**
 * Smooth, pressure-tapered outline polygon (pad fractions) for a stroke drawn with smoothing.
 * Strokes saved before smoothing existed have no `smooth` and keep their original disc rendering.
 */
export function strokeOutline(st: Stroke, last = true): [number, number][] {
  if (st.quickShape) {
    return quickShapeOutline(st);
  }
  if (st.kind === "lassoFill") {
    const resolved = resolveLassoStroke(st);
    if (resolved.closed) {
      return resolved.polygon.map(([x, y]): [number, number] => [x / UNITS_PER_EM, y / UNITS_PER_EM]);
    }
    // Open lasso: fall through to normal nib outline using the stroke's style and size.
  }
  const n = Math.floor(st.pts.length / 3);
  const rawPts: [number, number, number][] = [];
  for (let k = 0; k < n; k++) rawPts.push([st.pts[k * 3]! * 1000, st.pts[k * 3 + 1]! * 1000, st.pts[k * 3 + 2]!]);
  const sm = st.smooth ?? DEFAULT_SMOOTH;
  const calligraphy = st.penStyle === "calligraphy" && !st.erase;
  const flatTip = st.penStyle === "flat" && !st.erase;
  const brushPen = st.penStyle === "brush" && !st.erase;
  const broadNib = calligraphy || flatTip;
  const penThinning = broadNib ? 0 : brushPen ? 0.75 : 0.18;
  const effectiveSize = Math.max(1, st.size);

  // Clamp pressure-based size variation so stroke width on bends never exceeds 1.25x nominal nib size,
  // and anchor sharp corner vertices (> 45 deg turn) so perfect-freehand does not fillet/cut the apex.
  const maxWidthPressure = penThinning > 0 ? Math.min(1, 0.5 + 0.125 / penThinning) : 1;
  const maxBendPressure = penThinning > 0 ? Math.min(maxWidthPressure, 0.5 + 0.08 / penThinning) : 1;
  const pts: [number, number, number][] = [];
  for (let k = 0; k < rawPts.length; k++) {
    const [x, y, rawP] = rawPts[k]!;
    let clampedP = Math.max(0.05, Math.min(maxWidthPressure, Number.isFinite(rawP) ? rawP : 0.5));
    let sharpCorner = false;
    if (k > 0 && k < rawPts.length - 1) {
      const prev = rawPts[k - 1]!;
      const next = rawPts[k + 1]!;
      const v1x = x - prev[0], v1y = y - prev[1];
      const v2x = next[0] - x, v2y = next[1] - y;
      const d1 = Math.hypot(v1x, v1y), d2 = Math.hypot(v2x, v2y);
      if (d1 > 1e-4 && d2 > 1e-4) {
        const cosA = (v1x * v2x + v1y * v2y) / (d1 * d2);
        if (cosA < 0.707) {
          sharpCorner = true;
          clampedP = Math.min(clampedP, maxBendPressure);
        }
      }
    }
    pts.push([x, y, clampedP]);
    if (sharpCorner) {
      // Anchor the exact apex in streamline filtering so the corner does not round/recede inward.
      pts.push([x, y, clampedP], [x, y, clampedP]);
    }
  }

  // Angled broad/chisel nib transform: rotate by -nibAngle, stretch thin axis to unit width, then invert.
  const nibAngleRad = ((flatTip ? (st.nibAngle ?? 0) : 45) * Math.PI) / 180;
  const cosN = Math.cos(nibAngleRad);
  const sinN = Math.sin(nibAngleRad);
  const narrowRatio = flatTip ? 0.14 : 0.22;
  const input = broadNib
    ? pts.map(([x, y, p]): [number, number, number] => [x * cosN + y * sinN, (-x * sinN + y * cosN) / narrowRatio, p])
    : pts;
  const out = getStroke(input, {
    size: (effectiveSize * 1.35 / UNITS_PER_EM) * 1000,
    thinning: penThinning,
    smoothing: flatTip ? 0.15 : 0.38,
    streamline: sm * 0.35,
    simulatePressure: false,
    last,
    start: { taper: brushPen ? effectiveSize * 0.5 : 0, cap: !flatTip && st.capStyle !== "flat" },
    end: { taper: brushPen ? effectiveSize * 0.8 : 0, cap: !flatTip && st.capStyle !== "flat" },
  });
  const polygon = out.map(([u = 0, v = 0]): [number, number] => {
    if (!broadNib) return [u / 1000, v / 1000];
    const vy = v * narrowRatio;
    return [(u * cosN - vy * sinN) / 1000, (u * sinN + vy * cosN) / 1000];
  });
  // Selective angle-aware outline rounding: preserve sharp corners/caps (> 45 deg), smooth gentle curves subtly.
  const rounded: [number, number][] = [];
  const len = polygon.length;
  for (let i = 0; i < len; i++) {
    const prev = polygon[(i + len - 1) % len]!;
    const at = polygon[i]!;
    const next = polygon[(i + 1) % len]!;

    const v1x = at[0] - prev[0], v1y = at[1] - prev[1];
    const v2x = next[0] - at[0], v2y = next[1] - at[1];
    const d1 = Math.hypot(v1x, v1y), d2 = Math.hypot(v2x, v2y);

    if (d1 < 1e-4 || d2 < 1e-4) {
      rounded.push(at);
      continue;
    }

    const cosAngle = (v1x * v2x + v1y * v2y) / (d1 * d2);
    if (cosAngle < 0.707) {
      rounded.push(at);
    } else {
      const start: [number, number] = [(prev[0] + at[0]) / 2, (prev[1] + at[1]) / 2];
      const end: [number, number] = [(at[0] + next[0]) / 2, (at[1] + next[1]) / 2];
      for (let j = 0; j <= 2; j++) {
        const t = j / 2, u = 1 - t;
        rounded.push([
          u * u * start[0] + 2 * u * t * at[0] + t * t * end[0],
          u * u * start[1] + 2 * u * t * at[1] + t * t * end[1],
        ]);
      }
    }
  }
  return rounded;
}

/** Nonzero-winding scanline fill of a polygon into a coverage buffer (4 sub-rows for anti-aliasing). */
function fillPolygon(cov: Float32Array, size: number, poly: [number, number][], erase: boolean) {
  if (poly.length < 3) return;
  const SUB = 4;
  const row = new Float32Array(size);
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of poly) { minY = Math.min(minY, y * size); maxY = Math.max(maxY, y * size); }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(size - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    row.fill(0);
    for (let s = 0; s < SUB; s++) {
      const sy = y + (s + 0.5) / SUB;
      const xs: { x: number; d: number }[] = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
        const ay = a[1] * size, by = b[1] * size;
        if ((ay <= sy) === (by <= sy)) continue;
        const t = (sy - ay) / (by - ay);
        xs.push({ x: (a[0] + (b[0] - a[0]) * t) * size, d: by > ay ? 1 : -1 });
      }
      xs.sort((p, q) => p.x - q.x);
      let w = 0;
      for (let i = 0; i < xs.length - 1; i++) {
        w += xs[i]!.d;
        if (!w) continue;
        const xa = Math.max(0, xs[i]!.x), xb = Math.min(size, xs[i + 1]!.x);
        for (let x = Math.floor(xa); x < xb; x++) row[x]! += (Math.min(x + 1, xb) - Math.max(x, xa)) / SUB;
      }
    }
    for (let x = 0; x < size; x++) {
      const a = Math.min(1, row[x]!);
      if (!a) continue;
      const i = y * size + x;
      cov[i] = erase ? cov[i]! * (1 - a) : Math.max(cov[i]!, a);
    }
  }
}

export const BRUSH_MIN = 0;
export const BRUSH_MAX = 160;
export const DEFAULT_BRUSH = 70;

/** Distance from the pad's top edge (0–1) of a vertical metric given in font units. */
export const unitsToPadY = (units: number) => (TILE_ASCENDER - units) / UNITS_PER_EM;
/** Pad fraction → font units (baseline 0, x from the pad's left edge). */
export const padToUnits = (fx: number, fy: number): [number, number] => [fx * UNITS_PER_EM, TILE_ASCENDER - fy * UNITS_PER_EM];

/** Nib width in font units for a pen pressure (0–1). Mouse and finger report 0.5, which gives the nominal size. */
export const nibWidth = (size: number, pressure: number) => size * (0.4 + 1.2 * Math.max(0, Math.min(1, pressure)));

/** Extra ascender headroom above capHeight/ascender (>= 150u) for tall Tamil vowel hooks & pulli dots (font units). */
export const CANVAS_HEADROOM = 160;
/** Generous left/right side margins so wide Tamil glyphs (ண, ள, ஞ) never clip (font units). */
export const CANVAS_SIDE_PAD = 80;
/** Minimum 20px transparent border pad around Potrace bitmap tiles so edge-reaching Bézier curves never truncate. */
export const RASTER_BORDER_PAD = 20;

/** Pixels around the tile edge that tracing ignores (matches clearBorder in prepareMask). */
export const SAFE_MARGIN = 0.045;

function rasterizeStrokes(strokes: Stroke[], innerSize: number, pad: number): Uint8Array {
  const totalSize = innerSize + pad * 2;
  const cov = new Float32Array(totalSize * totalSize);

  for (const st of strokes) {
    if (st.kind === "lassoFill" || st.smooth !== undefined) {
      const poly = strokeOutline(st);
      if (poly.length < 3) continue;
      const paddedPoly = poly.map(([x, y]): [number, number] => [
        (pad + x * innerSize) / totalSize,
        (pad + y * innerSize) / totalSize,
      ]);
      fillPolygon(cov, totalSize, paddedPoly, !!st.erase);
      continue;
    }
    const p = st.pts;
    const n = Math.floor(p.length / 3);
    if (!n) continue;
    const stamp = (cx: number, cy: number, r: number) => {
      const x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(totalSize - 1, Math.ceil(cx + r + 1));
      const y0 = Math.max(0, Math.floor(cy - r - 1)), y1 = Math.min(totalSize - 1, Math.ceil(cy + r + 1));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          const a = Math.max(0, Math.min(1, r + 0.5 - d));
          if (!a) continue;
          const i = y * totalSize + x;
          cov[i] = st.erase ? cov[i]! * (1 - a) : Math.max(cov[i]!, a);
        }
    };
    const rad = (pr: number) => Math.max(0.6, (nibWidth(st.size, pr) / UNITS_PER_EM) * innerSize * 0.5);
    let px = pad + p[0]! * innerSize, py = pad + p[1]! * innerSize, pr = rad(p[2]!);
    stamp(px, py, pr);
    for (let k = 1; k < n; k++) {
      const x = pad + p[k * 3]! * innerSize, y = pad + p[k * 3 + 1]! * innerSize, r = rad(p[k * 3 + 2]!);
      const steps = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 0.5));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        stamp(px + (x - px) * t, py + (y - py) * t, pr + (r - pr) * t);
      }
      px = x; py = y; pr = r;
    }
  }
  const out = new Uint8Array(totalSize * totalSize);
  for (let i = 0; i < out.length; i++) out[i] = 255 - Math.round(cov[i]! * 255);
  return out;
}

/**
 * Renders strokes into a grayscale tile (255 = paper, 0 = ink) by stamping anti-aliased discs along each segment.
 * Pass `pad > 0` for explicit border padding (`totalSize = size + pad * 2`). Pure across tests, workers, and browsers.
 */
export function strokesToTile(strokes: Stroke[], size = TILE, pad = 0): Uint8Array {
  return rasterizeStrokes(strokes, size, pad);
}

/**
 * Generates a Potrace-ready bitmap tile with a minimum 20px clear border pad around all edges
 * (expanding further if headroom strokes extend beyond `[0, 1]`), preventing edge truncation of Bézier curves.
 */
export function strokesToPotraceTile(
  strokes: Stroke[],
  innerSize = TILE,
  minPad = RASTER_BORDER_PAD,
): { tile: Uint8Array; tileSize: number; pad: number } {
  let overflow = 0;
  for (const st of strokes) {
    if (st.erase) continue;
    const halfNib = (st.size * (st.capStyle === "slab" ? 1.45 : 0.85)) / UNITS_PER_EM;
    for (let k = 0; k + 2 < st.pts.length; k += 3) {
      const fx = st.pts[k]!;
      const fy = st.pts[k + 1]!;
      overflow = Math.max(
        overflow,
        halfNib - fx,
        fx + halfNib - 1,
        halfNib - fy,
        fy + halfNib - 1,
      );
    }
  }
  const pad = Math.max(RASTER_BORDER_PAD, minPad, Math.ceil(overflow * innerSize) + 4);
  const tile = rasterizeStrokes(strokes, innerSize, pad);
  return { tile, tileSize: innerSize + pad * 2, pad };
}

/** True when the strokes leave any ink once erasing is applied (including headroom strokes). */
export function hasInk(strokes: Stroke[]): boolean {
  if (!strokes.some((s) => !s.erase && s.pts.length)) return false;
  return strokesToPotraceTile(strokes, 96, RASTER_BORDER_PAD).tile.some((v) => v < 128);
}

const round5 = (v: number) => Math.round(v * 100000) / 100000;

/** Rounds stroke points so saved projects stay small (≈0.1 font unit precision). */
export function compactStroke(s: Stroke): Stroke {
  const pts = s.pts.map((v) => Math.round(v * 10000) / 10000);
  if (!s.quickShape) return { ...s, pts };
  const qs =
    s.quickShape.type === "line"
      ? {
          type: "line" as const,
          x1: round5(s.quickShape.x1),
          y1: round5(s.quickShape.y1),
          x2: round5(s.quickShape.x2),
          y2: round5(s.quickShape.y2),
          ...(s.quickShape.serifBracket ? { serifBracket: s.quickShape.serifBracket } : null),
          ...(s.quickShape.startCap ? { startCap: s.quickShape.startCap } : null),
          ...(s.quickShape.endCap ? { endCap: s.quickShape.endCap } : null),
          ...(s.quickShape.startBracket ? { startBracket: s.quickShape.startBracket } : null),
          ...(s.quickShape.endBracket ? { endBracket: s.quickShape.endBracket } : null),
        }
      : s.quickShape.type === "polyline"
        ? {
            type: "polyline" as const,
            points: s.quickShape.points.map((pt) => ({ x: round5(pt.x), y: round5(pt.y) })),
            widths: s.quickShape.widths.slice(),
            cornerStyle: s.quickShape.cornerStyle,
            ...(s.quickShape.cornerStyles ? { cornerStyles: s.quickShape.cornerStyles.slice() } : null),
            ...(s.quickShape.serifBracket ? { serifBracket: s.quickShape.serifBracket } : null),
            ...(s.quickShape.startCap ? { startCap: s.quickShape.startCap } : null),
            ...(s.quickShape.endCap ? { endCap: s.quickShape.endCap } : null),
            ...(s.quickShape.startBracket ? { startBracket: s.quickShape.startBracket } : null),
            ...(s.quickShape.endBracket ? { endBracket: s.quickShape.endBracket } : null),
            ...(s.quickShape.filled ? { filled: true } : null),
          }
        : s.quickShape.type === "bezierPath"
          ? {
              type: "bezierPath" as const,
              closed: s.quickShape.closed,
              ...(s.quickShape.cornerStyle ? { cornerStyle: s.quickShape.cornerStyle } : null),
              nodes: s.quickShape.nodes.map((n) => ({
                x: round5(n.x),
                y: round5(n.y),
                ...(n.inX !== undefined && n.inY !== undefined ? { inX: round5(n.inX), inY: round5(n.inY) } : null),
                ...(n.outX !== undefined && n.outY !== undefined ? { outX: round5(n.outX), outY: round5(n.outY) } : null),
                ...(n.width !== undefined ? { width: n.width } : null),
                ...(n.terminalStyle ? { terminalStyle: n.terminalStyle } : null),
                ...(n.cornerStyle ? { cornerStyle: n.cornerStyle } : null),
              })),
            }
          : {
              type: "ellipse" as const,
              cx: round5(s.quickShape.cx),
              cy: round5(s.quickShape.cy),
              rx: round5(s.quickShape.rx),
              ry: round5(s.quickShape.ry),
              rotation: round5(s.quickShape.rotation),
              ...(s.quickShape.contrast !== undefined ? { contrast: s.quickShape.contrast } : null),
              ...(s.quickShape.stressDeg ? { stressDeg: s.quickShape.stressDeg } : null),
              ...(s.quickShape.filled ? { filled: true } : null),
            };
  return { ...s, pts, quickShape: qs };
}

/** Paints strokes onto a canvas of `px` CSS pixels square (already scaled for device pixel ratio). */
export function paintStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[], px: number, ink: string) {
  for (const st of strokes) paintStroke(ctx, st, px, ink);
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Translates all stroke points and any attached QuickShape geometry by `(dx, dy)`. */
export function translateStrokes(strokes: Stroke[], dx: number, dy: number, clamp = true): Stroke[] {
  if (dx === 0 && dy === 0) return strokes;
  const bound = (v: number) => (clamp ? clamp01(v) : v);
  return strokes.map((s) => {
    const pts = [...s.pts];
    for (let i = 0; i + 1 < pts.length; i += 3) {
      pts[i] = bound(pts[i]! + dx);
      pts[i + 1] = bound(pts[i + 1]! + dy);
    }
    let qs = s.quickShape;
    if (qs) {
      if (qs.type === "line") {
        qs = {
          ...qs,
          x1: bound(qs.x1 + dx),
          y1: bound(qs.y1 + dy),
          x2: bound(qs.x2 + dx),
          y2: bound(qs.y2 + dy),
        };
      } else if (qs.type === "polyline") {
        qs = {
          ...qs,
          points: qs.points.map((pt) => ({ x: bound(pt.x + dx), y: bound(pt.y + dy) })),
        };
      } else if (qs.type === "ellipse") {
        qs = {
          ...qs,
          cx: bound(qs.cx + dx),
          cy: bound(qs.cy + dy),
        };
      } else if (qs.type === "bezierPath") {
        qs = {
          ...qs,
          nodes: qs.nodes.map((n) => ({
            ...n,
            x: bound(n.x + dx),
            y: bound(n.y + dy),
            ...(n.inX !== undefined ? { inX: bound(n.inX + dx) } : null),
            ...(n.inY !== undefined ? { inY: bound(n.inY + dy) } : null),
            ...(n.outX !== undefined ? { outX: bound(n.outX + dx) } : null),
            ...(n.outY !== undefined ? { outY: bound(n.outY + dy) } : null),
          })),
        };
      }
    }
    return qs ? { ...s, pts, quickShape: qs } : { ...s, pts };
  });
}

/** Translates both drawn strokes and scanned base contours together in lockstep. */
export function translateUnifiedGeometry(
  strokes: Stroke[],
  scanOutline: Contour[] | null | undefined,
  dx: number,
  dy: number,
): { strokes: Stroke[]; scanOutline: Contour[] | null } {
  if (dx === 0 && dy === 0) {
    return { strokes, scanOutline: scanOutline ?? null };
  }
  const nextStrokes = translateStrokes(strokes, dx, dy, false);
  const nextScanOutline = scanOutline
    ? mapContours(scanOutline, ([x, y]) => [x + dx * UNITS_PER_EM, y - dy * UNITS_PER_EM])
    : null;
  return { strokes: nextStrokes, scanOutline: nextScanOutline };
}

/** Computes unified normalized `[0, 1]` bounding box enclosing both drawn strokes and scanned contours. */
export function computeCombinedBounds(
  strokes: Stroke[],
  scanOutline?: Contour[] | null,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const source = strokes.some((s) => !s.erase) ? strokes.filter((s) => !s.erase) : strokes;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const s of source) {
    for (let i = 0; i + 1 < s.pts.length; i += 3) {
      include(s.pts[i]!, s.pts[i + 1]!);
    }
    const qs = s.quickShape;
    if (qs) {
      if (qs.type === "line") {
        include(qs.x1, qs.y1);
        include(qs.x2, qs.y2);
      } else if (qs.type === "polyline") {
        for (const pt of qs.points) include(pt.x, pt.y);
      } else if (qs.type === "ellipse") {
        const r = Math.max(qs.rx, qs.ry);
        include(qs.cx - r, qs.cy - r);
        include(qs.cx + r, qs.cy + r);
      } else if (qs.type === "bezierPath") {
        for (const n of qs.nodes) include(n.x, n.y);
      }
    }
  }
  if (scanOutline && scanOutline.length > 0) {
    const bb = bboxOf(scanOutline);
    if (bb) {
      include(bb.xMin / UNITS_PER_EM, (TILE_ASCENDER - bb.yMax) / UNITS_PER_EM);
      include(bb.xMax / UNITS_PER_EM, (TILE_ASCENDER - bb.yMin) / UNITS_PER_EM);
    }
  }
  return Number.isFinite(minX) && minX <= maxX && minY <= maxY ? { minX, minY, maxX, maxY } : null;
}

/** Alias retained for stroke-only bounds callers. */
export const strokesBounds = (strokes: Stroke[]) => computeCombinedBounds(strokes);

export function paintStroke(ctx: CanvasRenderingContext2D, st: Stroke, px: number, ink: string, from = 0, last = true) {
  const p = st.pts;
  const n = Math.floor(p.length / 3);
  if (!n) return;
  if (st.kind === "lassoFill" || st.smooth !== undefined) {
    const poly = strokeOutline(st, last);
    if (poly.length < 3) return;
    ctx.save();
    ctx.globalCompositeOperation = st.erase ? "destination-out" : "source-over";
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.moveTo(poly[0]![0] * px, poly[0]![1] * px);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i]![0] * px, poly[i]![1] * px);
    ctx.closePath();
    ctx.fill("nonzero");
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = st.erase ? "destination-out" : "source-over";
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const w = (pr: number) => (nibWidth(st.size, pr) / UNITS_PER_EM) * px;
  if (n === 1 || from === 0) {
    ctx.beginPath();
    ctx.arc(p[0]! * px, p[1]! * px, w(p[2]!) / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let k = Math.max(1, from); k < n; k++) {
    ctx.beginPath();
    ctx.lineWidth = w((p[k * 3 - 1]! + p[k * 3 + 2]!) / 2);
    ctx.moveTo(p[k * 3 - 3]! * px, p[k * 3 - 2]! * px);
    ctx.lineTo(p[k * 3]! * px, p[k * 3 + 1]! * px);
    ctx.stroke();
  }
  ctx.restore();
}

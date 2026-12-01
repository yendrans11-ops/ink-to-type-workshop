// Interactive 8-point SVG selection bounding box with corner/edge scaling, outside-corner rotation, and UPM readout.
import type { BBox, P } from "@/lib/typecraft/contours";

export type TransformHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export type TransformHit =
  | {
      kind: "scale";
      handle: TransformHandle;
      pivot: P;
      spanX: number;
      spanY: number;
      lockX: boolean;
      lockY: boolean;
    }
  | {
      kind: "rotate";
      pivot: P;
    };

type Props = {
  bbox: BBox;
  fx: (x: number) => number;
  fy: (y: number) => number;
};

type HandleDef = {
  id: TransformHandle;
  sx: number;
  sy: number;
  pivot: P;
  lockX: boolean;
  lockY: boolean;
};

function getHandleDefs(bbox: BBox, fx: (x: number) => number, fy: (y: number) => number): HandleDef[] {
  const left = fx(bbox.xMin);
  const right = fx(bbox.xMax);
  const top = fy(bbox.yMax);
  const bottom = fy(bbox.yMin);
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  const cxFont = (bbox.xMin + bbox.xMax) / 2;
  const cyFont = (bbox.yMin + bbox.yMax) / 2;

  return [
    { id: "nw", sx: left, sy: top, pivot: [bbox.xMax, bbox.yMin], lockX: false, lockY: false },
    { id: "n", sx: midX, sy: top, pivot: [cxFont, bbox.yMin], lockX: true, lockY: false },
    { id: "ne", sx: right, sy: top, pivot: [bbox.xMin, bbox.yMin], lockX: false, lockY: false },
    { id: "e", sx: right, sy: midY, pivot: [bbox.xMin, cyFont], lockX: false, lockY: true },
    { id: "se", sx: right, sy: bottom, pivot: [bbox.xMin, bbox.yMax], lockX: false, lockY: false },
    { id: "s", sx: midX, sy: bottom, pivot: [cxFont, bbox.yMax], lockX: true, lockY: false },
    { id: "sw", sx: left, sy: bottom, pivot: [bbox.xMax, bbox.yMax], lockX: false, lockY: false },
    { id: "w", sx: left, sy: midY, pivot: [bbox.xMax, cyFont], lockX: false, lockY: true },
  ];
}

export function hitTestTransformBox(
  sx: number,
  sy: number,
  bbox: BBox,
  fx: (x: number) => number,
  fy: (y: number) => number,
): TransformHit | null {
  const handles = getHandleDefs(bbox, fx, fy);
  const spanX = Math.max(1e-3, bbox.xMax - bbox.xMin);
  const spanY = Math.max(1e-3, bbox.yMax - bbox.yMin);

  // Check scale handles first (9px hit radius in screen pixels).
  let bestScale: { def: HandleDef; dist: number } | null = null;
  for (const h of handles) {
    const d = Math.hypot(sx - h.sx, sy - h.sy);
    if (d <= 9 && (!bestScale || d < bestScale.dist)) {
      bestScale = { def: h, dist: d };
    }
  }
  if (bestScale) {
    const { def } = bestScale;
    return {
      kind: "scale",
      handle: def.id,
      pivot: def.pivot,
      spanX,
      spanY,
      lockX: def.lockX,
      lockY: def.lockY,
    };
  }

  // Check outer-corner rotation zones (~14px outside corners, radius 12px).
  const left = fx(bbox.xMin);
  const right = fx(bbox.xMax);
  const top = fy(bbox.yMax);
  const bottom = fy(bbox.yMin);
  const pivot: P = [(bbox.xMin + bbox.xMax) / 2, (bbox.yMin + bbox.yMax) / 2];

  const rotZones: Array<[number, number]> = [
    [left - 13, top - 13],
    [right + 13, top - 13],
    [right + 13, bottom + 13],
    [left - 13, bottom + 13],
  ];
  for (const [rx, ry] of rotZones) {
    if (Math.hypot(sx - rx, sy - ry) <= 12) {
      return { kind: "rotate", pivot };
    }
  }

  return null;
}

export function transformCursorForHit(hit: TransformHit | null): string | null {
  if (!hit) return null;
  if (hit.kind === "rotate") return "grab";
  switch (hit.handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
  }
}

export function TransformBox({ bbox, fx, fy }: Props) {
  const left = fx(bbox.xMin);
  const right = fx(bbox.xMax);
  const top = fy(bbox.yMax);
  const bottom = fy(bbox.yMin);
  const widthPx = Math.max(0, right - left);
  const heightPx = Math.max(0, bottom - top);
  const handles = getHandleDefs(bbox, fx, fy);

  const wUpm = Math.round(bbox.xMax - bbox.xMin);
  const hUpm = Math.round(bbox.yMax - bbox.yMin);
  const midX = (left + right) / 2;

  return (
    <g data-testid="transform-box">
      {/* Dashed bounding box frame */}
      <rect
        x={left}
        y={top}
        width={widthPx}
        height={heightPx}
        fill="none"
        className="stroke-guide"
        strokeWidth={1.25}
        strokeDasharray="4 3"
      />

      {/* Subtle outside-corner rotation rings */}
      {[
        { cx: left - 13, cy: top - 13 },
        { cx: right + 13, cy: top - 13 },
        { cx: right + 13, cy: bottom + 13 },
        { cx: left - 13, cy: bottom + 13 },
      ].map((rc, idx) => (
        <circle
          key={idx}
          cx={rc.cx}
          cy={rc.cy}
          r={3.5}
          fill="none"
          className="stroke-guide/60"
          strokeWidth={1.25}
        />
      ))}

      {/* 8 interactive scale handles */}
      {handles.map((h) => (
        <rect
          key={h.id}
          data-transform-handle={h.id}
          x={h.sx - 4}
          y={h.sy - 4}
          width={8}
          height={8}
          rx={1}
          className="fill-card stroke-guide"
          strokeWidth={1.5}
        />
      ))}

      {/* Dimensions readout in UPM */}
      <g transform={`translate(${midX}, ${bottom + 20})`}>
        <rect
          x={-44}
          y={-10}
          width={88}
          height={18}
          rx={4}
          className="fill-card/90 stroke-border"
          strokeWidth={1}
        />
        <text
          x={0}
          y={3}
          textAnchor="middle"
          className="fill-muted-foreground font-mono text-[10px]"
        >
          {wUpm} × {hUpm} u
        </text>
      </g>
    </g>
  );
}

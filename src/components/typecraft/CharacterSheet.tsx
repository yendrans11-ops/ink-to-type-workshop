// The on-screen character template sheet: every character of the project in a box with the same guides as the pad.
import { memo, useMemo } from "react";
import { Check } from "lucide-react";
import { toSvgD } from "@/lib/typecraft/contours";
import { CANVAS_HEADROOM, CANVAS_SIDE_PAD, unitsToPadY } from "@/lib/typecraft/drawing";
import type { Metrics } from "@/lib/typecraft/font";
import type { GlyphRecord } from "@/lib/typecraft/store";
import type { Slot } from "@/lib/typecraft/template";
import { TILE_ASCENDER, UNITS_PER_EM } from "@/lib/typecraft/trace";
import { getTileReferenceFontSize } from "@/lib/typecraft/tamilScaling";
import { cn } from "@/lib/utils";

export const isDrawn = (g: GlyphRecord | undefined) => !!g?.traced?.length && !g.empty;

const U = UNITS_PER_EM;

const Cell = memo(function Cell({
  slot,
  glyph,
  metrics,
  current,
  onSelect,
}: {
  slot: Slot;
  glyph: GlyphRecord | undefined;
  metrics: Metrics;
  current: boolean;
  onSelect: (id: string) => void;
}) {
  const d = useMemo(() => (glyph?.traced?.length && !glyph.empty ? toSvgD(glyph.traced, ([x, y]) => [x, TILE_ASCENDER - y], 0) : ""), [glyph?.traced, glyph?.empty]);
  const drawn = !!d;
  return (
    <button
      type="button"
      onClick={() => onSelect(slot.id)}
      aria-current={current || undefined}
      aria-label={`${slot.label}${drawn ? ", drawn" : ", not drawn"}`}
      className={cn("group flex min-w-0 flex-col gap-0.5 rounded-md p-1 text-left transition-colors hover:bg-accent", current && "bg-accent ring-2 ring-proof")}
    >
      <span className="flex items-center justify-between gap-1 px-0.5 text-[0.7rem] leading-none text-muted-foreground">
        <span className="truncate">{slot.label}</span>
        {drawn && <Check className="size-3 shrink-0 text-proof" />}
      </span>
      <svg viewBox={`${-CANVAS_SIDE_PAD} ${-CANVAS_HEADROOM} ${U + CANVAS_HEADROOM} ${U + CANVAS_HEADROOM}`} className="aspect-square w-full rounded-sm border bg-sheet">
        {[metrics.capHeight, metrics.xHeight].map((v) => (
          <line key={v} x1={-CANVAS_SIDE_PAD} x2={-CANVAS_SIDE_PAD + U + CANVAS_HEADROOM} y1={unitsToPadY(v) * U} y2={unitsToPadY(v) * U} className="stroke-guide-soft" strokeWidth={10} strokeDasharray="30 30" />
        ))}
        <line x1={-CANVAS_SIDE_PAD} x2={-CANVAS_SIDE_PAD + U + CANVAS_HEADROOM} y1={unitsToPadY(0) * U} y2={unitsToPadY(0) * U} className="stroke-guide" strokeWidth={14} />
        {drawn ? (
          <path d={d} className="fill-ink" />
        ) : (
          <text
            x={U / 2}
            y={unitsToPadY(0) * U}
            textAnchor="middle"
            fontSize={getTileReferenceFontSize(slot.label, /[\u0B80-\u0BFF]/u.test(slot.label))}
            className="fill-foreground/10"
            style={{ fontFamily: '"Noto Sans Tamil", "Mukta Malar", var(--font-sans)' }}
          >
            {slot.label}
          </text>
        )}
      </svg>
    </button>
  );
});

export function CharacterSheet({ slots, glyphs, metrics, currentId, onSelect, className }: { slots: Slot[]; glyphs: Record<string, GlyphRecord>; metrics: Metrics; currentId: string | null; onSelect: (id: string) => void; className?: string }) {
  return (
    <div className={cn("grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-1", className)} role="list" aria-label="Character sheet">
      {slots.map((s) => (
        <div role="listitem" key={s.id} className="min-w-0">
          <Cell slot={s} glyph={glyphs[s.id]} metrics={metrics} current={s.id === currentId} onSelect={onSelect} />
        </div>
      ))}
    </div>
  );
}

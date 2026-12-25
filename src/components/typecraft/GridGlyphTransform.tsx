import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Move, Redo2, RotateCcw, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { toSvgD } from "@/lib/typecraft/contours";
import { layoutGridGlyph, type GlyphParams } from "@/lib/typecraft/layout";
import type { GlyphRecord } from "@/lib/typecraft/store";
import type { Metrics } from "@/lib/typecraft/font";

type Props = {
  glyph: GlyphRecord;
  label: string;
  metrics: Metrics;
  onSave: (params: GlyphParams) => void;
  onPrev: () => void;
  onNext: () => void;
};

/** Layout-only edits: raw scans, strokes and Pen paths never get expanded or rewritten. */
export function GridGlyphTransform({ glyph, label, metrics, onSave, onPrev, onNext }: Props) {
  const [params, setParams] = useState(() => ({ ...glyph.params }));
  const [past, setPast] = useState<GlyphParams[]>([]);
  const [future, setFuture] = useState<GlyphParams[]>([]);
  const [saved, setSaved] = useState(glyph.params);
  const drag = useRef<{ id: number; startX: number; startY: number; base: GlyphParams; resize: boolean; radius: number; cx: number; cy: number } | null>(null);
  const laid = layoutGridGlyph(glyph.traced ?? [], params, glyph.isMark);
  const bb = laid.bbox;
  const dirty = JSON.stringify(params) !== JSON.stringify(saved);
  const commit = (next: GlyphParams) => {
    if (JSON.stringify(next) === JSON.stringify(params)) return;
    setPast([...past, params]); setFuture([]); setParams(next);
  };
  const undo = () => {
    const previous = past[past.length - 1];
    if (!previous) return;
    setFuture([...future, params]); setPast(past.slice(0, -1)); setParams(previous);
  };
  const redo = () => {
    const next = future[future.length - 1];
    if (!next) return;
    setPast([...past, params]); setFuture(future.slice(0, -1)); setParams(next);
  };
  const save = () => { onSave(params); setSaved(params); };
  const point = (event: React.PointerEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (matrix) {
      const screen = event.currentTarget.createSVGPoint();
      screen.x = event.clientX; screen.y = event.clientY;
      return screen.matrixTransform(matrix.inverse());
    }
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: -300 + (event.clientX - rect.left) * 1600 / rect.width, y: -1000 + (event.clientY - rect.top) * 1600 / rect.height };
  };
  return (
    <div className="flex min-h-0 flex-col gap-4 md:flex-row">
      <svg
        viewBox="-300 -1000 1600 1600"
        className="mx-auto aspect-square w-full max-w-[min(100%,calc(100dvh-16rem))] self-start touch-none rounded-lg border bg-sheet md:flex-1"
        role="img" aria-label="Move and resize letter"
        tabIndex={0}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
          const step = e.shiftKey ? 10 : 2;
          const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
          const delta = moves[e.key];
          if (delta) { e.preventDefault(); commit({ ...params, gridOffsetX: (params.gridOffsetX ?? 0) + delta[0], offsetY: params.offsetY + delta[1] }); }
        }}
        onPointerDown={(e) => {
          if (!bb || (e.pointerType === "mouse" && e.button !== 0) || (e.pointerType === "touch" && Math.max(e.width, e.height) > 40) || drag.current) return;
          const p = point(e);
          const resize = (e.target as Element).getAttribute("data-resize") === "true";
          if (!resize && (p.x < bb.xMin - 50 || p.x > bb.xMax + 50 || -p.y < bb.yMin - 50 || -p.y > bb.yMax + 50)) return;
          e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
          const cx = (bb.xMin + bb.xMax) / 2, cy = -(bb.yMin + bb.yMax) / 2;
          drag.current = { id: e.pointerId, startX: p.x, startY: p.y, base: params, resize, radius: Math.max(1, Math.hypot(p.x - cx, p.y - cy)), cx, cy };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const p = point(e);
          setParams(d.resize
            ? { ...d.base, scale: Math.max(0.1, Math.min(4, d.base.scale * Math.hypot(p.x - d.cx, p.y - d.cy) / d.radius)) }
            : { ...d.base, gridOffsetX: Math.round((d.base.gridOffsetX ?? 0) + p.x - d.startX), offsetY: Math.round(d.base.offsetY - p.y + d.startY) });
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          drag.current = null;
          if (JSON.stringify(d.base) !== JSON.stringify(params)) { setPast([...past, d.base]); setFuture([]); }
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onPointerCancel={() => { if (drag.current) setParams(drag.current.base); drag.current = null; }}
        onLostPointerCapture={() => { if (drag.current) setParams(drag.current.base); drag.current = null; }}
      >
        {[metrics.capHeight, metrics.xHeight, metrics.descender, 0].map((y) => <g key={y} className="pointer-events-none"><line x1={-300} x2={1300} y1={-y} y2={-y} className={y === 0 ? "stroke-guide" : "stroke-guide-soft"} strokeWidth={2} strokeDasharray={y === 0 ? undefined : "12 10"} /><text x={-275} y={-y - 12} className="fill-muted-foreground text-[22px]">{y === 0 ? "Baseline" : y === metrics.capHeight ? "Cap height" : y === metrics.xHeight ? "x-height" : "Descender"}</text></g>)}
        <path d={toSvgD(laid.contours, ([x, y]) => [x, -y])} className="fill-ink cursor-move" fillRule="nonzero" />
        {bb && <g data-testid="grid-transform-bounds">
          <rect x={bb.xMin} y={-bb.yMax} width={Math.max(1, bb.xMax - bb.xMin)} height={Math.max(1, bb.yMax - bb.yMin)} fill="transparent" className="stroke-proof cursor-move" strokeWidth={3} strokeDasharray="10 8" />
          {[[bb.xMin, -bb.yMax], [bb.xMax, -bb.yMax], [bb.xMin, -bb.yMin], [bb.xMax, -bb.yMin]].map(([x = 0, y = 0], i) => <g key={i}><rect data-resize="true" x={x - 40} y={y - 40} width={80} height={80} fill="transparent" className="cursor-nwse-resize" /><rect data-testid={`grid-resize-${i}`} data-resize="true" x={x - 10} y={y - 10} width={20} height={20} className="fill-card stroke-proof cursor-nwse-resize" strokeWidth={3} /></g>)}
        </g>}
      </svg>
      <div className="flex flex-col gap-4 md:w-60 md:shrink-0">
        <div className="flex items-center justify-between gap-2"><Button variant="outline" size="icon" className="size-11" onClick={() => { if (dirty) save(); onPrev(); }} aria-label="Save and previous character"><ArrowLeft /></Button><span className="font-display text-3xl">{label}</span><Button variant="outline" size="icon" className="size-11" onClick={() => { if (dirty) save(); onNext(); }} aria-label="Save and next character"><ArrowRight /></Button></div>
        <p className="text-sm text-muted-foreground"><Move className="mr-1 inline size-4" />Drag the letter to move it. Drag a corner to resize. Original strokes stay editable.</p>
        {([
          ["Size", "scale", 0.1, 4, 0.01], ["Horizontal position", "gridOffsetX", -1000, 1000, 1], ["Vertical position", "offsetY", -1000, 1000, 1], ["Rotation", "rotation", -180, 180, 1],
        ] as const).map(([label, key, min, max, step]) => <div key={key} className="space-y-2"><div className="flex justify-between text-sm"><span>{label}</span><span className="font-mono text-xs">{key === "scale" ? `${Math.round(params.scale * 100)}%` : `${params[key] ?? 0}${key === "rotation" ? "°" : " u"}`}</span></div><Slider aria-label={label} min={min} max={max} step={step} value={[params[key] ?? 0]} onValueChange={([v]) => { if (v !== undefined) commit({ ...params, [key]: v }); }} /></div>)}
        <Button variant="outline" className="h-11" onClick={() => commit({ ...params, gridOffsetX: 0 })}>Center horizontally</Button>
        <div className="flex gap-2"><Button variant="outline" className="h-11 flex-1" disabled={!past.length} onClick={undo} aria-label="Undo transform"><Undo2 /></Button><Button variant="outline" className="h-11 flex-1" disabled={!future.length} onClick={redo} aria-label="Redo transform"><Redo2 /></Button><Button variant="outline" className="h-11 flex-1" onClick={() => commit({ ...params, scale: 1, rotation: 0, gridOffsetX: 0, offsetY: 0 })} aria-label="Reset transform"><RotateCcw /></Button></div>
        <Button className="h-11" disabled={!dirty} onClick={save}><Save /> Save adjustments</Button>
        <p className="text-xs text-muted-foreground">Horizontal placement only affects Grid. Studio LSB and RSB stay unchanged. Size, rotation and height also update your font.</p>
      </div>
    </div>
  );
}

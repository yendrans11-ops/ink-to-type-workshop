// Dedicated Production Vector Pen Tool Workspace (/pen) built on the isolated vectorPenEngine.
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Ban,
  Check,
  ChevronLeft,
  ChevronRight,
  Combine,
  Eye,
  Hand,
  Layers,
  Minimize2,
  Minus,
  MousePointer2,
  Navigation,
  PanelRightClose,
  PanelRightOpen,
  PenTool,
  Plus,
  Redo2,
  Scissors,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { CharacterSheet, isDrawn } from "@/components/typecraft/CharacterSheet";
import { Loading } from "@/components/typecraft/EmptyProject";
import {
  VectorPenPad,
  type VectorPenPadHandle,
  type VectorPenStateSummary,
} from "@/components/typecraft/VectorPenPad";
import {
  DEFAULT_SERIF_CONFIG,
  DEFAULT_VECTOR_STYLE,
  type SerifConfig,
  type StrokeJoin,
  type TypographicCap,
  type VectorPath,
  type VectorPathStyle,
} from "@/lib/typecraft/vectorPenEngine";
import { formatCodepoint } from "@/lib/typecraft/charsets";
import type { Contour } from "@/lib/typecraft/contours";
import { DEFAULT_PARAMS, layoutGlyph, unlayoutContours } from "@/lib/typecraft/layout";
import type { PathfinderOp } from "@/lib/typecraft/pathfinder";
import { flushProjectWrite, useProject } from "@/lib/typecraft/store";
import { charText, isTamilCp } from "@/lib/typecraft/tamil";
import { buildTemplateLayout, type Slot } from "@/lib/typecraft/template";
import { useCompiledFont } from "@/lib/typecraft/useCompiledFont";
import { useInstantFont } from "@/lib/typecraft/useInstantFont";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/pen")({
  validateSearch: (s: Record<string, unknown>): { c?: string } => (typeof s["c"] === "string" ? { c: s["c"] } : {}),
  head: () => ({
    meta: [
      { title: "Vector Pen Tool — TypeCraft" },
      { name: "description", content: "Draw Bézier font contours with Apple Pencil, Affinity multi-touch cusp control, and Illustrator shortcuts." },
      { property: "og:title", content: "Vector Pen Tool — TypeCraft" },
      { property: "og:description", content: "Draw and refine editable font outlines with Apple Pencil or a mouse." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PenPage,
});

function PenPage() {
  const hydrated = useProject((s) => s.hydrated);
  const charsetIds = useProject((s) => s.charsetIds);
  const customCharsets = useProject((s) => s.customCharsets);
  const extraChars = useProject((s) => s.extraChars);
  const glyphs = useProject((s) => s.glyphs);
  const metrics = useProject((s) => s.metrics);
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/pen" });

  const layout = useMemo(
    () => buildTemplateLayout(charsetIds, extraChars, "print", customCharsets),
    [charsetIds, extraChars, customCharsets],
  );
  const slots = layout.slots;

  const [selId, setSelId] = useState<string | null>(null);
  const [ghost, setGhost] = useState(true);
  const [touchDrawFallback, setTouchDrawFallback] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth >= 1280) {
      setSheetOpen(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated || selId || !slots.length) return;
    const st = useProject.getState();
    const first = slots.find((s) => s.id === search.c) ?? slots.find((s) => !isDrawn(st.glyphs[s.id])) ?? slots[0]!;
    setSelId(first.id);
  }, [hydrated, slots, selId, search.c]);

  const select = useCallback(
    (id: string) => {
      setSelId(id);
      void navigate({ search: { c: id }, replace: true });
    },
    [navigate],
  );

  const slot = slots.find((s) => s.id === selId) ?? slots[0] ?? null;
  const idx = slot ? slots.indexOf(slot) : -1;

  const go = useCallback(
    (d: number) => {
      if (!slots.length) return;
      const next = slots[(idx + d + slots.length) % slots.length];
      if (next) select(next.id);
    },
    [slots, idx, select],
  );

  if (!hydrated) return <Loading />;

  if (!slot) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <div className="max-w-md rounded-lg border border-dashed p-10 text-center">
          <p className="font-display text-2xl">Pick some characters to draw</p>
          <p className="mt-2 text-sm text-muted-foreground">Choose English or Tamil character sets on the Template page.</p>
          <Button asChild className="mt-5">
            <Link to="/template">Choose character sets</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <PenWorkspace
      slot={slot}
      glyph={glyphs[slot.id]}
      metrics={metrics}
      slots={slots}
      idx={idx}
      ghost={ghost}
      onGhost={setGhost}
      touchDrawFallback={touchDrawFallback}
      onTouchDrawFallback={setTouchDrawFallback}
      sheetOpen={sheetOpen}
      onToggleSheet={() => setSheetOpen((v) => !v)}
      onPrev={() => go(-1)}
      onNext={() => go(1)}
      onSelectSlot={select}
    />
  );
}

function PenWorkspace({
  slot,
  glyph,
  metrics,
  slots,
  idx,
  ghost,
  onGhost,
  touchDrawFallback,
  onTouchDrawFallback,
  sheetOpen,
  onToggleSheet,
  onPrev,
  onNext,
  onSelectSlot,
}: {
  slot: Slot;
  glyph: ReturnType<typeof useProject.getState>["glyphs"][string] | undefined;
  metrics: ReturnType<typeof useProject.getState>["metrics"];
  slots: Slot[];
  idx: number;
  ghost: boolean;
  onGhost: (v: boolean) => void;
  touchDrawFallback: boolean;
  onTouchDrawFallback: (v: boolean) => void;
  sheetOpen: boolean;
  onToggleSheet: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSelectSlot: (id: string) => void;
}) {
  const penRef = useRef<VectorPenPadHandle>(null);
  const [simplifyTolerance, setSimplifyTolerance] = useState(6);
  const [simplifyBadge, setSimplifyBadge] = useState<string | null>(null);
  const [activeSwatch, setActiveSwatch] = useState<"fill" | "stroke">("fill");
  const [summary, setSummary] = useState<VectorPenStateSummary>({
    tool: "pen",
    activePathId: null,
    activeNodeCount: 0,
    selectedCount: 0,
    hasClosedPaths: false,
    hasMultipleClosedPaths: false,
    canUndo: false,
    canRedo: false,
    pathCount: 0,
    activeStyle: { ...DEFAULT_VECTOR_STYLE },
    selectedStyle: null,
    isAltHeld: false,
    isShiftHeld: false,
    isCmdHeld: false,
    isSpaceHeld: false,
  });

  const displayStyle: VectorPathStyle = summary.selectedStyle ?? summary.activeStyle;

  useEffect(() => {
    setSimplifyBadge(null);
  }, [slot.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as Partial<HTMLElement> | null;
      if (typeof target?.closest === "function" && target.closest("input, textarea, select, [role=slider], [contenteditable]")) {
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!e.shiftKey && e.key.toLowerCase() === "x") {
          e.preventDefault();
          setActiveSwatch((prev) => (prev === "fill" ? "stroke" : "fill"));
        } else if (e.key === "/") {
          e.preventDefault();
          penRef.current?.updateStyle(activeSwatch === "fill" ? { fill: false } : { stroke: false });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSwatch]);

  // Compute initial laid-out contours ONLY when switching to a different character slot
  const initialContours = useMemo(() => {
    if (!glyph?.traced?.length || glyph.empty) return null;
    return layoutGlyph(glyph.traced, glyph.params, glyph.isMark).contours;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot.id]);

  const handleContoursChange = useCallback(
    (contours: Contour[], vectorPaths?: VectorPath[]) => {
      const st = useProject.getState();
      const existing = st.glyphs[slot.id];
      if (!contours.length && !existing && !vectorPaths?.length) return;
      if (existing) {
        const currentLaid = layoutGlyph(existing.traced ?? [], existing.params, existing.isMark);
        const { traced, paramsPatch } = unlayoutContours(contours, existing.params, existing.isMark, currentLaid);
        st.setVectorContours(slot.id, traced, paramsPatch, slot, vectorPaths);
      } else {
        const baseParams = { ...DEFAULT_PARAMS, ...(slot.isMark ? { lsb: 0, rsb: 20 } : null) };
        const emptyLaid = layoutGlyph([], baseParams, slot.isMark);
        const { traced, paramsPatch } = unlayoutContours(contours, baseParams, slot.isMark, emptyLaid);
        st.setVectorContours(slot.id, traced, paramsPatch, slot, vectorPaths);
      }
    },
    [slot],
  );

  const navigateSafe = useCallback(
    (dir: "prev" | "next") => {
      penRef.current?.finishPath();
      void flushProjectWrite();
      if (dir === "prev") onPrev();
      else onNext();
    },
    [onPrev, onNext],
  );

  const glyphs = useProject((s) => s.glyphs);
  const tamil = isTamilCp(slot.cp);
  const drawnCount = slots.filter((sl) => isDrawn(glyphs[sl.id])).length;

  const handlePathfinder = (op: PathfinderOp) => {
    setSimplifyBadge(null);
    penRef.current?.applyPathfinder(op);
  };

  const handleSimplify = () => {
    const res = penRef.current?.applySimplify(simplifyTolerance);
    if (res) {
      setSimplifyBadge(`Nodes: ${res.beforeCount} → ${res.afterCount} (${res.reductionPct}% reduction)`);
    }
  };

  const intersectIcon = (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <rect x="2" y="2" width="8" height="8" rx="1" />
      <rect x="6" y="6" width="8" height="8" rx="1" />
      <rect x="6" y="6" width="4" height="4" fill="currentColor" stroke="none" />
    </svg>
  );

  const WEIGHT_PRESETS: { value: number; label: string }[] = [
    { value: 10, label: "10u" },
    { value: 24, label: "24u" },
    { value: 48, label: "48u" },
    { value: 80, label: "80u" },
    { value: 120, label: "120u" },
  ];

  const CAP_OPTIONS: { id: TypographicCap; label: string; title: string; icon: React.ReactNode }[] = [
    {
      id: "sans",
      label: "Sans",
      title: "Sans-Serif Cap: Clean flat perpendicular cut",
      icon: (
        <svg viewBox="0 0 18 14" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M2 3h11v8H2z" className="fill-current/15" />
          <line x1="13" y1="2.5" x2="13" y2="11.5" />
        </svg>
      ),
    },
    {
      id: "slab",
      label: "Slab",
      title: "Slab Serif Cap: Rectangular block serif",
      icon: (
        <svg viewBox="0 0 18 14" className="size-4" fill="currentColor" stroke="currentColor" strokeWidth="1" aria-hidden>
          <path d="M6 12V4.5H2.5V2h13v2.5H12V12z" />
        </svg>
      ),
    },
    {
      id: "serif",
      label: "Serif",
      title: "Bracketed Serif Cap: Roman curved bracket serif",
      icon: (
        <svg viewBox="0 0 18 14" className="size-4" fill="currentColor" stroke="currentColor" strokeWidth="1" aria-hidden>
          <path d="M6.5 12V6.5C6.5 4.7 5.1 3.8 2.5 3.6V2h13v1.6c-2.6.2-4 1.1-4 2.9V12z" />
        </svg>
      ),
    },
    {
      id: "round",
      label: "Round",
      title: "Round Cap: Smooth semicircular cap",
      icon: (
        <svg viewBox="0 0 18 14" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M2 3h9a4 4 0 0 1 0 8H2z" className="fill-current/15" />
        </svg>
      ),
    },
  ];

  const serifCfg: SerifConfig = displayStyle.serifConfig ?? DEFAULT_SERIF_CONFIG;
  const updateSerifCfg = (patch: Partial<SerifConfig>) =>
    penRef.current?.updateStyle({
      stroke: true,
      serifConfig: { ...serifCfg, ...patch },
    });

  const JOIN_OPTIONS: { id: StrokeJoin; label: string; icon: React.ReactNode }[] = [
    {
      id: "miter",
      label: "Miter",
      icon: (
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M3 13V3h10" strokeLinejoin="miter" strokeWidth="4.5" className="opacity-25" />
          <path d="M3 13V3h10" strokeLinejoin="miter" />
        </svg>
      ),
    },
    {
      id: "round",
      label: "Round",
      icon: (
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M3 13V3h10" strokeLinejoin="round" strokeWidth="4.5" className="opacity-25" />
          <path d="M3 13V5a2 2 0 0 1 2-2h8" />
        </svg>
      ),
    },
    {
      id: "bevel",
      label: "Bevel",
      icon: (
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M3 13V3h10" strokeLinejoin="bevel" strokeWidth="4.5" className="opacity-25" />
          <path d="M3 13V6l3-3h7" />
        </svg>
      ),
    },
  ];

  const strokeAndFillControls = (
    <div className="space-y-3" data-testid="pen-stroke-fill-panel">
      <div className="flex items-center justify-between">
        <p className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Fill &amp; Stroke</p>
        <span className="font-mono text-[0.62rem] text-muted-foreground">
          {summary.selectedCount > 0 ? "Selected" : "Active"}
        </span>
      </div>

      {/* Illustrator Overlapping Dual Swatch Box + Swap / None / Default */}
      <div className="flex items-center gap-2">
        <div className="relative size-11 shrink-0" role="group" aria-label="Fill and Stroke swatches">
          {/* Stroke Swatch (back / bottom-right hollow frame) */}
          <button
            type="button"
            onClick={() => {
              if (activeSwatch === "stroke") {
                penRef.current?.updateStyle({ stroke: !displayStyle.stroke });
              } else {
                setActiveSwatch("stroke");
              }
            }}
            aria-label="Stroke swatch"
            aria-pressed={displayStyle.stroke}
            title={`Stroke (${displayStyle.stroke ? `${displayStyle.strokeWidth}u` : "None"}) · X to focus, click again to toggle`}
            className={cn(
              "absolute right-0 bottom-0 flex size-7 items-center justify-center rounded-sm border bg-sheet transition-all touch-manipulation",
              activeSwatch === "stroke" ? "z-20 ring-2 ring-primary ring-offset-1" : "z-0 opacity-90",
            )}
          >
            {displayStyle.stroke ? (
              <span className="size-full rounded-[2px] border-[4px] border-foreground bg-sheet" />
            ) : (
              <svg viewBox="0 0 24 24" className="size-full" aria-hidden>
                <line x1="3" y1="21" x2="21" y2="3" className="stroke-destructive" strokeWidth="2.5" />
              </svg>
            )}
          </button>

          {/* Fill Swatch (front / top-left solid square) */}
          <button
            type="button"
            onClick={() => {
              if (activeSwatch === "fill") {
                penRef.current?.updateStyle({ fill: !displayStyle.fill });
              } else {
                setActiveSwatch("fill");
              }
            }}
            aria-label="Fill swatch"
            aria-pressed={displayStyle.fill}
            title={`Fill (${displayStyle.fill ? "Solid" : "None"}) · X to focus, click again to toggle`}
            className={cn(
              "absolute top-0 left-0 flex size-7 items-center justify-center rounded-sm border transition-all touch-manipulation",
              displayStyle.fill ? "bg-foreground border-foreground" : "bg-sheet border-border",
              activeSwatch === "fill" ? "z-20 ring-2 ring-primary ring-offset-1" : "z-10",
            )}
          >
            {!displayStyle.fill && (
              <svg viewBox="0 0 24 24" className="size-full" aria-hidden>
                <line x1="3" y1="21" x2="21" y2="3" className="stroke-destructive" strokeWidth="2.5" />
              </svg>
            )}
          </button>
        </div>

        <div className="flex flex-1 flex-wrap gap-1">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8 touch-manipulation"
            onClick={() => penRef.current?.swapFillStroke()}
            aria-label="Swap Fill and Stroke"
            title="Swap Fill & Stroke (Shift+X)"
          >
            <ArrowLeftRight className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8 touch-manipulation"
            onClick={() => penRef.current?.updateStyle(activeSwatch === "fill" ? { fill: false } : { stroke: false })}
            aria-label={`Set ${activeSwatch} to None`}
            title={`Set ${activeSwatch} to None (/)`}
          >
            <Ban className="size-3.5 text-destructive" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8 touch-manipulation"
            onClick={() => penRef.current?.resetDefaultStyle()}
            aria-label="Default Fill and Stroke"
            title="Default Fill & Stroke (D): Solid Fill + 48u Sans"
          >
            <span className="relative size-4" aria-hidden>
              <span className="absolute right-0 bottom-0 size-2.5 rounded-[1px] border-2 border-foreground bg-sheet" />
              <span className="absolute top-0 left-0 size-2.5 rounded-[1px] bg-foreground" />
            </span>
          </Button>
        </div>
      </div>

      {/* Stroke Weight Stepper, Slider (4u - 180u), and Presets */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1 text-xs">
          <span className="font-medium">Weight</span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-6 touch-manipulation"
              onClick={() =>
                penRef.current?.updateStyle({ stroke: true, strokeWidth: Math.max(4, displayStyle.strokeWidth - 4) })
              }
              aria-label="Decrease stroke weight"
              title="Decrease weight ([)"
            >
              <Minus className="size-3" />
            </Button>
            <span className="min-w-10 text-center font-mono tabular-nums text-muted-foreground" data-testid="stroke-weight-value">
              {Math.round(displayStyle.strokeWidth)} u
            </span>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-6 touch-manipulation"
              onClick={() =>
                penRef.current?.updateStyle({ stroke: true, strokeWidth: Math.min(200, displayStyle.strokeWidth + 4) })
              }
              aria-label="Increase stroke weight"
              title="Increase weight (])"
            >
              <Plus className="size-3" />
            </Button>
          </div>
        </div>
        <Slider
          value={[Math.min(180, Math.max(4, displayStyle.strokeWidth))]}
          min={4}
          max={180}
          step={1}
          onValueChange={([v]) => v !== undefined && penRef.current?.updateStyle({ stroke: true, strokeWidth: v })}
          aria-label="Stroke weight"
        />
        <div className="grid grid-cols-5 gap-1">
          {WEIGHT_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              onClick={() => penRef.current?.updateStyle({ stroke: true, strokeWidth: preset.value })}
              className={cn(
                "rounded border py-0.5 font-mono text-[0.62rem] transition-colors touch-manipulation",
                Math.round(displayStyle.strokeWidth) === preset.value && displayStyle.stroke
                  ? "border-primary bg-primary/15 text-primary font-semibold"
                  : "border-border bg-background/60 text-muted-foreground hover:bg-accent",
              )}
              title={`Set weight to ${preset.label}`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Typographic Cap Segmented Control + Serif/Slab Tuning Popover */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <p className="font-mono text-[0.62rem] uppercase tracking-wider text-muted-foreground">Terminal Cap</p>
          {(displayStyle.cap === "slab" || displayStyle.cap === "serif") && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-6 touch-manipulation"
                  aria-label="Serif tuning settings"
                  title="Tune serif overhang, thickness & bracket curve"
                >
                  <Settings2 className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent side="right" align="center" className="w-60 space-y-3 p-3">
                <div className="font-mono text-[0.65rem] font-semibold uppercase tracking-wider text-muted-foreground">
                  {displayStyle.cap === "serif" ? "Bracketed Serif Tuning" : "Slab Serif Tuning"}
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>Overhang</span>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {Math.round(serifCfg.overhangRatio * 100)}%
                    </span>
                  </div>
                  <Slider
                    value={[Math.round(serifCfg.overhangRatio * 100)]}
                    min={20}
                    max={150}
                    step={5}
                    onValueChange={([v]) => v !== undefined && updateSerifCfg({ overhangRatio: v / 100 })}
                    aria-label="Serif overhang"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>Thickness / Depth</span>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {Math.round(serifCfg.depthRatio * 100)}%
                    </span>
                  </div>
                  <Slider
                    value={[Math.round(serifCfg.depthRatio * 100)]}
                    min={20}
                    max={100}
                    step={5}
                    onValueChange={([v]) => v !== undefined && updateSerifCfg({ depthRatio: v / 100 })}
                    aria-label="Serif thickness"
                  />
                </div>
                {displayStyle.cap === "serif" && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>Bracket Curve</span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {Math.round(serifCfg.bracketRatio * 100)}%
                      </span>
                    </div>
                    <Slider
                      value={[Math.round(serifCfg.bracketRatio * 100)]}
                      min={30}
                      max={200}
                      step={5}
                      onValueChange={([v]) => v !== undefined && updateSerifCfg({ bracketRatio: v / 100 })}
                      aria-label="Bracket curve"
                    />
                  </div>
                )}
              </PopoverContent>
            </Popover>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="Typographic terminal cap">
          {CAP_OPTIONS.map((cap) => (
            <Button
              key={cap.id}
              type="button"
              size="sm"
              variant={displayStyle.cap === cap.id ? "default" : "outline"}
              className="h-8 justify-start gap-1.5 px-2 text-[0.7rem] touch-manipulation"
              onClick={() => penRef.current?.updateStyle({ stroke: true, cap: cap.id })}
              aria-pressed={displayStyle.cap === cap.id}
              aria-label={`${cap.label} Cap`}
              title={cap.title}
            >
              {cap.icon}
              <span>{cap.label}</span>
            </Button>
          ))}
        </div>
      </div>

      {/* Join Segmented Control */}
      <div className="space-y-1">
        <p className="font-mono text-[0.62rem] uppercase tracking-wider text-muted-foreground">Join</p>
        <div className="grid grid-cols-3 gap-1" role="group" aria-label="Stroke join">
          {JOIN_OPTIONS.map((join) => (
            <Button
              key={join.id}
              type="button"
              size="sm"
              variant={displayStyle.strokeJoin === join.id ? "default" : "outline"}
              className="h-8 gap-1 px-1.5 text-[0.7rem] touch-manipulation"
              onClick={() => penRef.current?.updateStyle({ stroke: true, strokeJoin: join.id })}
              aria-pressed={displayStyle.strokeJoin === join.id}
              aria-label={`${join.label} Join`}
              title={`${join.label} Join`}
            >
              {join.icon}
              <span>{join.label}</span>
            </Button>
          ))}
        </div>
      </div>
    </div>
  );

  const pathfinderAndSimplifyControls = (
    <div className="space-y-3">
      <div className="space-y-1.5" role="group" aria-label="Pathfinder boolean operations">
        <p className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Pathfinder</p>
        <div className="grid grid-cols-2 gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 justify-start gap-1.5 px-2 text-xs touch-manipulation"
            disabled={!summary.hasMultipleClosedPaths}
            onClick={() => handlePathfinder("unite")}
            title="Pathfinder: Add / Unite strokes & shapes"
          >
            <Combine className="size-3.5 shrink-0" />
            <span>Add</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 justify-start gap-1.5 px-2 text-xs touch-manipulation"
            disabled={!summary.hasMultipleClosedPaths}
            onClick={() => handlePathfinder("subtract")}
            title="Pathfinder: Subtract / Minus Front top shape from base"
          >
            <Scissors className="size-3.5 shrink-0" />
            <span>Subtract</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 justify-start gap-1.5 px-2 text-xs touch-manipulation"
            disabled={!summary.hasMultipleClosedPaths}
            onClick={() => handlePathfinder("intersect")}
            title="Intersect overlapping closed paths"
          >
            {intersectIcon}
            <span>Intersect</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 justify-start gap-1.5 px-2 text-xs touch-manipulation"
            disabled={!summary.hasMultipleClosedPaths}
            onClick={() => handlePathfinder("exclude")}
            title="Exclude / XOR closed paths"
          >
            <Layers className="size-3.5 shrink-0" />
            <span>Exclude</span>
          </Button>
        </div>
      </div>

      <div className="space-y-1.5 border-t pt-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Simplify</span>
          <span className="font-mono tabular-nums text-muted-foreground">{simplifyTolerance} u</span>
        </div>
        <Slider
          value={[simplifyTolerance]}
          min={1}
          max={20}
          step={1}
          onValueChange={([v]) => v !== undefined && setSimplifyTolerance(v)}
          aria-label="Simplify tolerance"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 w-full justify-center gap-1.5 text-xs touch-manipulation"
          disabled={!summary.hasClosedPaths}
          onClick={handleSimplify}
          title="Simplify nodes while keeping curve extrema (0°, 90°, 180°, 270°) and corners"
        >
          <Minimize2 className="size-3.5 shrink-0" />
          <span>Simplify Nodes</span>
        </Button>
        {simplifyBadge && (
          <div
            className="flex items-center gap-1 rounded-md border border-proof/30 bg-proof/10 px-2 py-1 font-mono text-[0.66rem] text-proof"
            data-testid="pen-simplify-hud"
          >
            <Sparkles className="size-3 shrink-0" />
            <span className="truncate">{simplifyBadge}</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-3rem)] sm:h-[calc(100dvh-3.5rem)] flex-col overflow-hidden">
      {/* Compact Pen Studio Header */}
      <header className="flex h-12 flex-none items-center gap-2 border-b bg-card/85 px-3 backdrop-blur">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className={cn("text-2xl leading-none", tamil ? "font-tamil" : "font-display")}>{charText(slot.cp)}</span>
          <span className="hidden sm:inline font-mono text-xs text-muted-foreground">
            {slot.label} · {formatCodepoint(slot.cp)} · {idx + 1}/{slots.length}
          </span>
        </div>

        {summary.activePathId && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => penRef.current?.finishPath()}
            className="ml-2 h-8 gap-1 px-2.5 text-xs"
            title="Finish Open Path (Esc / Enter)"
          >
            <Check className="size-3.5" />
            <span>Finish Path</span>
          </Button>
        )}

        <div className="ml-auto flex items-center gap-2">
          <label className="hidden md:flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <Hand className="size-3.5" />
            <span>Touch draw</span>
            <Switch checked={touchDrawFallback} onCheckedChange={onTouchDrawFallback} aria-label="Touch draw fallback" />
          </label>
          <label className="hidden sm:flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <Eye className="size-3.5" />
            <span>Guide</span>
            <Switch checked={ghost} onCheckedChange={onGhost} aria-label="Show ghost guide" />
          </label>
          <Button
            type="button"
            size="sm"
            variant={sheetOpen ? "secondary" : "outline"}
            onClick={onToggleSheet}
            className="h-9 gap-1.5 px-2.5 text-xs"
          >
            {sheetOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
            <span className="hidden sm:inline">Sheet</span>
          </Button>
          <Button asChild size="sm" variant="outline" className="h-9 gap-1 px-2.5">
            <Link to="/export">
              <span className="hidden sm:inline">Export</span>
              <ArrowRight className="size-3.5" />
            </Link>
          </Button>
        </div>
      </header>

      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* Left-Side Vertical Tool Dock matching Draw Tab */}
        <nav
          aria-label="Pen tools"
          className="scrollbar-thin flex w-14 sm:w-16 md:w-56 flex-none flex-col justify-between gap-2 overflow-y-auto overscroll-contain border-r bg-card/60 p-1.5 sm:p-2 backdrop-blur"
        >
          <div className="space-y-2.5">
            {/* Primary Vector Tools (Pen, Selection, Direct Selection, Smooth) */}
            <div className="flex flex-col gap-1" role="group" aria-label="Vector tools">
              <Button
                type="button"
                variant={summary.tool === "pen" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => penRef.current?.setTool("pen")}
                aria-pressed={summary.tool === "pen"}
                aria-label="Pen Tool"
                title="Pen Tool (P)"
              >
                <PenTool className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Pen</span>
                <span className="hidden md:inline ml-auto font-mono text-[0.65rem] opacity-70">P</span>
              </Button>
              <Button
                type="button"
                variant={summary.tool === "select" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => penRef.current?.setTool("select")}
                aria-pressed={summary.tool === "select"}
                aria-label="Selection Tool"
                title="Selection Tool (V): Transform whole paths, scale & rotate"
              >
                <MousePointer2 className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Selection</span>
                <span className="hidden md:inline ml-auto font-mono text-[0.65rem] opacity-70">V</span>
              </Button>
              <Button
                type="button"
                variant={summary.tool === "direct-select" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => penRef.current?.setTool("direct-select")}
                aria-pressed={summary.tool === "direct-select"}
                aria-label="Direct Selection Tool"
                title="Direct Selection Tool (A): Edit individual anchor nodes & Bézier handles"
              >
                <Navigation className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Direct Select</span>
                <span className="hidden md:inline ml-auto font-mono text-[0.65rem] opacity-70">A</span>
              </Button>
              <Button
                type="button"
                variant={summary.tool === "smooth" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => penRef.current?.setTool("smooth")}
                aria-pressed={summary.tool === "smooth"}
                aria-label="Smooth Brush"
                title="Smooth Brush (S): Smooth curves while locking baseline & cap extrema"
              >
                <Wand2 className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Smooth</span>
                <span className="hidden md:inline ml-auto font-mono text-[0.65rem] opacity-70">S</span>
              </Button>
            </div>

            {/* Compact Popover + Quick Pathfinder Strip on narrow screens (< md) */}
            <div className="border-t pt-2 md:hidden flex flex-col items-center gap-1">
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant={simplifyBadge ? "secondary" : "outline"}
                    className="size-10 touch-manipulation"
                    aria-label="Pathfinder and Simplify options"
                    title="Pathfinder & Simplify"
                  >
                    <SlidersHorizontal className="size-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent side="right" align="start" className="w-64 space-y-4 p-3">
                  {strokeAndFillControls}
                  <div className="border-t pt-3">{pathfinderAndSimplifyControls}</div>
                </PopoverContent>
              </Popover>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-9 touch-manipulation"
                disabled={!summary.hasMultipleClosedPaths}
                onClick={() => handlePathfinder("unite")}
                aria-label="Add"
                title="Pathfinder: Add / Unite strokes & shapes"
              >
                <Combine className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-9 touch-manipulation"
                disabled={!summary.hasMultipleClosedPaths}
                onClick={() => handlePathfinder("subtract")}
                aria-label="Subtract"
                title="Pathfinder: Subtract / Minus Front top shape from base"
              >
                <Scissors className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-9 touch-manipulation"
                disabled={!summary.hasMultipleClosedPaths}
                onClick={() => handlePathfinder("intersect")}
                aria-label="Intersect"
                title="Pathfinder: Intersect"
              >
                {intersectIcon}
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-9 touch-manipulation"
                disabled={!summary.hasMultipleClosedPaths}
                onClick={() => handlePathfinder("exclude")}
                aria-label="Exclude"
                title="Pathfinder: Exclude"
              >
                <Layers className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-9 touch-manipulation"
                disabled={!summary.hasClosedPaths}
                onClick={handleSimplify}
                aria-label="Simplify Nodes"
                title={`Simplify Nodes (${simplifyTolerance} u)`}
              >
                <Minimize2 className="size-3.5" />
              </Button>
            </div>

            {/* Expanded Fill/Stroke + Pathfinder & Simplify Panels on desktop/tablet (md+) */}
            <div className="hidden md:block border-t pt-2.5">
              {strokeAndFillControls}
            </div>
            <div className="hidden md:block border-t pt-2.5">
              {pathfinderAndSimplifyControls}
            </div>
          </div>

          {/* Bottom Actions: Undo / Redo / Clear matching Draw Tab */}
          <div className="flex flex-col gap-1 border-t pt-2 md:flex-row">
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={!summary.canUndo}
              onClick={() => penRef.current?.undo()}
              className="h-10 w-full md:flex-1 touch-manipulation"
              aria-label="Undo vector edit"
              title="Undo (Cmd/Ctrl+Z · Pencil double-tap · 2-finger tap)"
            >
              <Undo2 className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={!summary.canRedo}
              onClick={() => penRef.current?.redo()}
              className="h-10 w-full md:flex-1 touch-manipulation"
              aria-label="Redo vector edit"
              title="Redo (Cmd/Ctrl+Shift+Z)"
            >
              <Redo2 className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={summary.pathCount === 0}
              onClick={() => penRef.current?.clear()}
              className="h-10 w-full md:flex-1 touch-manipulation"
              aria-label="Clear glyph"
              title="Clear glyph paths"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </nav>

        {/* Main Vector Pen Canvas */}
        <section className="flex flex-1 min-h-0 min-w-0 items-center gap-1.5 bg-sheet/40 p-2 sm:gap-2 sm:p-3">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-9 sm:size-10 flex-none rounded-lg bg-card/90 shadow-sm"
            onClick={() => navigateSafe("prev")}
            aria-label="Previous character"
          >
            <ChevronLeft className="size-5" />
          </Button>

          <div className="h-full min-h-0 flex-1 min-w-0">
            <VectorPenPad
              key={slot.id}
              ref={penRef}
              className="h-full w-full"
              initialVectorPaths={glyph?.vectorPaths ?? null}
              initialContours={initialContours}
              metrics={metrics}
              ghost={ghost ? charText(slot.cp) : null}
              ghostTamil={tamil}
              ghostOpacity={0.2}
              touchDrawFallback={touchDrawFallback}
              onContoursChange={() => {}}
              onVectorPathsChange={(paths, contours) => handleContoursChange(contours, paths)}
              onStateSummary={setSummary}
            />
          </div>

          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-9 sm:size-10 flex-none rounded-lg bg-card/90 shadow-sm"
            onClick={() => navigateSafe("next")}
            aria-label="Next character"
          >
            <ChevronRight className="size-5" />
          </Button>
        </section>

        {/* Right Character Sheet & Instant Font Preview */}
        {sheetOpen && (
          <aside className="flex min-h-0 w-72 shrink-0 flex-col overflow-hidden border-l bg-card sm:w-80 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-xl">
            <div className="scrollbar-thin flex-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain p-3">
              <PenLivePreview tamil={tamil} current={charText(slot.cp)} />
              <div className="rounded-lg border bg-background/60 p-3 space-y-1.5 text-xs text-muted-foreground">
                <div className="font-mono text-[0.65rem] font-semibold uppercase tracking-wider text-foreground">
                  Shortcuts &amp; iPad Ergonomics
                </div>
                <p><strong>Apple Pencil</strong> draws nodes/curves; lift keeps path active.</p>
                <p><strong>Hold 1 Finger</strong> (or <strong>Alt</strong>) breaks handle into sharp ⌥ Cusp.</p>
                <p><strong>Pencil double-tap</strong> / <strong>2-finger tap</strong> / <strong>Cmd+Z</strong> pops last node.</p>
                <p><strong>Shift</strong> snaps 45° · <strong>Cmd</strong> moves nodes · <strong>Space</strong> pans · <strong>Esc/Enter</strong> finishes.</p>
                <p><strong>X</strong> focus Fill/Stroke · <strong>Shift+X</strong> swap · <strong>/</strong> None · <strong>D</strong> default · <strong>[ / ]</strong> weight.</p>
              </div>
              <section className="space-y-2 rounded-lg border bg-background/50 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold">Characters</span>
                  <span className="font-mono text-muted-foreground">{drawnCount}/{slots.length}</span>
                </div>
                <CharacterSheet slots={slots} glyphs={glyphs} metrics={metrics} currentId={slot.id} onSelect={onSelectSlot} />
              </section>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function PenLivePreview({ tamil, current }: { tamil: boolean; current: string }) {
  const { family, ready } = useInstantFont();
  const compiled = useCompiledFont(150);
  const families = [!tamil && ready ? `"${family}"` : null, compiled ? `"${compiled.family}"` : null, "var(--font-sans)"].filter(Boolean).join(", ");
  const fallback = tamil ? "தமிழ் கையெழுத்து" : "Handgloves";
  const [text, setText] = useState(fallback);

  return (
    <section className="space-y-2 rounded-lg border bg-background/60 p-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Live font preview</h2>
        <span className="font-mono text-[0.65rem] text-muted-foreground">
          {compiled ? `${compiled.drawnCount} glyphs` : ready ? "Live" : "Waiting"}
        </span>
      </div>
      <div
        className="min-h-14 break-words rounded border bg-sheet px-3 py-2 text-2xl leading-snug"
        style={{ fontFamily: families }}
      >
        {current} · {text}
      </div>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Preview sample text"
        className="h-8 w-full rounded border bg-background px-2 text-xs"
      />
    </section>
  );
}

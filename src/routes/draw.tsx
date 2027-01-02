import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  Brush,
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Eye,
  Feather,
  Grid3X3,
  Highlighter,
  Lasso,
  ListChecks,
  Maximize2,
  MousePointer2,
  Move,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  PenLine,
  Plus,
  Redo2,
  SkipForward,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CharacterSheet, isDrawn } from "@/components/typecraft/CharacterSheet";
import { CaliperControls, FlatNibAngleSlider, QuickShapeDelaySlider } from "@/components/typecraft/CaliperControls";
import { DrawPad, MAX_DRAW_ZOOM, MIN_DRAW_ZOOM, type DrawTool } from "@/components/typecraft/DrawPad";
import { NodeStylePanel, type NodeInspectorData } from "@/components/typecraft/NodeStylePopup";
import { InstallProfileButton } from "@/components/typecraft/InstallProfileButton";
import { Loading } from "@/components/typecraft/EmptyProject";
import { CHARSETS, formatCodepoint } from "@/lib/typecraft/charsets";
import { bboxOf, type Contour } from "@/lib/typecraft/contours";
import { BRUSH_MAX, BRUSH_MIN, strokesToTile, translateUnifiedGeometry, type Stroke } from "@/lib/typecraft/drawing";
import type { Metrics } from "@/lib/typecraft/font";
import { layoutGlyph } from "@/lib/typecraft/layout";
import { flushProjectWrite, useProject, type GlyphRecord } from "@/lib/typecraft/store";
import { charText, isTamilCp } from "@/lib/typecraft/tamil";
import { buildTemplateLayout, type Slot } from "@/lib/typecraft/template";
import { retraceGlyph } from "@/lib/typecraft/tracer";
import { useCompiledFont } from "@/lib/typecraft/useCompiledFont";
import { useInstantFont } from "@/lib/typecraft/useInstantFont";
import { cn } from "@/lib/utils";

import {
  LASSO_THRESHOLD_MAX,
  LASSO_THRESHOLD_MIN,
  type CloseMode,
} from "@/lib/typecraft/lasso";
import {
  LAZY_RADIUS_MAX,
  LAZY_RADIUS_MIN,
  usePenSettings,
  type CapStyle,
  type CornerStyle,
  type EdgeTemplateId,
  type PenStyle,
  type SerifBracketStyle,
} from "@/lib/typecraft/penSettings";

export const Route = createFileRoute("/draw")({
  validateSearch: (s: Record<string, unknown>): { c?: string } => (typeof s["c"] === "string" ? { c: s["c"] } : {}),
  head: () => ({
    meta: [
      { title: "Draw your font with Apple Pencil — TypeCraft" },
      { name: "description", content: "Draw every Tamil or English character on a measured template with Apple Pencil, preview it as a real font and export TTF or OTF." },
      { property: "og:title", content: "Draw your font with Apple Pencil — TypeCraft" },
      { property: "og:description", content: "A character sheet with ascender, cap height, x-height, baseline and descender guides — draw, preview, export." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: DrawPage,
});

function DrawPage() {
  const hydrated = useProject((s) => s.hydrated);
  const charsetIds = useProject((s) => s.charsetIds);
  const customCharsets = useProject((s) => s.customCharsets);
  const extraChars = useProject((s) => s.extraChars);
  const glyphs = useProject((s) => s.glyphs);
  const metrics = useProject((s) => s.metrics);
  const setCharsets = useProject((s) => s.setCharsets);
  const addCustomCharset = useProject((s) => s.addCustomCharset);
  const updateCustomCharset = useProject((s) => s.updateCustomCharset);
  const deleteCustomCharset = useProject((s) => s.deleteCustomCharset);
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/draw" });
  const layout = useMemo(
    () => buildTemplateLayout(charsetIds, extraChars, "print", customCharsets),
    [charsetIds, extraChars, customCharsets],
  );
  const slots = layout.slots;

  const [selId, setSelId] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [newSetName, setNewSetName] = useState("");
  const [newSetChars, setNewSetChars] = useState("");
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  const [editingSetTitle, setEditingSetTitle] = useState("");

  // Open the right sheet panel automatically on wide desktop screens while leaving iPad canvases maximized.
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth >= 1280) {
      setSheetOpen(true);
    }
  }, []);

  const {
    tool,
    setTool,
    brush,
    setBrush,
    smooth,
    setSmooth,
    stabilization,
    setStabilization,
    penStyle,
    setPenStyle,
    nibAngle,
    setNibAngle,
    lassoCloseMode,
    setLassoCloseMode,
    lassoThreshold,
    setLassoThreshold,
    lassoErase,
    setLassoErase,
    lazyEnabled,
    setLazyEnabled,
    lazyRadius,
    setLazyRadius,
    quickShapeEnabled,
    setQuickShapeEnabled,
    quickShapeHoldMs,
    setQuickShapeHoldMs,
    capStyle,
    setCapStyle,
    cornerStyle,
    setCornerStyle,
    serifBracket,
    applyEdgeTemplate,
  } = usePenSettings();
  const [pencilOnly, setPencilOnly] = useState(false);
  const [ghost, setGhost] = useState(true);
  const [guideOpacity, setGuideOpacity] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("typecraft-guide-opacity");
      if (saved === null) return 0.2;
      const n = Number(saved);
      return Number.isFinite(n) ? Math.max(0, Math.min(0.5, n)) : 0.2;
    } catch {
      return 0.2;
    }
  });
  const [outline, setOutline] = useState(true);
  const [canvasZoom, setCanvasZoom] = useState(MAX_DRAW_ZOOM);
  const [squareGrid, setSquareGrid] = useState(true);

  const updateGuideOpacity = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(0.5, val));
    setGuideOpacity(clamped);
    try {
      localStorage.setItem("typecraft-guide-opacity", String(clamped));
    } catch {
      /* storage unavailable */
    }
  }, []);

  // Pick the starting character once: the one in the link, else the first one not drawn yet.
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

  const sets = useMemo(
    () =>
      CHARSETS.filter((c) => charsetIds.includes(c.id))
        .concat(
          customCharsets
            .filter((c) => charsetIds.includes(c.id))
            .map((c) => ({ id: c.id, title: c.title, script: "Latin" as const, description: "", chars: [] })),
        )
        .concat(
          extraChars.trim() ? [{ id: "custom", title: "Extra", script: "Latin" as const, description: "", chars: [] }] : [],
        ),
    [charsetIds, customCharsets, extraChars],
  );
  const shown = filter === "all" ? slots : slots.filter((s) => s.setId === filter);
  const slot = slots.find((s) => s.id === selId) ?? slots[0] ?? null;
  const idx = slot ? slots.indexOf(slot) : -1;
  const drawnCount = slots.filter((s) => isDrawn(glyphs[s.id])).length;
  const go = (d: number) => {
    const next = slots[(idx + d + slots.length) % slots.length];
    if (next) select(next.id);
  };
  const nextEmpty = () => {
    for (let k = 1; k <= slots.length; k++) {
      const s = slots[(idx + k) % slots.length]!;
      if (!isDrawn(useProject.getState().glyphs[s.id])) return select(s.id);
    }
  };

  const prevSlot = slots.length ? slots[(idx - 1 + slots.length) % slots.length] : undefined;
  const nextSlot = slots.length ? slots[(idx + 1) % slots.length] : undefined;
  const setProgress = useMemo(() => {
    return sets.map((s) => {
      const setSlots = slots.filter((sl) => sl.setId === s.id);
      const done = setSlots.filter((sl) => isDrawn(glyphs[sl.id])).length;
      return { id: s.id, title: s.title, done, total: setSlots.length };
    });
  }, [sets, slots, glyphs]);
  const activeSetProgress = setProgress.find((s) => s.id === (filter !== "all" ? filter : slot?.setId)) ?? {
    id: "all",
    title: "Active set",
    done: drawnCount,
    total: slots.length,
  };
  const activePct = activeSetProgress.total ? Math.round((activeSetProgress.done / activeSetProgress.total) * 100) : 0;

  useEffect(() => {
    if (filter !== "all" && !sets.some((s) => s.id === filter)) setFilter("all");
  }, [sets, filter]);

  if (!hydrated) return <Loading />;

  const toggleSet = (id: string, on: boolean) => setCharsets(on ? [...charsetIds, id] : charsetIds.filter((x) => x !== id));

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
    <CharacterWorkspace
      key={slot.id}
      slot={slot}
      glyph={glyphs[slot.id]}
      metrics={metrics}
      tool={tool}
      setTool={setTool}
      penStyle={penStyle}
      setPenStyle={setPenStyle}
      nibAngle={nibAngle}
      setNibAngle={setNibAngle}
      lassoCloseMode={lassoCloseMode}
      setLassoCloseMode={setLassoCloseMode}
      lassoThreshold={lassoThreshold}
      setLassoThreshold={setLassoThreshold}
      lassoErase={lassoErase}
      setLassoErase={setLassoErase}
      lazyEnabled={lazyEnabled}
      setLazyEnabled={setLazyEnabled}
      lazyRadius={lazyRadius}
      setLazyRadius={setLazyRadius}
      quickShapeEnabled={quickShapeEnabled}
      setQuickShapeEnabled={setQuickShapeEnabled}
      quickShapeHoldMs={quickShapeHoldMs}
      setQuickShapeHoldMs={setQuickShapeHoldMs}
      capStyle={capStyle}
      setCapStyle={setCapStyle}
      cornerStyle={cornerStyle}
      setCornerStyle={setCornerStyle}
      serifBracket={serifBracket}
      applyEdgeTemplate={applyEdgeTemplate}
      brush={brush}
      setBrush={setBrush}
      smooth={smooth}
      setSmooth={setSmooth}
      stabilization={stabilization}
      setStabilization={setStabilization}
      pencilOnly={pencilOnly}
      setPencilOnly={setPencilOnly}
      ghost={ghost}
      setGhost={setGhost}
      guideOpacity={guideOpacity}
      setGuideOpacity={updateGuideOpacity}
      outline={outline}
      setOutline={setOutline}
      canvasZoom={canvasZoom}
      onCanvasZoomChange={setCanvasZoom}
      squareGrid={squareGrid}
      onSquareGridChange={setSquareGrid}
      onPrev={() => go(-1)}
      onNext={() => go(1)}
      onNextEmpty={nextEmpty}
      prevLabel={prevSlot?.label}
      nextLabel={nextSlot?.label}
      position={`${idx + 1}/${slots.length}`}
      drawnCount={drawnCount}
      activeSetProgress={activeSetProgress}
      activePct={activePct}
      sheetOpen={sheetOpen}
      onToggleSheet={() => setSheetOpen((v) => !v)}
      drawer={
        sheetOpen ? (
          <aside
            aria-label="Character sheet and preview"
            className="flex min-h-0 w-72 shrink-0 flex-col overflow-hidden border-l bg-card sm:w-80 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-xl"
          >
            <div className="scrollbar-thin flex-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain p-3">
              <LivePreview tamil={isTamilCp(slot.cp)} current={charText(slot.cp)} />
              <Measurements glyph={glyphs[slot.id]} metrics={metrics} />

              <section className="space-y-3 rounded-lg border bg-background/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Character sheet</h2>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button size="sm" variant="outline"><ListChecks /> Sets</Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="scrollbar-thin max-h-[75dvh] w-80 space-y-3 overflow-y-auto overscroll-contain p-2.5">
                      <div className="space-y-2 border-b pb-2.5">
                        <p className="px-1 font-mono text-[0.68rem] uppercase tracking-widest text-muted-foreground">
                          Custom sets
                        </p>
                        {customCharsets.length > 0 && (
                          <div className="space-y-1">
                            {customCharsets.map((cs) => {
                              const charLen = Array.from(cs.chars).length;
                              return (
                                <div key={cs.id} className="flex items-center gap-1 rounded-md px-1 hover:bg-accent/50">
                                  {editingSetId === cs.id ? (
                                    <form
                                      className="flex flex-1 items-center gap-1 py-1"
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        if (!editingSetTitle.trim()) return;
                                        updateCustomCharset(cs.id, { title: editingSetTitle });
                                        setEditingSetId(null);
                                        toast.success("Custom set renamed");
                                      }}
                                    >
                                      <Input
                                        value={editingSetTitle}
                                        onChange={(e) => setEditingSetTitle(e.target.value)}
                                        maxLength={40}
                                        aria-label={`Rename ${cs.title}`}
                                        className="h-8 flex-1 text-xs"
                                        autoFocus
                                      />
                                      <Button size="icon" type="submit" className="size-8 shrink-0" aria-label="Save set name"><Check className="size-3.5" /></Button>
                                      <Button size="icon" type="button" variant="ghost" className="size-8 shrink-0" onClick={() => setEditingSetId(null)} aria-label="Cancel rename"><X className="size-3.5" /></Button>
                                    </form>
                                  ) : (
                                    <>
                                      <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-1">
                                        <Checkbox
                                          checked={charsetIds.includes(cs.id)}
                                          onCheckedChange={(v) => toggleSet(cs.id, v === true)}
                                        />
                                        <span className="truncate text-sm">{cs.title}</span>
                                        <span className="ml-auto font-mono text-xs text-muted-foreground">{charLen}</span>
                                      </label>
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        className="size-8 shrink-0 text-muted-foreground"
                                        aria-label={`Rename custom set ${cs.title}`}
                                        onClick={() => {
                                          setEditingSetId(cs.id);
                                          setEditingSetTitle(cs.title);
                                        }}
                                      >
                                        <Pencil className="size-3.5" />
                                      </Button>
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                                        aria-label={`Delete custom set ${cs.title}`}
                                        onClick={() => {
                                          deleteCustomCharset(cs.id);
                                          if (filter === cs.id) setFilter("all");
                                          toast.success(`Deleted "${cs.title}"`);
                                        }}
                                      >
                                        <Trash2 className="size-3.5" />
                                      </Button>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <form
                          className="space-y-1.5 rounded-md border bg-muted/30 p-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const cleanName = newSetName.trim();
                            const cleanChars = Array.from(newSetChars).filter((ch) => (ch.codePointAt(0) ?? 0) > 0x20).join("");
                            if (!cleanName) {
                              toast.error("Enter a name for the custom set");
                              return;
                            }
                            if (!cleanChars) {
                              toast.error("Enter at least one character");
                              return;
                            }
                            const created = addCustomCharset(cleanName, cleanChars);
                            setNewSetName("");
                            setNewSetChars("");
                            setFilter(created.id);
                            toast.success(`Added "${created.title}"`);
                          }}
                        >
                          <Input
                            value={newSetName}
                            onChange={(e) => setNewSetName(e.target.value)}
                            maxLength={40}
                            placeholder="Custom set name (e.g. Symbols)"
                            aria-label="Custom set name"
                            className="h-8 text-xs"
                          />
                          <div className="flex gap-1.5">
                            <Input
                              value={newSetChars}
                              onChange={(e) => setNewSetChars(e.target.value)}
                              placeholder="Characters (e.g. €£₹ñ★)"
                              aria-label="Custom set characters"
                              className="h-8 flex-1 text-xs"
                            />
                            <Button type="submit" size="sm" className="h-8 shrink-0 gap-1 px-2.5 text-xs">
                              <Plus className="size-3.5" /> Add
                            </Button>
                          </div>
                        </form>
                      </div>
                      {(["Latin", "Tamil"] as const).map((script) => (
                        <div key={script} className="space-y-1">
                          <p className="px-2 pt-1 font-mono text-[0.68rem] uppercase tracking-widest text-muted-foreground">
                            {script === "Latin" ? "English" : "Tamil"}
                          </p>
                          {CHARSETS.filter((c) => c.script === script).map((c) => (
                            <label key={c.id} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-accent">
                              <Checkbox checked={charsetIds.includes(c.id)} onCheckedChange={(v) => toggleSet(c.id, v === true)} />
                              <span className="flex-1 text-sm">{c.title}</span>
                              <span className="font-mono text-xs text-muted-foreground">{c.chars.length}</span>
                            </label>
                          ))}
                        </div>
                      ))}
                    </PopoverContent>
                  </Popover>
                </div>
                <div className="scrollbar-thin -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
                  <Button size="sm" variant={filter === "all" ? "secondary" : "ghost"} className="shrink-0" onClick={() => setFilter("all")}>All</Button>
                  {sets.map((s) => (
                    <Button key={s.id} size="sm" variant={filter === s.id ? "secondary" : "ghost"} className="shrink-0" onClick={() => setFilter(s.id)}>{s.title}</Button>
                  ))}
                </div>
                <CharacterSheet slots={shown} glyphs={glyphs} metrics={metrics} currentId={slot.id} onSelect={select} />
              </section>
            </div>
          </aside>
        ) : null
      }
    />
  );
}

type WorkspaceProps = {
  slot: Slot;
  glyph: GlyphRecord | undefined;
  metrics: Metrics;
  tool: DrawTool;
  setTool: (t: DrawTool) => void;
  penStyle: PenStyle;
  setPenStyle: (style: PenStyle) => void;
  nibAngle: number;
  setNibAngle: (deg: number) => void;
  lassoCloseMode: CloseMode;
  setLassoCloseMode: (m: CloseMode) => void;
  lassoThreshold: number;
  setLassoThreshold: (n: number) => void;
  lassoErase: boolean;
  setLassoErase: (b: boolean) => void;
  lazyEnabled: boolean;
  setLazyEnabled: (b: boolean) => void;
  lazyRadius: number;
  setLazyRadius: (n: number) => void;
  quickShapeEnabled: boolean;
  setQuickShapeEnabled: (b: boolean) => void;
  quickShapeHoldMs: number;
  setQuickShapeHoldMs: (ms: number) => void;
  capStyle: CapStyle;
  setCapStyle: (c: CapStyle) => void;
  cornerStyle: CornerStyle;
  setCornerStyle: (c: CornerStyle) => void;
  serifBracket: SerifBracketStyle;
  applyEdgeTemplate: (id: EdgeTemplateId) => void;
  brush: number;
  setBrush: (n: number) => void;
  smooth: number;
  setSmooth: (n: number) => void;
  stabilization: number;
  setStabilization: (n: number) => void;
  pencilOnly: boolean;
  setPencilOnly: (b: boolean) => void;
  ghost: boolean;
  setGhost: (b: boolean) => void;
  guideOpacity: number;
  setGuideOpacity: (n: number) => void;
  outline: boolean;
  setOutline: (b: boolean) => void;
  canvasZoom: number;
  onCanvasZoomChange: (zoom: number) => void;
  squareGrid: boolean;
  onSquareGridChange: (on: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  onNextEmpty: () => void;
  prevLabel?: string | undefined;
  nextLabel?: string | undefined;
  position: string;
  drawnCount: number;
  activeSetProgress: { title: string; done: number; total: number };
  activePct: number;
  sheetOpen: boolean;
  onToggleSheet: () => void;
  drawer: ReactNode;
};

function CharacterWorkspace({
  slot,
  glyph,
  metrics,
  tool,
  setTool,
  penStyle,
  setPenStyle,
  nibAngle,
  setNibAngle,
  lassoCloseMode,
  setLassoCloseMode,
  lassoThreshold,
  setLassoThreshold,
  lassoErase,
  setLassoErase,
  lazyEnabled,
  setLazyEnabled,
  lazyRadius,
  setLazyRadius,
  quickShapeEnabled,
  setQuickShapeEnabled,
  quickShapeHoldMs,
  setQuickShapeHoldMs,
  capStyle,
  setCapStyle,
  cornerStyle,
  setCornerStyle,
  serifBracket,
  applyEdgeTemplate,
  brush,
  setBrush,
  smooth,
  setSmooth,
  stabilization,
  setStabilization,
  pencilOnly,
  setPencilOnly,
  ghost,
  setGhost,
  guideOpacity,
  setGuideOpacity,
  outline,
  setOutline,
  canvasZoom,
  onCanvasZoomChange,
  squareGrid,
  onSquareGridChange,
  onPrev,
  onNext,
  onNextEmpty,
  prevLabel,
  nextLabel,
  position,
  drawnCount,
  activeSetProgress,
  activePct,
  sheetOpen,
  onToggleSheet,
  drawer,
}: WorkspaceProps) {
  const [strokes, setStrokes] = useState<Stroke[]>(() => glyph?.strokes ?? []);
  type HistorySnapshot = { strokes: Stroke[]; scanOutline?: Contour[] | null };
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const undoStackRef = useRef(undoStack);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef(redoStack);
  redoStackRef.current = redoStack;
  const [nodeInspector, setNodeInspector] = useState<NodeInspectorData | null>(null);
  const pending = useRef<{ t: ReturnType<typeof setTimeout>; list: Stroke[] } | null>(null);
  const scanned = !!glyph?.source && !glyph.strokes;
  const replaceGlyphGeometry = useProject((s) => s.replaceGlyphGeometry);
  const laid = glyph?.traced?.length && !glyph.empty ? glyph.traced : null;
  const activeScanOutline = glyph?.scanOutline ?? (!glyph?.strokes ? laid : null);
  const activeScanOutlineRef = useRef<Contour[] | null>(activeScanOutline);
  activeScanOutlineRef.current = activeScanOutline;

  useEffect(() => {
    setNodeInspector(null);
  }, [slot.id]);

  const commitNow = useCallback(
    (list: Stroke[]) => {
      const st = useProject.getState();
      if (!list.length && !st.glyphs[slot.id]) return;
      st.drawGlyph(slot, strokesToTile(list), list);
      void retraceGlyph(slot.id);
    },
    [slot],
  );

  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.t);
    pending.current = null;
    commitNow(p.list);
  }, [commitNow]);

  useEffect(() => flush, [flush]);

  const update = useCallback(
    (list: Stroke[], pushStage = false) => {
      if (pushStage) {
        const nextUndo = [
          ...undoStackRef.current.slice(-59),
          { strokes: strokesRef.current, scanOutline: activeScanOutlineRef.current },
        ];
        undoStackRef.current = nextUndo;
        redoStackRef.current = [];
        setUndoStack(nextUndo);
        setRedoStack([]);
      }
      strokesRef.current = list;
      setStrokes(list);
      if (pending.current) clearTimeout(pending.current.t);
      pending.current = { list, t: setTimeout(flush, 350) };
    },
    [flush],
  );

  const updateGeometry = useCallback(
    (nextStrokes: Stroke[], nextScanOutline?: Contour[] | null, pushStage = true) => {
      if (pending.current) {
        clearTimeout(pending.current.t);
        pending.current = null;
      }
      if (pushStage) {
        const nextUndo = [
          ...undoStackRef.current.slice(-59),
          { strokes: strokesRef.current, scanOutline: activeScanOutlineRef.current },
        ];
        undoStackRef.current = nextUndo;
        redoStackRef.current = [];
        setUndoStack(nextUndo);
        setRedoStack([]);
      }
      strokesRef.current = nextStrokes;
      setStrokes(nextStrokes);
      replaceGlyphGeometry(slot.id, nextStrokes, nextScanOutline, slot);
    },
    [replaceGlyphGeometry, slot],
  );

  const undo = useCallback(() => {
    const stack = undoStackRef.current;
    const cur: HistorySnapshot = { strokes: strokesRef.current, scanOutline: activeScanOutlineRef.current };
    if (stack.length > 0) {
      const prev = stack[stack.length - 1]!;
      const nextUndo = stack.slice(0, -1);
      const nextRedo = [...redoStackRef.current, cur];
      undoStackRef.current = nextUndo;
      redoStackRef.current = nextRedo;
      setUndoStack(nextUndo);
      setRedoStack(nextRedo);
      if (prev.scanOutline !== undefined || cur.scanOutline !== null) {
        updateGeometry(prev.strokes, prev.scanOutline, false);
      } else {
        update(prev.strokes, false);
      }
      return;
    }
    if (!cur.strokes.length) return;
    const nextRedo = [...redoStackRef.current, cur];
    redoStackRef.current = nextRedo;
    setRedoStack(nextRedo);
    update(cur.strokes.slice(0, -1), false);
  }, [update, updateGeometry]);

  const redoOne = useCallback(() => {
    const r = redoStackRef.current;
    if (!r.length) return;
    const next = r[r.length - 1]!;
    const nextRedo = r.slice(0, -1);
    const cur: HistorySnapshot = { strokes: strokesRef.current, scanOutline: activeScanOutlineRef.current };
    const nextUndo = [...undoStackRef.current.slice(-59), cur];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    if (next.scanOutline !== undefined || cur.scanOutline !== null) {
      updateGeometry(next.strokes, next.scanOutline, false);
    } else {
      update(next.strokes, false);
    }
  }, [update, updateGeometry]);

  const saveAndNavigate = useCallback(
    (direction: "prev" | "next" | "nextEmpty") => {
      if (pending.current) {
        clearTimeout(pending.current.t);
        const list = pending.current.list;
        pending.current = null;
        commitNow(list);
      } else if (strokes.length > 0 || !glyph?.scanOutline) {
        commitNow(strokes);
      }
      void flushProjectWrite();
      if (direction === "prev") onPrev();
      else if (direction === "next") onNext();
      else onNextEmpty();
    },
    [commitNow, glyph?.scanOutline, strokes, onPrev, onNext, onNextEmpty],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as Partial<HTMLElement> | null;
      if (e.defaultPrevented || (typeof target?.closest === "function" && target.closest("input, textarea, select, button, [role=slider], [contenteditable]"))) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoOne();
        else undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redoOne();
      } else if (
        tool === "move" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 0.02 : 0.005;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        if (strokesRef.current.length > 0 || (activeScanOutlineRef.current?.length ?? 0) > 0) {
          const { strokes: nextStrokes, scanOutline: nextScanOutline } = translateUnifiedGeometry(
            strokesRef.current,
            activeScanOutlineRef.current,
            dx,
            dy,
          );
          updateGeometry(nextStrokes, nextScanOutline, true);
        }
      } else if ((e.key === "[" || e.key === "ArrowLeft") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        saveAndNavigate("prev");
      } else if ((e.key === "]" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        saveAndNavigate("next");
      } else if (e.key === "e" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setTool("eraser");
      } else if (e.key === "p" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setTool("pen");
      } else if (e.key === "a" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setTool("select");
      } else if ((e.key.toLowerCase() === "v" || e.key.toLowerCase() === "m") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setTool("move");
      } else if (e.key === "l" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setTool("lasso");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tool, undo, redoOne, saveAndNavigate, setTool, updateGeometry]);

  const bb = laid ? bboxOf(laid) : null;
  const tamil = isTamilCp(slot.cp);

  const penTuningControls = (
    <div className="space-y-2.5">
      <div className="space-y-1">
        <div className="flex justify-between text-xs"><span className="font-medium">Nib</span><span className="font-mono tabular-nums text-muted-foreground">{brush} u</span></div>
        <Slider value={[brush]} min={BRUSH_MIN} max={BRUSH_MAX} step={1} onValueChange={([v]) => v !== undefined && setBrush(v)} aria-label="Nib size" />
      </div>
      {tool === "pen" && penStyle === "flat" && (
        <FlatNibAngleSlider angle={nibAngle} onAngleChange={setNibAngle} />
      )}
      <div className="space-y-1">
        <div className="flex justify-between text-xs"><span className="font-medium">Smoothing</span><span className="font-mono tabular-nums text-muted-foreground">{Math.round(smooth * 100)}%</span></div>
        <Slider value={[smooth]} min={0} max={1} step={0.05} onValueChange={([v]) => v !== undefined && setSmooth(v)} aria-label="Smoothing" />
      </div>
      <div className="space-y-1">
        <div className="flex justify-between text-xs"><span className="font-medium">Stabilization</span><span className="font-mono tabular-nums text-muted-foreground">{Math.round(stabilization * 100)}%</span></div>
        <Slider value={[stabilization]} min={0} max={1} step={0.05} onValueChange={([v]) => v !== undefined && setStabilization(v)} aria-label="Pencil stabilization" />
      </div>
      <label className="flex min-h-9 cursor-pointer items-center justify-between gap-2 text-xs font-medium">
        <span>Rubber band</span>
        <Switch checked={lazyEnabled} onCheckedChange={setLazyEnabled} aria-label="Lazy rubber band stabilizer" />
      </label>
      {lazyEnabled && (
        <div className="space-y-1">
          <div className="flex justify-between text-[0.7rem]"><span className="font-medium text-muted-foreground">Tether radius</span><span className="font-mono tabular-nums text-muted-foreground">{lazyRadius} u</span></div>
          <Slider value={[lazyRadius]} min={LAZY_RADIUS_MIN} max={LAZY_RADIUS_MAX} step={5} onValueChange={([v]) => v !== undefined && setLazyRadius(v)} aria-label="Rubber band tether radius" />
        </div>
      )}
      {quickShapeEnabled && (
        <QuickShapeDelaySlider holdMs={quickShapeHoldMs} onHoldMsChange={setQuickShapeHoldMs} />
      )}
      {tool === "lasso" && (
        <div className="space-y-2 rounded-md border bg-muted/30 p-2">
          <p className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Lasso close</p>
          <ToggleGroup
            type="single"
            value={lassoCloseMode}
            onValueChange={(v) => v && setLassoCloseMode(v as CloseMode)}
            variant="outline"
            aria-label="Lasso close mode"
            className="grid w-full grid-cols-3"
          >
            <ToggleGroupItem value="far" className="h-8 px-1 text-[0.68rem]">Far</ToggleGroupItem>
            <ToggleGroupItem value="off" className="h-8 px-1 text-[0.68rem]">Off</ToggleGroupItem>
            <ToggleGroupItem value="always" className="h-8 px-1 text-[0.68rem]">Always</ToggleGroupItem>
          </ToggleGroup>
          {lassoCloseMode === "far" && (
            <div className="space-y-1 pt-0.5">
              <div className="flex justify-between text-[0.7rem]"><span className="font-medium">Snap</span><span className="font-mono tabular-nums text-muted-foreground">{lassoThreshold} u</span></div>
              <Slider value={[lassoThreshold]} min={LASSO_THRESHOLD_MIN} max={LASSO_THRESHOLD_MAX} step={5} onValueChange={([v]) => v !== undefined && setLassoThreshold(v)} aria-label="Lasso snap distance" />
            </div>
          )}
          <Button
            type="button"
            variant={lassoErase ? "destructive" : "outline"}
            size="sm"
            className="h-8 w-full gap-1.5 text-xs touch-manipulation"
            onClick={() => setLassoErase(!lassoErase)}
            aria-pressed={lassoErase}
          >
            <Eraser className="size-3.5" />
            <span>{lassoErase ? "Subtracting" : "Subtract (Erase)"}</span>
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Compact Workspace Top Bar */}
      <header
        className="scrollbar-thin flex h-12 sm:h-14 flex-none items-center justify-between gap-2 overflow-x-auto border-b bg-card px-2 sm:px-3"
        aria-label={`Drawing ${slot.label}`}
      >
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <div className="flex items-baseline gap-2 rounded-md border bg-background/60 px-2.5 py-1">
            <span className="font-display text-2xl sm:text-3xl leading-none">{slot.label}</span>
            <span className="font-mono text-[0.68rem] text-muted-foreground whitespace-nowrap">
              {formatCodepoint(slot.cp)} · {position}
            </span>
          </div>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-9 gap-1 px-2 touch-manipulation"
            onClick={() => saveAndNavigate("nextEmpty")}
            aria-label="Next empty character"
            title="Jump to next empty character"
          >
            <SkipForward className="size-4" />
            <span className="hidden xl:inline text-xs">Next empty</span>
          </Button>

          {scanned && <Badge variant="secondary" className="hidden xl:inline-flex shrink-0">From scan</Badge>}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <div
            className="hidden sm:flex items-center gap-2 rounded-md border bg-background/60 px-2.5 py-1 text-xs"
            title={`${activeSetProgress.title}: ${activeSetProgress.done}/${activeSetProgress.total} completed`}
          >
            <span className="font-mono tabular-nums text-muted-foreground">
              {activeSetProgress.done}/{activeSetProgress.total} drawn · {activePct}%
            </span>
            <div className="hidden md:block h-1.5 w-14 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={activePct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-proof transition-all duration-200" style={{ width: `${activePct}%` }} />
            </div>
          </div>

          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant={ghost ? "secondary" : "outline"} className="h-9 gap-1.5 px-2.5 touch-manipulation" aria-label="Guide and canvas options">
                <Eye className="size-4" />
                <span className="hidden sm:inline text-xs">Guide {ghost ? `${Math.round(guideOpacity * 100)}%` : "Off"}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 space-y-3 p-3">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium">
                <span>Ghost reference letter</span>
                <Switch checked={ghost} onCheckedChange={setGhost} aria-label="Guide" />
              </label>
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-muted-foreground">Guide opacity</span>
                  <span className="font-mono tabular-nums text-muted-foreground">{Math.round(guideOpacity * 100)}%</span>
                </div>
                <Slider
                  value={[guideOpacity]}
                  min={0}
                  max={0.5}
                  step={0.02}
                  onValueChange={([v]) => v !== undefined && setGuideOpacity(v)}
                  aria-label="Guide opacity"
                  disabled={!ghost}
                />
              </div>
              <div className="space-y-2 border-t pt-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium">
                  <span>Font outline &amp; spacing</span>
                  <Switch checked={outline} onCheckedChange={setOutline} />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium">
                  <span>Apple Pencil only</span>
                  <Switch checked={pencilOnly} onCheckedChange={setPencilOnly} />
                </label>
                <p className="text-[0.68rem] text-muted-foreground">2-finger tap: undo · 2-finger swipe: prev / next · Double-tap Pencil: Pen / Eraser</p>
              </div>
            </PopoverContent>
          </Popover>

          <Button
            type="button"
            size="sm"
            variant={sheetOpen ? "secondary" : "outline"}
            className="h-9 gap-1.5 px-2.5 touch-manipulation"
            onClick={onToggleSheet}
            aria-expanded={sheetOpen}
            aria-label={sheetOpen ? "Hide character sheet and preview" : "Show character sheet and preview"}
          >
            {sheetOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
            <span className="hidden sm:inline text-xs">Sheet</span>
          </Button>

          <InstallProfileButton label="Install on iPad" className="h-9 px-2.5 text-xs hidden md:inline-flex" variant={drawnCount ? "default" : "outline"} />
          <Button asChild size="sm" variant="outline" className="h-9 gap-1 px-2.5">
            <Link to="/export">
              <span className="hidden sm:inline">Export</span>
              <ArrowRight className="size-4" />
            </Link>
          </Button>
        </div>
      </header>

      {/* Main Studio Workspace: Left Dock + Maximized Canvas + Collapsible Right Drawer */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* One-Sided Vertical Tool Dock */}
        <nav
          aria-label="Drawing tools"
          className="scrollbar-thin flex w-14 sm:w-16 md:w-56 flex-none flex-col justify-between gap-2 overflow-y-auto overscroll-contain border-r bg-card/60 p-1.5 sm:p-2 backdrop-blur"
        >
          <div className="space-y-2.5">
            {/* Primary Tool Selectors (Pen, Move, Select, Eraser, Lasso Fill) */}
            <div className="flex flex-col gap-1" role="group" aria-label="Tool">
              <Button
                type="button"
                variant={tool === "pen" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => setTool("pen")}
                aria-pressed={tool === "pen"}
                aria-label="Pen"
                title="Pen (P)"
              >
                <PenLine className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Pen</span>
              </Button>
              <Button
                type="button"
                variant={tool === "move" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => setTool("move")}
                aria-pressed={tool === "move"}
                aria-label="Move Letter"
                title="Move Tool (V / M): Select and drag to reposition entire letter"
              >
                <Move className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Move</span>
              </Button>
              <Button
                type="button"
                variant={tool === "select" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => setTool("select")}
                aria-pressed={tool === "select"}
                aria-label="Select & Edit Nodes"
                title="Select Tool (A): Tap stroke corners or endpoints to edit Sans / Serif / Slab & thickness"
              >
                <MousePointer2 className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Select</span>
              </Button>
              <Button
                type="button"
                variant={tool === "eraser" ? "destructive" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => setTool("eraser")}
                aria-pressed={tool === "eraser"}
                aria-label="Eraser (Double-Tap)"
                title="Eraser (E · Apple Pencil Double-Tap)"
              >
                <Eraser className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Eraser</span>
                <span className="hidden md:inline ml-auto font-mono text-[0.62rem] opacity-75">(Double-Tap)</span>
              </Button>
              <Button
                type="button"
                variant={tool === "lasso" ? "default" : "outline"}
                className="h-10 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
                onClick={() => setTool("lasso")}
                aria-pressed={tool === "lasso"}
                aria-label="Lasso Fill"
                title="Lasso Fill (L)"
              >
                <Lasso className="size-4 shrink-0" />
                <span className="hidden md:inline text-sm">Lasso Fill</span>
              </Button>
            </div>

            {/* Pen Styles */}
            {tool === "select" && (
              <div className="hidden md:block">
                {nodeInspector ? (
                  <NodeStylePanel {...nodeInspector} />
                ) : (
                  <p className="rounded-md border border-dashed px-2.5 py-2 text-[0.7rem] text-muted-foreground">
                    Tap any corner or endpoint pin on the grid to edit it here.
                  </p>
                )}
              </div>
            )}

            <ToggleGroup
              type="single"
              value={tool === "pen" ? penStyle : ""}
              onValueChange={(v) => {
                if (v === "pen" || v === "brush" || v === "calligraphy" || v === "flat") {
                  setPenStyle(v);
                  setTool("pen");
                }
              }}
              variant="outline"
              aria-label="Pen style"
              className="grid w-full grid-cols-1 gap-1 md:grid-cols-4"
            >
              <ToggleGroupItem value="pen" className="h-9 px-1" aria-label="Round pen" title="Round pen"><PenLine className="size-4" /></ToggleGroupItem>
              <ToggleGroupItem value="brush" className="h-9 px-1" aria-label="Brush pen" title="Brush pen"><Brush className="size-4" /></ToggleGroupItem>
              <ToggleGroupItem value="calligraphy" className="h-9 px-1" aria-label="Calligraphy pen" title="Calligraphy pen"><Feather className="size-4" /></ToggleGroupItem>
              <ToggleGroupItem value="flat" className="h-9 px-1" aria-label="Flat tip pen" title="Flat tip pen (adjustable angle)"><Highlighter className="size-4" /></ToggleGroupItem>
            </ToggleGroup>

            {/* QuickShape & Pre-Template Font Edges */}
            <CaliperControls
              quickShapeEnabled={quickShapeEnabled}
              quickShapeHoldMs={quickShapeHoldMs}
              onQuickShapeChange={setQuickShapeEnabled}
              capStyle={capStyle}
              onCapStyleChange={setCapStyle}
              cornerStyle={cornerStyle}
              onCornerStyleChange={setCornerStyle}
              serifBracket={serifBracket}
              onApplyEdgeTemplate={applyEdgeTemplate}
            />

            {/* Narrow Viewport Compact Settings Popover (< md) */}
            <div className="border-t pt-2 md:hidden flex flex-col items-center gap-1">
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant={tool === "select" && nodeInspector ? "secondary" : "outline"}
                    className={cn("size-10 touch-manipulation", tool === "select" && nodeInspector && "ring-2 ring-primary/40")}
                    aria-label="Stroke and stabilizer settings"
                    title={tool === "select" && nodeInspector ? nodeInspector.title : "Nib, smoothing & stabilizer settings"}
                  >
                    <SlidersHorizontal className="size-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent side="right" align="start" className="w-64 p-3 space-y-2.5">
                  {tool === "select" && nodeInspector && <NodeStylePanel {...nodeInspector} />}
                  {penTuningControls}
                </PopoverContent>
              </Popover>
            </div>

            {/* Expanded Sliders & Stabilizer Options (md+) */}
            <div className="hidden md:block border-t pt-2.5">
              {penTuningControls}
            </div>
          </div>

          {(glyph?.scanOutline || (!glyph?.strokes && laid)) && (
            <p className="hidden md:block text-xs text-muted-foreground">Original scan protected. Undo, eraser and Clear affect only touch-ups.</p>
          )}
          {/* Bottom Actions: Undo / Redo / Clear */}
          <div className="flex flex-col gap-1 border-t pt-2 md:flex-row">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-10 w-full md:flex-1 touch-manipulation"
              onClick={undo}
              disabled={!strokes.length && !undoStack.length}
              aria-label="Undo"
              title="Undo (Ctrl/Cmd+Z · Finger double-tap)"
            >
              <Undo2 className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-10 w-full md:flex-1 touch-manipulation"
              onClick={redoOne}
              disabled={!redoStack.length}
              aria-label="Redo"
              title="Redo (Ctrl/Cmd+Shift+Z)"
            >
              <Redo2 className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-10 w-full md:flex-1 touch-manipulation"
              onClick={() => update([], true)}
              disabled={!strokes.length && !glyph?.source}
              aria-label="Clear character"
              title="Clear character"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </nav>

        {/* Drawing-area controls stay outside the canvas; zoom scales the whole drawing surface. */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-sheet/40">
          <div role="group" aria-label="Drawing area controls" className={cn("flex shrink-0 flex-wrap items-center justify-center gap-1.5 border-b bg-card/70 p-2", sheetOpen && "max-lg:pr-80")}>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-11 touch-manipulation"
              onClick={() => onCanvasZoomChange(Math.max(MIN_DRAW_ZOOM, canvasZoom / 1.25))}
              disabled={canvasZoom <= MIN_DRAW_ZOOM}
              aria-label="Zoom out"
              title="Zoom out the whole drawing area"
            >
              <ZoomOut />
            </Button>
            <span data-testid="draw-zoom-level" className="w-12 text-center font-mono text-xs tabular-nums text-muted-foreground">{Math.round(canvasZoom * 100)}%</span>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-11 touch-manipulation"
              onClick={() => onCanvasZoomChange(Math.min(MAX_DRAW_ZOOM, canvasZoom * 1.25))}
              disabled={canvasZoom >= MAX_DRAW_ZOOM}
              aria-label="Zoom in"
              title="Zoom in the whole drawing area"
            >
              <ZoomIn />
            </Button>
            <Button
              type="button"
              variant={squareGrid ? "secondary" : "outline"}
              className="h-11 gap-2 px-3 touch-manipulation"
              onClick={() => onSquareGridChange(!squareGrid)}
              aria-label="Square grid"
              aria-pressed={squareGrid}
              title={squareGrid ? "Square grid on — tap to hide" : "Square grid off — tap to show"}
            >
              <Grid3X3 />
              <span className="hidden text-xs lg:inline">Square grid</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 gap-2 px-3 touch-manipulation"
              onClick={() => onCanvasZoomChange(MAX_DRAW_ZOOM)}
              disabled={canvasZoom === MAX_DRAW_ZOOM}
              aria-label="Reset drawing area zoom"
              title="Fit the whole drawing area"
            >
              <Maximize2 />
              <span className="hidden text-xs sm:inline">Fit</span>
            </Button>
          </div>

          <div className="scrollbar-thin flex min-h-0 flex-1 items-center justify-center overflow-auto overscroll-contain p-2 [container-type:size] sm:p-4">
            <div className="inline-flex items-center gap-1.5 sm:gap-2">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="relative z-20 size-9 flex-none rounded-lg bg-card/90 shadow-sm hover:bg-accent active:scale-95 touch-manipulation sm:size-10"
                onClick={() => saveAndNavigate("prev")}
                aria-label={`Previous character (${prevLabel ?? "previous"})`}
                title={`Previous character (${prevLabel ?? ""}) [Shortcut: []`}
              >
                <ChevronLeft className="size-5" />
              </Button>
              <div className="aspect-square shrink-0" style={{ width: `min(calc((100cqw - 6.25rem) * ${canvasZoom}), calc(100cqh * ${canvasZoom}))` }}>
                <div className="size-full">
                  <DrawPad
                    className="h-full w-full"
                    strokes={strokes}
                    onStroke={(s) => update([...strokesRef.current, s], true)}
                    onReplaceStrokes={(next) => update(next, true)}
                    onReplaceGeometry={(nextStrokes, nextScanOutline) => updateGeometry(nextStrokes, nextScanOutline, true)}
                    tool={tool}
                    brush={brush}
                    smooth={smooth}
                    stabilization={stabilization}
                    penStyle={penStyle}
                    nibAngle={nibAngle}
                    lassoCloseMode={lassoCloseMode}
                    lassoThreshold={lassoThreshold}
                    lassoErase={lassoErase}
                    lazyEnabled={lazyEnabled}
                    lazyRadius={lazyRadius}
                    quickShapeEnabled={quickShapeEnabled}
                    quickShapeHoldMs={quickShapeHoldMs}
                    caliperMode="off"
                    capStyle={capStyle}
                    cornerStyle={cornerStyle}
                    onCornerStyleChange={setCornerStyle}
                    serifBracket={serifBracket}
                    pencilOnly={pencilOnly}
                    onPencil={() => !pencilOnly && setPencilOnly(true)}
                    metrics={metrics}
                    ghost={ghost ? charText(slot.cp) : null}
                    ghostTamil={tamil}
                    ghostOpacity={guideOpacity}
                    scanOutline={activeScanOutline}
                    outline={outline ? laid : null}
                    bearings={outline && bb && !slot.isMark && glyph ? { left: bb.xMin - glyph.params.lsb, right: bb.xMax + glyph.params.rsb } : null}
                    onUndo={undo}
                    onRedo={redoOne}
                    onToggleTool={() => setTool(tool === "pen" ? "eraser" : "pen")}
                    onSwipePrev={() => saveAndNavigate("prev")}
                    onSwipeNext={() => saveAndNavigate("next")}
                    onNodeInspectorChange={setNodeInspector}
                    squareGrid={squareGrid}
                    zoom={canvasZoom}
                    onZoomChange={onCanvasZoomChange}
                  />
                </div>
              </div>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="relative z-20 size-9 flex-none rounded-lg bg-card/90 shadow-sm hover:bg-accent active:scale-95 touch-manipulation sm:size-10"
                onClick={() => saveAndNavigate("next")}
                aria-label={`Next character (${nextLabel ?? "next"})`}
                title={`Next character (${nextLabel ?? ""}) [Shortcut: ]]`}
              >
                <ChevronRight className="size-5" />
              </Button>
            </div>
          </div>
        </section>

        {/* Right-Side Collapsible Character Sheet & Preview Drawer */}
        {drawer}
      </div>
    </div>
  );
}

function Measurements({ glyph, metrics }: { glyph: GlyphRecord | undefined; metrics: Metrics }) {
  const laid = useMemo(() => (glyph?.traced?.length && !glyph.empty ? layoutGlyph(glyph.traced, glyph.params, glyph.isMark) : null), [glyph]);
  const near = (v: number) => {
    const named: [string, number][] = [
      ["ascender", metrics.ascender],
      ["cap height", metrics.capHeight],
      ["x-height", metrics.xHeight],
      ["baseline", 0],
      ["descender", metrics.descender],
    ];
    const [name, at] = named.reduce((a, b) => (Math.abs(b[1] - v) < Math.abs(a[1] - v) ? b : a));
    const d = Math.round(v - at);
    return d === 0 ? `on ${name}` : `${Math.abs(d)} ${d > 0 ? "above" : "below"} ${name}`;
  };
  const rows: [string, string, string?][] = laid?.bbox
    ? [
        ["Width", `${laid.advance}`, "advance"],
        ["Left space", `${Math.round(glyph!.params.lsb)}`],
        ["Right space", `${Math.round(glyph!.params.rsb)}`],
        ["Top", `${Math.round(laid.bbox.yMax)}`, near(laid.bbox.yMax)],
        ["Bottom", `${Math.round(laid.bbox.yMin)}`, near(laid.bbox.yMin)],
      ]
    : [];
  return (
    <section className="space-y-2 rounded-lg border bg-background/50 p-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Measurements</h2>
        {glyph && <Link to="/studio" className="text-xs text-muted-foreground underline-offset-2 hover:underline">Fine-tune in Studio</Link>}
      </div>
      {!glyph ? (
        <p className="text-xs text-muted-foreground">Draw the character — its size and spacing in font units appear here.</p>
      ) : !laid ? (
        <p className="font-mono text-xs text-muted-foreground">{glyph.traced === null ? "Tracing…" : "Nothing drawn yet"}</p>
      ) : (
        <dl className="grid grid-cols-[auto_auto_1fr] gap-x-3 gap-y-1 text-sm">
          {rows.map(([k, v, note]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="text-right font-mono tabular-nums">{v}</dd>
              <dd className="truncate text-xs text-muted-foreground">{note}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="border-t pt-2 font-mono text-[0.68rem] text-muted-foreground">
        Em 1000 · ascender {metrics.ascender} · cap {metrics.capHeight} · x {metrics.xHeight} · descender {metrics.descender}
      </p>
    </section>
  );
}

function LivePreview({ tamil, current }: { tamil: boolean; current: string }) {
  const font = useCompiledFont(150);
  // English letters show instantly from the pen strokes; Tamil needs the full font for its joined syllables.
  const instant = useInstantFont();
  const families = [!tamil && instant.ready ? `"${instant.family}"` : null, font ? `"${font.family}"` : null, "var(--font-sans)"].filter(Boolean).join(", ");
  const [text, setText] = useState<string | null>(null);
  const [caltEnabled, setCaltEnabled] = useState(true);
  const value = text ?? (tamil ? "தமிழ் கையெழுத்து" : "Handwriting 2026");
  return (
    <section className="space-y-2 rounded-lg border bg-background/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Your font</h2>
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-[0.7rem] text-muted-foreground" title="Human Handwriting Randomizer (calt)">
            <span>calt</span>
            <Switch checked={caltEnabled} onCheckedChange={setCaltEnabled} aria-label="Human Handwriting Randomizer (calt)" />
          </label>
          <span className="font-mono text-[0.68rem] text-muted-foreground">{font ? `${font.drawnCount} glyphs` : "building…"}</span>
        </div>
      </div>
      <div
        className={cn("flex min-h-24 items-center gap-4 overflow-hidden rounded-md bg-sheet px-3 py-2 text-ink")}
        style={{ fontFamily: families, fontFeatureSettings: caltEnabled ? '"liga" 1, "calt" 1' : '"liga" 1, "calt" 0' }}
      >
        <span className="text-5xl leading-none">{current}</span>
        <span className="min-w-0 break-words text-2xl leading-tight">{value || " "}</span>
      </div>
      <div className="flex gap-1.5">
        <Input value={value} onChange={(e) => setText(e.target.value)} aria-label="Preview text" className="h-10 flex-1" />
        {!tamil && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-10 shrink-0 px-2.5 text-xs"
            onClick={() => setText("little yellow coffee balloon on the street")}
            title="Test tt, ll, ee, oo & st ligatures"
          >
            Test liga
          </Button>
        )}
      </div>
    </section>
  );
}

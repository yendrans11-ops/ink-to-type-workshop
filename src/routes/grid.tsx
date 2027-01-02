import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { FolderOpen, Loader2, Move, PenLine, Plus, Save } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CloudBar, useCloudSave } from "@/components/typecraft/CloudFonts";
import { DownloadOtfButton } from "@/components/typecraft/DownloadOtfButton";
import { GlyphDrawingCanvas } from "@/components/typecraft/GlyphDrawingCanvas";
import { GridGlyphTransform } from "@/components/typecraft/GridGlyphTransform";
import { GlyphTile, glyphThumbPath } from "@/components/typecraft/GlyphTile";
import { MyFontsDialog } from "@/components/typecraft/MyFontsDialog";
import { SaveFontDialog } from "@/components/typecraft/SaveFontDialog";
import { Loading } from "@/components/typecraft/EmptyProject";
import { strokesToTile, type Stroke } from "@/lib/typecraft/drawing";
import { FREE_EXPORT_LABEL, isFreeCp } from "@/lib/typecraft/exportTier";
import { useProject } from "@/lib/typecraft/store";
import { startBlankProject } from "@/lib/typecraft/library";
import { buildTemplateLayout } from "@/lib/typecraft/template";
import { retraceGlyph } from "@/lib/typecraft/tracer";
import { useFullExport } from "@/lib/typecraft/useFullExport";
import { useInstantFont } from "@/lib/typecraft/useInstantFont";
import { useCompiledFont } from "@/lib/typecraft/useCompiledFont";
import { isTamilCp } from "@/lib/typecraft/tamil";
import { cn } from "@/lib/utils";

export const GRID_SETS = ["latin-upper", "latin-lower", "digits", "punctuation", "anti-robot-ligatures", "tamil-vowels", "tamil-consonants", "tamil-signs", "tamil-syllables"] as const;
const FILTERS = [
  { id: "all", label: "All" },
  { id: "latin-upper", label: "A–Z" },
  { id: "latin-lower", label: "a–z" },
  { id: "digits", label: "0–9" },
  { id: "punctuation", label: "Punctuation" },
  { id: "anti-robot-ligatures", label: "tt ll ligatures" },
  { id: "tamil-vowels", label: "உயிர் vowels" },
  { id: "tamil-consonants", label: "மெய் consonants" },
  { id: "tamil-signs", label: "Tamil signs" },
  { id: "tamil-syllables", label: "கு டி syllables" },
] as const;

export const Route = createFileRoute("/grid")({
  head: () => ({
    meta: [
      { title: "English & Tamil character grid | TypeCraft" },
      { name: "description", content: "Draw English letters and Tamil consonants, vowel signs and joined syllables with Apple Pencil, then preview your handwritten font." },
      { property: "og:title", content: "Character grid — draw your whole alphabet | TypeCraft" },
      { property: "og:description", content: "Tap a character, draw it, save — the tile and the live preview font update straight away." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GridPage,
});

function GridPage() {
  const hydrated = useProject((s) => s.hydrated);
  const glyphs = useProject((s) => s.glyphs);
  const metrics = useProject((s) => s.metrics);
  const slots = useMemo(() => buildTemplateLayout([...GRID_SETS], "").slots, []);
  const [filter, setFilter] = useState<string>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<"draw" | "transform">("draw");
  const [saveOpen, setSaveOpen] = useState(false);
  const [myFontsOpen, setMyFontsOpen] = useState(false);
  const [newFontOpen, setNewFontOpen] = useState(false);
  const [creatingFont, setCreatingFont] = useState(false);
  const [text, setText] = useState("Handwritten fonts, 0123 & more! தமிழ் கையெழுத்து");
  const { full } = useFullExport();
  const cloud = useCloudSave();
  const instant = useInstantFont();
  const fullFont = useCompiledFont(400);
  // English letters show instantly from pen strokes; Tamil needs the full font for its joined syllables and sign reordering.
  const tamilText = [...text].some((c) => isTamilCp(c.codePointAt(0) ?? 0));
  const families = [!tamilText ? `"${instant.family}"` : null, fullFont ? `"${fullFont.family}"` : null, "var(--font-sans)"].filter(Boolean).join(", ");

  const shown = filter === "all" ? slots : slots.filter((s) => s.setId === filter);
  const drawn = slots.filter((s) => glyphThumbPath(glyphs[s.id])).length;
  const slot = slots.find((s) => s.id === openId) ?? null;
  const idx = slot ? slots.indexOf(slot) : -1;
  const step = (d: number) => {
    const next = slots[(idx + d + slots.length) % slots.length];
    if (next) setOpenId(next.id);
  };

  const save = useCallback(
    (strokes: Stroke[]) => {
      if (!slot) return;
      useProject.getState().drawGlyph(slot, strokesToTile(strokes), strokes);
      void retraceGlyph(slot.id).then(() => cloud.schedule());
    },
    [slot, cloud],
  );

  const createFont = async () => {
    setCreatingFont(true);
    try {
      await startBlankProject();
      setOpenId(null);
      setFilter("all");
      setNewFontOpen(false);
      toast.success("New font ready — choose a character to start drawing.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't create a new font");
    } finally {
      setCreatingFont(false);
    }
  };

  if (!hydrated) return <Loading />;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex-none border-b bg-card/50 px-4 pt-4 pb-2 sm:px-6">
        <div className="mx-auto max-w-[1600px] space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="mr-auto">
              <h1 className="font-display text-3xl sm:text-4xl leading-tight">Character grid</h1>
              <p className="text-sm text-muted-foreground">Tap an English or Tamil character to draw it. <span className="font-mono text-xs">{drawn} / {slots.length} drawn</span></p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="outline" className="h-11" onClick={() => setNewFontOpen(true)}>
                  <Plus /> Create new font
                </Button>
                <Button variant="outline" className="h-11" onClick={() => setMyFontsOpen(true)}>
                  <FolderOpen /> My fonts
                </Button>
                <Button variant="outline" className="h-11" onClick={() => setSaveOpen(true)}>
                  <Save /> Save font
                </Button>
                <DownloadOtfButton />
              </div>
              {!full && <span className="text-xs text-muted-foreground">Free: {FREE_EXPORT_LABEL}</span>}
            </div>
          </div>

          <CloudBar save={cloud} />

          <section className="space-y-2 rounded-lg border bg-card p-3" aria-label="Live preview">
            <Input value={text} onChange={(e) => setText(e.target.value)} className="h-10" aria-label="Preview text" />
            <p
              className="min-h-14 break-words rounded-md bg-sheet px-3 py-2 text-3xl sm:text-4xl leading-tight text-ink"
              style={{ fontFamily: families, fontFeatureSettings: '"liga" 1, "calt" 1' }}
            >
              {text || " "}
            </p>
            <p className="text-xs text-muted-foreground">Letters you haven't drawn show in a standard font.</p>
          </section>

          <div className="scrollbar-thin -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Character set">
            {FILTERS.map((f) => (
              <Button key={f.id} role="tab" aria-selected={filter === f.id} variant={filter === f.id ? "secondary" : "ghost"} className="h-10 shrink-0" onClick={() => setFilter(f.id)}>
                {f.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      <div className="scrollbar-thin flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-[1600px]">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2" role="list" aria-label="Characters">
            {shown.map((s) => (
              <div role="listitem" key={s.id} className="min-w-0">
                <GlyphTile slot={s} glyph={glyphs[s.id]} metrics={metrics} locked={!full && !isFreeCp(s.cp)} onOpen={(id) => { setEditMode(glyphs[id]?.traced?.length ? "transform" : "draw"); setOpenId(id); }} />
              </div>
            ))}
          </div>
        </div>
      </div>

      <Dialog open={!!slot} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className={cn("max-h-[96dvh] w-[min(96vw,1100px)] max-w-none overflow-y-auto p-4 sm:p-5")}>
          <DialogTitle>Edit {slot?.label}</DialogTitle>
          <DialogDescription>Draw or adjust this letter without leaving Grid.</DialogDescription>
          <div className="flex gap-2">
            <Button variant={editMode === "draw" ? "default" : "outline"} className="h-11" onClick={() => setEditMode("draw")}><PenLine /> Draw</Button>
            <Button variant={editMode === "transform" ? "default" : "outline"} className="h-11" disabled={!slot || !glyphs[slot.id]?.traced?.length} onClick={() => setEditMode("transform")}><Move /> Move & Transform</Button>
          </div>
          {slot && editMode === "transform" && glyphs[slot.id] && (
            <GridGlyphTransform key={slot.id} glyph={glyphs[slot.id]!} label={slot.label} metrics={metrics}
              onSave={(params) => { useProject.getState().updateParams([slot.id], params); cloud.schedule(); }}
              onPrev={() => step(-1)} onNext={() => step(1)} />
          )}
          {slot && editMode === "transform" && !glyphs[slot.id]?.traced?.length && <p className="text-sm text-muted-foreground">Draw and save this character first, then adjust its size and position.</p>}
          {slot && editMode === "draw" && (
            <GlyphDrawingCanvas
              key={slot.id}
              slot={slot}
              glyph={glyphs[slot.id]}
              metrics={metrics}
              onSave={save}
              onPrev={() => step(-1)}
              onNext={() => step(1)}
              onClose={() => setOpenId(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <SaveFontDialog open={saveOpen} onOpenChange={setSaveOpen} />
      <MyFontsDialog open={myFontsOpen} onOpenChange={setMyFontsOpen} />
      <Dialog open={newFontOpen} onOpenChange={(open) => !creatingFont && setNewFontOpen(open)}>
        <DialogContent className="max-w-sm" onEscapeKeyDown={(event) => creatingFont && event.preventDefault()} onPointerDownOutside={(event) => creatingFont && event.preventDefault()}>
          <DialogTitle>Create new font</DialogTitle>
          <DialogDescription>Your current font's characters will be saved in My fonts on this device before a blank font opens here.</DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-11" disabled={creatingFont} onClick={() => setNewFontOpen(false)}>Cancel</Button>
            <Button className="h-11" disabled={creatingFont} onClick={() => void createFont()}>
              {creatingFont ? <Loader2 className="animate-spin" /> : <Plus />}
              {creatingFont ? "Creating…" : "Create new font"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

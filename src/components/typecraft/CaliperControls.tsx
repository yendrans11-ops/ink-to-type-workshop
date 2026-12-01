// QuickShape & Pre-Template Font Edge controls (Sans-Serif / Serif / Modern / Slab / Round) for Draw & Design docks.
import { Check, Magnet, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  EDGE_TEMPLATES,
  NIB_ANGLE_MAX,
  NIB_ANGLE_MIN,
  QUICKSHAPE_HOLD_MAX_MS,
  QUICKSHAPE_HOLD_MIN_MS,
  type CaliperMode,
  type CaliperPresetId,
  type CapStyle,
  type CornerStyle,
  type EdgeTemplateId,
  type SerifBracketStyle,
} from "@/lib/typecraft/penSettings";
import { cn } from "@/lib/utils";

export function FlatNibAngleSlider({
  angle,
  onAngleChange,
}: {
  angle: number;
  onAngleChange: (deg: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[0.7rem]">
        <span className="font-medium text-muted-foreground">Flat tip angle</span>
        <span className="font-mono tabular-nums text-muted-foreground">{angle}°</span>
      </div>
      <Slider
        value={[angle]}
        min={NIB_ANGLE_MIN}
        max={NIB_ANGLE_MAX}
        step={5}
        onValueChange={([v]) => v !== undefined && onAngleChange(v)}
        aria-label="Flat tip nib angle"
      />
    </div>
  );
}

export function QuickShapeDelaySlider({
  holdMs,
  onHoldMsChange,
}: {
  holdMs: number;
  onHoldMsChange: (ms: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[0.7rem]">
        <span className="font-medium text-muted-foreground">Snap hold</span>
        <span className="font-mono tabular-nums text-muted-foreground">{(holdMs / 1000).toFixed(1)}s</span>
      </div>
      <Slider
        value={[holdMs]}
        min={QUICKSHAPE_HOLD_MIN_MS}
        max={QUICKSHAPE_HOLD_MAX_MS}
        step={100}
        onValueChange={([v]) => v !== undefined && onHoldMsChange(v)}
        aria-label="QuickShape hold delay"
      />
    </div>
  );
}

type Props = {
  quickShapeEnabled: boolean;
  quickShapeHoldMs?: number;
  onQuickShapeChange: (enabled: boolean) => void;
  showQuickShape?: boolean;
  capStyle: CapStyle;
  onCapStyleChange: (cap: CapStyle) => void;
  cornerStyle?: CornerStyle;
  onCornerStyleChange?: (corner: CornerStyle) => void;
  serifBracket?: SerifBracketStyle;
  onApplyEdgeTemplate?: (id: EdgeTemplateId) => void;
  compact?: boolean;
  // Legacy optional props kept so callers transition seamlessly
  caliperMode?: CaliperMode;
  onCaliperModeChange?: (mode: CaliperMode) => void;
  caliperStemWidth?: number;
  onStemWidthChange?: (width: number) => void;
  caliperBarWidth?: number;
  onBarWidthChange?: (width: number) => void;
  caliperStressDeg?: number;
  onStressDegChange?: (deg: number) => void;
  onApplyPreset?: (preset: CaliperPresetId) => void;
};

export function CaliperControls({
  quickShapeEnabled,
  quickShapeHoldMs = 2000,
  onQuickShapeChange,
  showQuickShape = true,
  capStyle,
  onCapStyleChange,
  cornerStyle = "edged",
  onCornerStyleChange,
  serifBracket = "unbracketed",
  onApplyEdgeTemplate,
  compact = false,
}: Props) {
  const activeTemplateId: EdgeTemplateId =
    capStyle === "round"
      ? "round"
      : capStyle === "slab"
        ? serifBracket === "unbracketed"
          ? "modern"
          : serifBracket === "refined" || serifBracket === "angled"
            ? "serif"
            : "slab"
        : "sans";
  const activeTemplate = EDGE_TEMPLATES[activeTemplateId];

  const handleSelectTemplate = (id: EdgeTemplateId) => {
    if (onApplyEdgeTemplate) {
      onApplyEdgeTemplate(id);
      return;
    }
    const tpl = EDGE_TEMPLATES[id];
    onCapStyleChange(tpl.capStyle);
    onCornerStyleChange?.(tpl.cornerStyle);
  };

  return (
    <div className="flex flex-col gap-1">
      {showQuickShape && (
        <Button
          type="button"
          variant={quickShapeEnabled ? "secondary" : "outline"}
          className={
            compact
              ? "h-10 flex-1 gap-1.5 px-2.5 touch-manipulation"
              : "h-9 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
          }
          onClick={() => onQuickShapeChange(!quickShapeEnabled)}
          aria-pressed={quickShapeEnabled}
          aria-label={`QuickShape ${quickShapeEnabled ? "On" : "Off"}`}
          title={`QuickShape: Hold ${(quickShapeHoldMs / 1000).toFixed(1)}s to snap lines & circles`}
        >
          <Magnet className="size-4 shrink-0" />
          <span className={compact ? "text-xs" : "hidden md:inline text-xs"}>QuickShape</span>
          <span
            className={
              compact
                ? "ml-auto font-mono text-[0.65rem] text-muted-foreground"
                : "hidden md:inline ml-auto font-mono text-[0.62rem] text-muted-foreground"
            }
          >
            {quickShapeEnabled ? "On" : "Off"}
          </span>
        </Button>
      )}

      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className={
              compact
                ? "h-10 flex-1 gap-1.5 px-2.5 touch-manipulation"
                : "h-9 w-full justify-center md:justify-start gap-2 px-0 md:px-2.5 touch-manipulation"
            }
            aria-label="Pre-template edges"
            title="Choose Pre-Template Font Edges (Sans-Serif, Serif, Modern, Slab, Rounded)"
          >
            <Sparkles className="size-4 shrink-0" />
            <span className={compact ? "text-xs" : "hidden md:inline text-xs"}>Edge Style</span>
            <span
              className={
                compact ? "ml-auto font-mono text-[0.65rem] text-primary" : "hidden md:inline ml-auto font-mono text-[0.62rem] text-primary"
              }
            >
              {activeTemplate.label}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side={compact ? "left" : "right"}
          align="start"
          className="scrollbar-thin max-h-[82dvh] w-72 space-y-3 overflow-y-auto p-3"
        >
          <div className="space-y-1.5">
            <span className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Pre-Template Edges</span>
            <p className="text-[0.68rem] text-muted-foreground">
              Default style for new edges, or tap any edge/corner with Select (A) to override.
            </p>
            <div className="flex flex-col gap-1.5" role="menu" aria-label="Pre-template font edges">
              {(Object.entries(EDGE_TEMPLATES) as [EdgeTemplateId, (typeof EDGE_TEMPLATES)[EdgeTemplateId]][]).map(
                ([id, tpl]) => {
                  const active = activeTemplateId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => handleSelectTemplate(id)}
                      className={cn(
                        "flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors touch-manipulation",
                        active ? "border-primary bg-primary/10" : "border-border/80 hover:bg-accent/60",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">{tpl.label}</span>
                        {active && <Check className="size-3.5 text-primary" />}
                      </div>
                      <p className="text-[0.66rem] leading-snug text-muted-foreground">{tpl.description}</p>
                    </button>
                  );
                },
              )}
            </div>
          </div>

          {onCornerStyleChange && (
            <div className="space-y-1.5 border-t pt-2">
              <span className="font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">Joint Corner</span>
              <ToggleGroup
                type="single"
                value={cornerStyle}
                onValueChange={(v) => {
                  if (v === "edged" || v === "rounded" || v === "slab") onCornerStyleChange(v);
                }}
                variant="outline"
                aria-label="Corner join style"
                className="grid w-full grid-cols-3"
              >
                <ToggleGroupItem value="edged" className="h-9 text-xs">Edged</ToggleGroupItem>
                <ToggleGroupItem value="rounded" className="h-9 text-xs">Rounded</ToggleGroupItem>
                <ToggleGroupItem value="slab" className="h-9 text-xs">Slab</ToggleGroupItem>
              </ToggleGroup>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

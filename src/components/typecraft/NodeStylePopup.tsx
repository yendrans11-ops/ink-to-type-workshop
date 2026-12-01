// Node / edge / corner style inspector controls rendered inside the Draw / Design tools dock.
import { Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import type { CornerStyle, TerminalStyle } from "@/lib/typecraft/drawing";
import { EDGE_TEMPLATES, type EdgeTemplateId } from "@/lib/typecraft/penSettings";
import { cn } from "@/lib/utils";

export type NodeInspectorData = {
  title: string;
  isTerminal: boolean;
  isCorner: boolean;
  width: number;
  terminalStyle?: TerminalStyle;
  cornerStyle?: CornerStyle;
  pointType?: "corner" | "smooth" | "symmetric";
  onTerminalStyleChange?: (t: TerminalStyle) => void;
  onCornerStyleChange?: (c: CornerStyle) => void;
  onPointTypeChange?: (type: "corner" | "smooth") => void;
  onWidthChange: (width: number) => void;
  onDeleteNode?: () => void;
  onClose: () => void;
};

/** Inline node / edge / corner editor panel placed inside the left Tools tab so the draw grid stays unobstructed. */
export function NodeStylePanel({
  title,
  isTerminal,
  isCorner,
  width,
  terminalStyle = "sans",
  cornerStyle = "edged",
  pointType,
  onTerminalStyleChange,
  onCornerStyleChange,
  onPointTypeChange,
  onWidthChange,
  onDeleteNode,
  onClose,
  className,
}: NodeInspectorData & { className?: string }) {
  const applyTemplate = (id: EdgeTemplateId) => {
    const tpl = EDGE_TEMPLATES[id];
    onTerminalStyleChange?.(tpl.terminalStyle);
    onCornerStyleChange?.(tpl.cornerStyle);
  };

  const activeTemplateId: EdgeTemplateId | null = isTerminal
    ? terminalStyle
    : isCorner
      ? cornerStyle === "slab"
        ? "slab"
        : cornerStyle === "rounded"
          ? "round"
          : "sans"
      : null;

  return (
    <div
      className={cn("space-y-2 rounded-lg border bg-background/85 p-2.5 text-popover-foreground shadow-sm", className)}
      role="region"
      aria-label={title}
    >
      <div className="flex items-center justify-between gap-1.5 border-b pb-1.5">
        <span className="truncate font-mono text-[0.65rem] font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          {onDeleteNode && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-6 text-muted-foreground hover:text-destructive"
              onClick={onDeleteNode}
              aria-label="Delete point"
              title="Delete anchor point"
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6 text-muted-foreground"
            onClick={onClose}
            aria-label="Deselect point"
            title="Clear selection"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Pre-Template Edge Choices (Serif / Sans-Serif / Modern / Slab / Round) */}
      {(onTerminalStyleChange || onCornerStyleChange) && (
        <div className="space-y-1">
          <span className="text-[0.68rem] font-medium text-muted-foreground">Pre-template edge</span>
          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Pre-template font edges">
            {(["sans", "serif", "modern", "slab", "round"] as EdgeTemplateId[]).map((id) => {
              const tpl = EDGE_TEMPLATES[id];
              const pressed = activeTemplateId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => applyTemplate(id)}
                  aria-pressed={pressed}
                  title={tpl.description}
                  className={cn(
                    "rounded-md border px-1.5 py-1 text-[0.66rem] font-medium transition-colors touch-manipulation",
                    pressed
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border/80 bg-background hover:bg-accent",
                  )}
                >
                  {tpl.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {isCorner && onCornerStyleChange && (
        <div className="space-y-1">
          <span className="text-[0.68rem] font-medium text-muted-foreground">Corner join</span>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ["edged", "Edged"],
                ["rounded", "Rounded"],
                ["slab", "Slab"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => onCornerStyleChange(val)}
                aria-pressed={cornerStyle === val}
                className={cn(
                  "rounded-md border px-1 py-1 text-[0.66rem] font-medium transition-colors touch-manipulation",
                  cornerStyle === val
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/80 bg-background hover:bg-accent",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {pointType && onPointTypeChange && (
        <div className="space-y-1">
          <span className="text-[0.68rem] font-medium text-muted-foreground">Anchor handles</span>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => onPointTypeChange("corner")}
              aria-pressed={pointType === "corner"}
              className={cn(
                "rounded-md border px-1.5 py-1 text-[0.66rem] font-medium transition-colors touch-manipulation",
                pointType === "corner"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/80 bg-background hover:bg-accent",
              )}
            >
              Corner
            </button>
            <button
              type="button"
              onClick={() => onPointTypeChange("smooth")}
              aria-pressed={pointType !== "corner"}
              className={cn(
                "rounded-md border px-1.5 py-1 text-[0.66rem] font-medium transition-colors touch-manipulation",
                pointType !== "corner"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/80 bg-background hover:bg-accent",
              )}
            >
              Smooth
            </button>
          </div>
        </div>
      )}

      <div className="space-y-1">
        <div className="flex justify-between text-[0.7rem]">
          <span className="font-medium text-muted-foreground">Stroke thickness</span>
          <span className="font-mono tabular-nums">{Math.round(width)} u</span>
        </div>
        <Slider
          value={[width]}
          min={5}
          max={160}
          step={1}
          onValueChange={([v]) => v !== undefined && onWidthChange(v)}
          aria-label="Stroke thickness at point"
        />
      </div>
    </div>
  );
}

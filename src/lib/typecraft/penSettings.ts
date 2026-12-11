import { useEffect } from "react";
import { create } from "zustand";
import {
  BRUSH_MAX,
  BRUSH_MIN,
  DEFAULT_BRUSH,
  DEFAULT_SMOOTH,
  type CaliperMode,
  type CapStyle,
  type CornerStyle,
  type SerifBracketStyle,
  type TerminalStyle,
} from "./drawing";
import { DEFAULT_LASSO_THRESHOLD, LASSO_THRESHOLD_MAX, LASSO_THRESHOLD_MIN, type CloseMode } from "./lasso";

export type { CaliperMode, CapStyle, CornerStyle, SerifBracketStyle, TerminalStyle };
export type PenStyle = "pen" | "brush" | "calligraphy" | "flat";
export type ActiveDrawTool = "pen" | "eraser" | "lasso" | "select" | "move";
export type CaliperPresetId = "old-style" | "transitional" | "modern-didone" | "slab-serif";
export type EdgeTemplateId = "sans" | "serif" | "modern" | "slab" | "round";

export type EdgeTemplateDef = {
  id: EdgeTemplateId;
  label: string;
  description: string;
  terminalStyle: TerminalStyle;
  capStyle: CapStyle;
  cornerStyle: CornerStyle;
  serifBracket: SerifBracketStyle;
};

export const EDGE_TEMPLATES: Record<EdgeTemplateId, EdgeTemplateDef> = {
  sans: {
    id: "sans",
    label: "Sans-Serif",
    description: "Clean 90° flat geometric terminals & crisp corners",
    terminalStyle: "sans",
    capStyle: "flat",
    cornerStyle: "edged",
    serifBracket: "unbracketed",
  },
  serif: {
    id: "serif",
    label: "Serif",
    description: "Classic bracketed book serif terminals (Garamond / Times)",
    terminalStyle: "serif",
    capStyle: "slab",
    cornerStyle: "edged",
    serifBracket: "refined",
  },
  modern: {
    id: "modern",
    label: "Modern",
    description: "Sharp hairline unbracketed Didone serifs (Bodoni / Didot)",
    terminalStyle: "modern",
    capStyle: "slab",
    cornerStyle: "edged",
    serifBracket: "unbracketed",
  },
  slab: {
    id: "slab",
    label: "Slab Serif",
    description: "Bold geometric block serifs & sturdy corners (Rockwell)",
    terminalStyle: "slab",
    capStyle: "slab",
    cornerStyle: "slab",
    serifBracket: "block",
  },
  round: {
    id: "round",
    label: "Rounded",
    description: "Soft circular terminals & rounded corner joins",
    terminalStyle: "round",
    capStyle: "round",
    cornerStyle: "rounded",
    serifBracket: "unbracketed",
  },
};

export type CaliperPresetDef = {
  label: string;
  examples: string;
  description: string;
  stemWidth: number;
  barWidth: number;
  stressAngleDeg: number;
  capStyle: CapStyle;
  cornerStyle: CornerStyle;
  serifBracket: SerifBracketStyle;
};

export const LAZY_RADIUS_MIN = 10;
export const LAZY_RADIUS_MAX = 150;
export const DEFAULT_LAZY_RADIUS = 45;

export const NIB_ANGLE_MIN = 0;
export const NIB_ANGLE_MAX = 180;
export const DEFAULT_NIB_ANGLE = 30;

export const CALIPER_STEM_MIN = 10;
export const CALIPER_STEM_MAX = 150;
export const DEFAULT_CALIPER_STEM = 60;
export const CALIPER_BAR_MIN = 5;
export const CALIPER_BAR_MAX = 120;
export const DEFAULT_CALIPER_BAR = 20;
export const QUICKSHAPE_HOLD_MIN_MS = 500;
export const QUICKSHAPE_HOLD_MAX_MS = 2000;
export const DEFAULT_QUICKSHAPE_HOLD_MS = 2000;

export const CALIPER_PRESETS: Record<CaliperPresetId, CaliperPresetDef> = {
  "old-style": {
    label: "Old-style",
    examples: "Garamond, Caslon",
    description: "Low contrast between thick and thin strokes, diagonal stress, and angled or bracketed serifs (e.g., Garamond, Caslon).",
    stemWidth: 68,
    barWidth: 36,
    stressAngleDeg: -25,
    capStyle: "slab",
    cornerStyle: "edged",
    serifBracket: "angled",
  },
  transitional: {
    label: "Transitional",
    examples: "Times New Roman, Baskerville",
    description: "Higher stroke contrast than old-style with vertical stress and refined brackets (e.g., Times New Roman, Baskerville).",
    stemWidth: 74,
    barWidth: 26,
    stressAngleDeg: 0,
    capStyle: "slab",
    cornerStyle: "edged",
    serifBracket: "refined",
  },
  "modern-didone": {
    label: "Modern (Didone)",
    examples: "Bodoni",
    description: "Dramatic contrast between thick and thin strokes, vertical stress, and minimal or unbracketed serifs (e.g., Bodoni).",
    stemWidth: 84,
    barWidth: 12,
    stressAngleDeg: 0,
    capStyle: "flat",
    cornerStyle: "edged",
    serifBracket: "unbracketed",
  },
  "slab-serif": {
    label: "Slab serif",
    examples: "Rockwell, Clarendon",
    description: "Heavy, thick, block-like serifs with minimal tapering or stroke contrast (e.g., Rockwell, Clarendon).",
    stemWidth: 76,
    barWidth: 62,
    stressAngleDeg: 0,
    capStyle: "slab",
    cornerStyle: "slab",
    serifBracket: "block",
  },
};

type PenSettings = { brush: number; smooth: number; stabilization: number; penStyle: PenStyle };
type ToolSettings = {
  tool: ActiveDrawTool;
  nibAngle: number;
  lassoCloseMode: CloseMode;
  lassoThreshold: number;
  lassoErase: boolean;
  lazyEnabled: boolean;
  lazyRadius: number;
  quickShapeEnabled: boolean;
  quickShapeHoldMs: number;
  caliperMode: CaliperMode;
  caliperStemWidth: number;
  caliperBarWidth: number;
  caliperStressDeg: number;
  capStyle: CapStyle;
  cornerStyle: CornerStyle;
  serifBracket: SerifBracketStyle;
};
export type AllPenSettings = PenSettings & ToolSettings;

const KEY = "typecraft-pen-settings";

export const DEFAULT_STABILIZATION = 0.25;

export function normalizePenSettings(value: Partial<PenSettings>): PenSettings {
  return {
    brush: Number.isFinite(value.brush) ? Math.max(BRUSH_MIN, Math.min(BRUSH_MAX, Number(value.brush))) : DEFAULT_BRUSH,
    smooth: Number.isFinite(value.smooth) ? Math.max(0, Math.min(1, Number(value.smooth))) : DEFAULT_SMOOTH,
    stabilization: Number.isFinite(value.stabilization) ? Math.max(0, Math.min(1, Number(value.stabilization))) : DEFAULT_STABILIZATION,
    penStyle: value.penStyle === "brush" || value.penStyle === "calligraphy" || value.penStyle === "flat" ? value.penStyle : "pen",
  };
}

export function normalizeToolSettings(value: Partial<ToolSettings>): ToolSettings {
  const tool: ActiveDrawTool =
    value.tool === "eraser" || value.tool === "lasso" || value.tool === "select" || value.tool === "move"
      ? value.tool
      : "pen";
  const lassoCloseMode: CloseMode =
    value.lassoCloseMode === "far" || value.lassoCloseMode === "off" ? value.lassoCloseMode : "always";
  const lassoThreshold = Number.isFinite(value.lassoThreshold)
    ? Math.max(LASSO_THRESHOLD_MIN, Math.min(LASSO_THRESHOLD_MAX, Math.round(Number(value.lassoThreshold))))
    : DEFAULT_LASSO_THRESHOLD;
  const lazyRadius = Number.isFinite(value.lazyRadius)
    ? Math.max(LAZY_RADIUS_MIN, Math.min(LAZY_RADIUS_MAX, Math.round(Number(value.lazyRadius))))
    : DEFAULT_LAZY_RADIUS;
  const rawHoldMs = value.quickShapeHoldMs ?? (value as { quickShapeDelayMs?: number }).quickShapeDelayMs;
  const quickShapeHoldMs = Number.isFinite(rawHoldMs)
    ? Math.max(QUICKSHAPE_HOLD_MIN_MS, Math.min(QUICKSHAPE_HOLD_MAX_MS, Math.round(Number(rawHoldMs))))
    : DEFAULT_QUICKSHAPE_HOLD_MS;
  const caliperMode: CaliperMode = value.caliperMode === "locked" ? "locked" : "off";
  const caliperStemWidth = Number.isFinite(value.caliperStemWidth)
    ? Math.max(CALIPER_STEM_MIN, Math.min(CALIPER_STEM_MAX, Math.round(Number(value.caliperStemWidth))))
    : DEFAULT_CALIPER_STEM;
  const caliperBarWidth = Number.isFinite(value.caliperBarWidth)
    ? Math.max(CALIPER_BAR_MIN, Math.min(CALIPER_BAR_MAX, Math.round(Number(value.caliperBarWidth))))
    : DEFAULT_CALIPER_BAR;
  const caliperStressDeg = Number.isFinite(value.caliperStressDeg)
    ? Math.max(-45, Math.min(45, Math.round(Number(value.caliperStressDeg))))
    : 0;
  const capStyle: CapStyle = value.capStyle === "round" || value.capStyle === "slab" ? value.capStyle : "flat";
  const cornerStyle: CornerStyle = value.cornerStyle === "rounded" || value.cornerStyle === "slab" ? value.cornerStyle : "edged";
  const serifBracket: SerifBracketStyle =
    value.serifBracket === "angled" || value.serifBracket === "refined" || value.serifBracket === "block"
      ? value.serifBracket
      : "unbracketed";
  const nibAngle = Number.isFinite(value.nibAngle)
    ? Math.max(NIB_ANGLE_MIN, Math.min(NIB_ANGLE_MAX, Math.round(Number(value.nibAngle))))
    : DEFAULT_NIB_ANGLE;
  return {
    tool,
    nibAngle,
    lassoCloseMode,
    lassoThreshold,
    lassoErase: Boolean(value.lassoErase),
    lazyEnabled: Boolean(value.lazyEnabled),
    lazyRadius,
    quickShapeEnabled: value.quickShapeEnabled === undefined ? true : Boolean(value.quickShapeEnabled),
    quickShapeHoldMs,
    caliperMode,
    caliperStemWidth,
    caliperBarWidth,
    caliperStressDeg,
    capStyle,
    cornerStyle,
    serifBracket,
  };
}

export function readStoredPenSettings(): AllPenSettings {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<AllPenSettings>;
    return { ...normalizePenSettings(parsed), ...normalizeToolSettings(parsed) };
  } catch {
    return { ...normalizePenSettings({}), ...normalizeToolSettings({}) };
  }
}

const store = create<AllPenSettings & { update: (patch: Partial<AllPenSettings>) => void }>((set, get) => ({
  ...normalizePenSettings({}),
  ...normalizeToolSettings({}),
  update: (patch) => {
    const merged = { ...get(), ...patch };
    const next: AllPenSettings = { ...normalizePenSettings(merged), ...normalizeToolSettings(merged) };
    set(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Drawing still works without storage. */ }
  },
}));

let loaded = false;

export function usePenSettings() {
  const settings = store();
  useEffect(() => {
    if (loaded) return;
    loaded = true;
    store.setState(readStoredPenSettings());
  }, []);
  return {
    ...settings,
    quickShapeDelayMs: settings.quickShapeHoldMs,
    setTool: (tool: ActiveDrawTool) => settings.update({ tool }),
    setBrush: (brush: number) => settings.update({ brush }),
    setSmooth: (smooth: number) => settings.update({ smooth }),
    setStabilization: (stabilization: number) => settings.update({ stabilization }),
    setPenStyle: (penStyle: PenStyle) => settings.update({ penStyle }),
    setNibAngle: (nibAngle: number) => settings.update({ nibAngle }),
    setLassoCloseMode: (lassoCloseMode: CloseMode) => settings.update({ lassoCloseMode }),
    setLassoThreshold: (lassoThreshold: number) => settings.update({ lassoThreshold }),
    setLassoErase: (lassoErase: boolean) => settings.update({ lassoErase }),
    setLazyEnabled: (lazyEnabled: boolean) => settings.update({ lazyEnabled }),
    setLazyRadius: (lazyRadius: number) => settings.update({ lazyRadius }),
    setQuickShapeEnabled: (quickShapeEnabled: boolean) => settings.update({ quickShapeEnabled }),
    setQuickShapeHoldMs: (quickShapeHoldMs: number) => settings.update({ quickShapeHoldMs }),
    setQuickShapeDelayMs: (quickShapeHoldMs: number) => settings.update({ quickShapeHoldMs }),
    setCaliperMode: (caliperMode: CaliperMode) => settings.update({ caliperMode }),
    setCaliperStemWidth: (caliperStemWidth: number) => settings.update({ caliperStemWidth }),
    setCaliperBarWidth: (caliperBarWidth: number) => settings.update({ caliperBarWidth }),
    setCaliperStressDeg: (caliperStressDeg: number) => settings.update({ caliperStressDeg }),
    setCapStyle: (capStyle: CapStyle) => settings.update({ capStyle }),
    setCornerStyle: (cornerStyle: CornerStyle) => settings.update({ cornerStyle }),
    setSerifBracket: (serifBracket: SerifBracketStyle) => settings.update({ serifBracket }),
    applyEdgeTemplate: (templateId: EdgeTemplateId) => {
      const tpl = EDGE_TEMPLATES[templateId];
      settings.update({
        caliperMode: "off",
        capStyle: tpl.capStyle,
        cornerStyle: tpl.cornerStyle,
        serifBracket: tpl.serifBracket,
      });
    },
    applyCaliperPreset: (presetId: CaliperPresetId) => {
      const preset = CALIPER_PRESETS[presetId];
      settings.update({
        caliperMode: "locked",
        caliperStemWidth: preset.stemWidth,
        caliperBarWidth: preset.barWidth,
        caliperStressDeg: preset.stressAngleDeg,
        capStyle: preset.capStyle,
        cornerStyle: preset.cornerStyle,
        serifBracket: preset.serifBracket,
      });
    },
  };
}

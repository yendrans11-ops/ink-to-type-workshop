import { useEffect, useRef, useState } from "react";
import { classifyTamilGlyph } from "@/lib/typecraft/tamilScaling";

/** Measure the actual shaped ink, not character count: Tamil signs and conjuncts have very different widths. */
export function FittedGlyphGuide({
  text,
  baseline,
  fontSize,
  tamil = false,
  headroomTop: _headroomTop = -80,
  className,
  opacity,
}: {
  text: string;
  baseline: number;
  fontSize: number;
  tamil?: boolean;
  headroomTop?: number;
  className?: string | undefined;
  opacity?: number | undefined;
}) {
  const ref = useRef<SVGTextElement>(null);
  const [transform, setTransform] = useState<string>();
  useEffect(() => {
    let disposed = false;
    const fit = () => {
      const el = ref.current;
      if (!el || disposed || typeof el.getBBox !== "function") return;
      const b = el.getBBox();
      if (!b.width || !b.height) return;
      const category = tamil ? classifyTamilGlyph(text) : "single";

      if (tamil && category === "single") {
        // SINGLE TAMIL LETTERS: Strictly locked to baseline with zero vertical/box scaling.
        // Center horizontally at x = 500 and align vertically at baseline so ascenders/descenders never shrink body height.
        setTransform(`translate(500 ${baseline}) translate(${-b.x - b.width / 2} ${-baseline})`);
      } else if (!tamil) {
        const maxW = 950;
        const widthScale = b.width > maxW ? maxW / b.width : 1;
        setTransform(
          widthScale < 1
            ? `translate(500 ${baseline}) scale(${widthScale}) translate(${-b.x - b.width / 2} ${-baseline})`
            : `translate(500 ${baseline}) translate(${-b.x - b.width / 2} ${-baseline})`,
        );
      } else {
        // COMPOUND TAMIL SYLLABLES: Only downscale proportionally if width exceeds available horizontal span.
        const maxW = category === "wide" ? 880 : 920;
        const widthScale = b.width > maxW ? maxW / b.width : 1;
        setTransform(
          `translate(500 ${baseline}) scale(${widthScale}) translate(${-b.x - b.width / 2} ${-baseline})`,
        );
      }
    };
    fit();
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts) {
      void fonts.ready.then(fit);
      fonts.addEventListener("loadingdone", fit);
    }
    return () => {
      disposed = true;
      fonts?.removeEventListener("loadingdone", fit);
    };
  }, [text, baseline, fontSize, tamil]);
  return (
    <g transform={transform}>
      <text
        ref={ref}
        x={500}
        y={baseline}
        textAnchor="middle"
        fontSize={fontSize}
        className={className}
        style={{
          fontFamily: tamil ? '"Noto Sans Tamil", "Mukta Malar", var(--font-sans)' : "var(--font-sans)",
          opacity: opacity !== undefined ? opacity : undefined,
        }}
      >
        {text}
      </text>
    </g>
  );
}
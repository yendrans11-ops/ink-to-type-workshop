// @vitest-environment node
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { parse } from "opentype.js";
import { decompress as decompressWoff2 } from "woff2-encoder";
import { compileProject } from "@/lib/typecraft/compile";
import { DEFAULT_PARAMS } from "@/lib/typecraft/layout";
import { emptyProject, type GlyphRecord, type ProjectData } from "@/lib/typecraft/store";
import { buildFontPackZip, DEFAULT_EXPORT_PACK_FORMATS, generateWebfontCss, sfntToWoff, sfntToWoff2 } from "../webfontExport";

const box = (x0: number, y0: number, x1: number, y1: number) => ({
  start: [x0, y0] as [number, number],
  segs: [
    { t: "L" as const, p: [x1, y0] as [number, number] },
    { t: "L" as const, p: [x1, y1] as [number, number] },
    { t: "L" as const, p: [x0, y1] as [number, number] },
    { t: "L" as const, p: [x0, y0] as [number, number] },
  ],
});

function sampleProject(styleName = "Regular", weightClass = 400, italic = false): ProjectData {
  const glyphA: GlyphRecord = {
    id: "A",
    name: "A",
    unicode: 0x41,
    templateCp: 0x41,
    isMark: false,
    source: null,
    traced: [box(0, 0, 320, 680)],
    empty: false,
    params: DEFAULT_PARAMS,
  };
  const base = emptyProject();
  return {
    ...base,
    charsetIds: [],
    meta: {
      ...base.meta,
      familyName: "Kaveri Hand",
      styleName,
      weightClass,
      italic,
      designer: "Test Designer",
      manufacturer: "TypeCraft Studio",
      version: "1.001",
      license: "Commercial Creative Market License.",
      licenseURL: "https://creativemarket.com/licenses/fonts",
    },
    order: ["A"],
    glyphs: { A: glyphA },
  };
}

describe("webfontExport (WOFF 1.0, WOFF2, webfont.css, Combined Font Pack ZIP)", () => {
  it("converts compiled TTF/OTF SFNT into valid WOFF 1.0 readable by opentype.js", () => {
    const compiled = compileProject(sampleProject());
    for (const kind of ["ttf", "otf"] as const) {
      const sfnt = compiled.build(kind);
      const woff = sfntToWoff(sfnt);
      const dv = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);

      expect(dv.getUint32(0)).toBe(0x774f4646); // 'wOFF'
      expect(dv.getUint32(8)).toBe(woff.byteLength);
      expect(woff.byteLength % 4).toBe(0);

      const parsed = parse(woff.buffer.slice(woff.byteOffset, woff.byteOffset + woff.byteLength));
      expect(parsed.getEnglishName("fontFamily")).toBe("Kaveri Hand");
      expect(parsed.charToGlyph("A").advanceWidth).toBe(400);
    }
  });

  it("converts compiled TTF SFNT into valid WOFF2 via woff2-encoder and round-trips", async () => {
    const sfnt = compileProject(sampleProject()).build("ttf");
    const woff2 = await sfntToWoff2(sfnt);
    const dv = new DataView(woff2.buffer, woff2.byteOffset, woff2.byteLength);

    expect(dv.getUint32(0)).toBe(0x774f4632); // 'wOF2'

    const restored = await decompressWoff2(woff2);
    const parsed = parse(restored.buffer.slice(restored.byteOffset, restored.byteOffset + restored.byteLength));
    expect(parsed.getEnglishName("fontFamily")).toBe("Kaveri Hand");
    expect(parsed.charToGlyph("A").advanceWidth).toBe(400);
  });

  it("generates clean @font-face CSS rules referencing ./web/<name>.woff2 and .woff", () => {
    const css = generateWebfontCss([
      { fileBaseName: "KaveriHand-Regular", familyName: "Kaveri Hand", weightClass: 400, italic: false },
      { fileBaseName: "KaveriHand-BoldItalic", familyName: "Kaveri Hand", weightClass: 700, italic: true },
    ]);
    expect(css).toContain('font-family: "Kaveri Hand";');
    expect(css).toContain('url("./web/KaveriHand-Regular.woff2") format("woff2")');
    expect(css).toContain('url("./web/KaveriHand-Regular.woff") format("woff")');
    expect(css).toContain("font-weight: 400;");
    expect(css).toContain("font-style: normal;");
    expect(css).toContain('url("./web/KaveriHand-BoldItalic.woff2") format("woff2")');
    expect(css).toContain("font-weight: 700;");
    expect(css).toContain("font-style: italic;");
    expect(css).toContain("font-display: swap;");
  });

  it("packages selected family members and formats into <FamilyName>-Font-Pack.zip with desktop/ and web/ folders", async () => {
    const regular = sampleProject("Regular", 400, false);
    const bold = sampleProject("Bold", 700, false);
    const pack = await buildFontPackZip(
      [
        { id: "reg", label: "Regular (400)", project: regular },
        { id: "bld", label: "Bold (700)", project: bold },
      ],
      DEFAULT_EXPORT_PACK_FORMATS,
      { full: true, allowWarnings: true },
    );

    expect(pack.fileName).toBe("KaveriHand-Font-Pack.zip");
    const zip = await JSZip.loadAsync(pack.bytes);
    const files = Object.keys(zip.files).filter((k) => !zip.files[k]!.dir).sort();
    expect(files).toEqual([
      "README-LICENSE.txt",
      "desktop/KaveriHand-Bold.otf",
      "desktop/KaveriHand-Bold.ttf",
      "desktop/KaveriHand-Regular.otf",
      "desktop/KaveriHand-Regular.ttf",
      "web/KaveriHand-Bold.woff",
      "web/KaveriHand-Bold.woff2",
      "web/KaveriHand-Regular.woff",
      "web/KaveriHand-Regular.woff2",
      "web/webfont.css",
    ]);

    const readme = await zip.file("README-LICENSE.txt")!.async("string");
    expect(readme).toContain("KAVERI HAND");
    expect(readme).toContain("Version 1.001");
    expect(readme).toContain("TypeCraft Studio");
    expect(readme).toContain("1 glyph in total");
    expect(readme).toContain("Commercial Creative Market License.");
    expect(readme).toContain("https://creativemarket.com/licenses/fonts");
    expect(readme).toContain("KaveriHand-Regular.otf");
    expect(readme).toContain("KaveriHand-Bold.woff2");
    expect(readme).toContain("macOS:");
    expect(readme).toContain("Windows:");
    expect(readme).toContain("iPadOS");
    expect(readme).toContain("Websites:");

    const cssText = await zip.file("web/webfont.css")!.async("string");
    expect(cssText).toContain("./web/KaveriHand-Regular.woff2");
    expect(cssText).toContain("./web/KaveriHand-Bold.woff2");

    // Partial selection omits unchecked formats and lists only selected files in README-LICENSE.txt
    const webOnly = await buildFontPackZip(
      [{ id: "reg", label: "Regular (400)", project: regular }],
      { otf: false, ttf: false, woff2: true, woff: false, css: true },
      { full: true, allowWarnings: true },
    );
    const webZip = await JSZip.loadAsync(webOnly.bytes);
    const webFiles = Object.keys(webZip.files).filter((k) => !webZip.files[k]!.dir).sort();
    expect(webFiles).toEqual(["README-LICENSE.txt", "web/KaveriHand-Regular.woff2", "web/webfont.css"]);
    const webCss = await webZip.file("web/webfont.css")!.async("string");
    expect(webCss).not.toContain('format("woff")');
    const webReadme = await webZip.file("README-LICENSE.txt")!.async("string");
    expect(webReadme).not.toContain("/desktop/");
    expect(webReadme).toContain("KaveriHand-Regular.woff2");
    expect(webReadme).not.toContain("KaveriHand-Regular.woff ");
  });
});

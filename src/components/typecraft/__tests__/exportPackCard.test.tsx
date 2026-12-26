// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { ExportPackCard } from "../ExportPackCard";
import { DEFAULT_PARAMS } from "@/lib/typecraft/layout";
import { emptyProject, useProject } from "@/lib/typecraft/store";

vi.mock("@/lib/typecraft/library", () => ({
  listLibrary: vi.fn(async () => []),
  loadSnapshot: vi.fn(async () => null),
}));

describe("ExportPackCard UI", () => {
  it("renders all format checkboxes checked by default, shows single style, and toggles Select all", async () => {
    const base = emptyProject();
    useProject.getState().loadProject({
      ...base,
      projectId: "proj-1",
      meta: { ...base.meta, familyName: "TamizhTest", styleName: "Regular", weightClass: 400, designer: "Ada" },
      order: ["A"],
      glyphs: {
        A: {
          id: "A",
          name: "A",
          unicode: 0x41,
          templateCp: 0x41,
          isMark: false,
          source: null,
          traced: [{ start: [0, 0], segs: [{ t: "L", p: [300, 0] }, { t: "L", p: [300, 600] }, { t: "L", p: [0, 600] }, { t: "L", p: [0, 0] }] }],
          empty: false,
          params: DEFAULT_PARAMS,
        },
      },
    });

    const { getByLabelText, getByRole, getByText } = render(<ExportPackCard />);

    await waitFor(() => {
      expect(getByText("Export Pack / Family ZIP")).toBeTruthy();
    });

    for (const label of ["Include OTF", "Include TTF", "Include WOFF2", "Include WOFF", "Include webfont.css (with @font-face)"]) {
      expect(getByLabelText(label).getAttribute("data-state")).toBe("checked");
    }

    const memberCb = getByLabelText("Include family member Regular (400)");
    expect(memberCb.getAttribute("data-state")).toBe("checked");

    const zipBtn = getByRole("button", { name: "Download Combined ZIP" }) as HTMLButtonElement;
    expect(zipBtn.disabled).toBe(false);

    // Clear all disables ZIP button
    fireEvent.click(getByRole("button", { name: "Clear all" }));
    expect(memberCb.getAttribute("data-state")).toBe("unchecked");
    expect(zipBtn.disabled).toBe(true);

    // Select all re-enables ZIP button
    fireEvent.click(getByRole("button", { name: "Select all" }));
    expect(memberCb.getAttribute("data-state")).toBe("checked");
    expect(zipBtn.disabled).toBe(false);
  });
});

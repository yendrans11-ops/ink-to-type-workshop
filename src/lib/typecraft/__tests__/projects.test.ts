import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProject, normalizeProject, projectSnapshot, useProject } from "../store";
import { compileProject, preflightProject } from "../compile";
import { deleteSnapshot, listLibrary, loadSnapshot, mergeMyFonts, renameSnapshot, saveFontToLibrary } from "../library";

const mem = new Map<string, unknown>();
vi.mock("idb-keyval", () => ({
  get: vi.fn(async (k: string) => mem.get(k)),
  set: vi.fn(async (k: string, v: unknown) => { mem.set(k, v); }),
  del: vi.fn(async (k: string) => { mem.delete(k); }),
}));

describe("saved projects", () => {
  beforeEach(() => {
    mem.clear();
    useProject.getState().loadProject(emptyProject());
  });

  it("keeps a saved project's id and fills fields older saves lack", () => {
    const p = normalizeProject({ projectId: "abc", meta: { familyName: "Old Hand" } as never });
    expect(p.projectId).toBe("abc");
    expect(p.meta.familyName).toBe("Old Hand");
    expect(p.meta.weightClass).toBe(400);
    expect(p.syllableSpacing).toEqual({});
  });

  it("gives every new project its own id", () => {
    expect(emptyProject().projectId).not.toBe(emptyProject().projectId);
  });

  it("an empty project can't be downloaded from the gallery", () => {
    const p = projectSnapshot(emptyProject());
    expect(compileProject(p).drawnCount).toBe(0);
    expect(preflightProject(p).errors.length).toBeGreaterThan(0);
  });

  it("saves a named font, supports Save as copy, renames it, and deletes safely even when open", async () => {
    const saved = await saveFontToLibrary("My Tamil Script");
    expect(saved.meta.familyName).toBe("My Tamil Script");
    expect(useProject.getState().meta.familyName).toBe("My Tamil Script");

    const copy = await saveFontToLibrary("My Tamil Script V2", true);
    expect(copy.projectId).not.toBe(saved.projectId);
    expect(copy.meta.familyName).toBe("My Tamil Script V2");
    expect((await listLibrary()).map((e) => e.familyName).sort()).toEqual(["My Tamil Script", "My Tamil Script V2"]);

    await renameSnapshot(saved.projectId, "Tamil Ink Clean");
    expect((await loadSnapshot(saved.projectId))?.meta.familyName).toBe("Tamil Ink Clean");

    await renameSnapshot(copy.projectId, "Tamil Ink Bold");
    expect(useProject.getState().meta.familyName).toBe("Tamil Ink Bold");

    // Deleting the open project switches cleanly to the remaining project instead of throwing
    await deleteSnapshot(copy.projectId);
    expect(useProject.getState().projectId).toBe(saved.projectId);
    expect((await listLibrary()).map((e) => e.id)).toEqual([saved.projectId]);
  });

  it("merges cloud and local fonts without duplicating matching localId entries", () => {
    const merged = mergeMyFonts(
      [
        { id: "c1", localId: "p1", name: "Cloud Alpha", glyphCount: 12, updatedAt: "2026-11-29T10:00:00Z" },
        { id: "c2", localId: "p2", name: "Cloud Beta", glyphCount: 5, updatedAt: "2026-11-29T08:00:00Z" },
      ],
      [
        { id: "p1", familyName: "Local Alpha", styleName: "Regular", glyphCount: 10, updatedAt: 1000 },
        { id: "p3", familyName: "Local Only", styleName: "Regular", glyphCount: 3, updatedAt: Date.parse("2026-11-29T12:00:00Z") },
      ],
    );
    expect(merged.map((m) => m.localId)).toEqual(["p3", "p1", "p2"]);
    expect(merged.find((m) => m.localId === "p1")).toMatchObject({ cloudId: "c1", hasLocal: true, name: "Cloud Alpha", glyphCount: 12 });
    expect(merged.find((m) => m.localId === "p2")).toMatchObject({ cloudId: "c2", hasLocal: false });
    const p3 = merged.find((m) => m.localId === "p3");
    expect(p3).toMatchObject({ hasLocal: true });
    expect(p3?.cloudId).toBeUndefined();
  });
});

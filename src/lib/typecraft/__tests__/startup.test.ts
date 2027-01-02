import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("idb-keyval", () => ({ get: vi.fn(async () => null), set: vi.fn(async () => {}), del: vi.fn(async () => {}) }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("project startup", () => {
  it("imports safely when startup randomness is forbidden", async () => {
    vi.resetModules();
    const random = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("Disallowed operation called within global scope");
    });
    const { useProject } = await import("../store");
    expect(useProject.getState().projectId).toBe("");
    expect(useProject.getState().hydrated).toBe(false);
    expect(random).not.toHaveBeenCalled();
  });

  it("assigns a real id after hydration and keeps it on repeated completion", async () => {
    const { finishProjectHydration, useProject } = await import("../store");
    useProject.setState({ projectId: "", hydrated: false });
    finishProjectHydration();
    const id = useProject.getState().projectId;
    expect(id).not.toBe("");
    expect(useProject.getState().hydrated).toBe(true);
    finishProjectHydration();
    expect(useProject.getState().projectId).toBe(id);
  });

  it("restores saved projects without generating or replacing their ids", async () => {
    const { normalizeProject, finishProjectHydration, useProject } = await import("../store");
    const random = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("Existing projects should not need a random id");
    });
    useProject.getState().loadProject(normalizeProject({ projectId: "saved-font" }));
    finishProjectHydration();
    expect(useProject.getState().projectId).toBe("saved-font");
    expect(random).not.toHaveBeenCalled();
  });
});
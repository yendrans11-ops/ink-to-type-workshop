import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ getUser: vi.fn(), refreshSession: vi.fn(), upsert: vi.fn(), set: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  auth: { getUser: mocks.getUser, refreshSession: mocks.refreshSession },
  from: () => ({ upsert: mocks.upsert }),
} }));
vi.mock("idb-keyval", () => ({ get: vi.fn(async () => null), set: mocks.set, del: vi.fn() }));
import { saveToCloud } from "../cloud";
import { emptyProject, flushProjectWrite, useProject } from "../store";

describe("save reliability", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "A" } }, error: null });
    mocks.refreshSession.mockResolvedValue({ data: { session: { user: { id: "A" } } }, error: null });
    mocks.upsert.mockResolvedValue({ error: null, status: 200 });
    mocks.set.mockResolvedValue(undefined);
  });
  it("refreshes an expired session and saves under the original owner", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 401, message: "expired" } });
    await saveToCloud(emptyProject(), "A");
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1);
    expect(mocks.upsert.mock.calls[0]?.[0].user_id).toBe("A");
  });
  it("does not redirect a save to a different account after refresh", async () => {
    mocks.upsert.mockResolvedValueOnce({ error: { code: "PGRST303" }, status: 401 });
    mocks.refreshSession.mockResolvedValue({ data: { session: { user: { id: "B" } } }, error: null });
    await expect(saveToCloud(emptyProject(), "A")).rejects.toThrow("Sign in again");
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });
  it("keeps a failed device write available for retry", async () => {
    useProject.getState().setMeta({ familyName: "Keep my Tamil font" });
    mocks.set.mockRejectedValueOnce(new Error("storage temporarily unavailable"));
    await expect(flushProjectWrite()).rejects.toThrow("storage temporarily unavailable");
    await flushProjectWrite();
    expect(mocks.set).toHaveBeenCalledTimes(2);
    expect(mocks.set.mock.calls[1]?.[1].state.meta.familyName).toBe("Keep my Tamil font");
  });
});
// Saves and opens font projects in the signed-in user's account (font_projects table, owner-only access).
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { drawnGlyphCount, fromCloudData, toCloudData } from "./cloudData";
import type { ProjectData } from "./store";

export type CloudFont = { id: string; localId: string; name: string; glyphCount: number; updatedAt: string };

export async function listCloudFonts(): Promise<CloudFont[]> {
  const { data, error } = await supabase.from("font_projects").select("id, local_id, name, glyph_count, updated_at").order("updated_at", { ascending: false });
  if (error) throw error;
  return data.map((r) => ({ id: r.id, localId: r.local_id, name: r.name, glyphCount: r.glyph_count, updatedAt: r.updated_at }));
}

export async function saveToCloud(p: ProjectData, expectedUserId?: string): Promise<void> {
  let { data: u, error: authError } = await supabase.auth.getUser();
  // iPad sleep can leave a stale access token. Refresh once only on an auth failure.
  if (authError && authError.status === 401) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.error) throw new Error("Your device copy is safe. Sign in again to save to your account.");
    const verified = await supabase.auth.getUser();
    u = verified.data;
    authError = verified.error;
  }
  if (authError) throw new Error(`Couldn't reach your account: ${authError.message}`);
  if (!u.user) throw new Error("Sign in to save to your account");
  if (expectedUserId && u.user.id !== expectedUserId) throw new Error("The account changed. Save again from your current account.");
  const row = {
      user_id: u.user.id,
      local_id: p.projectId,
      name: p.meta.familyName.trim() || "Untitled font",
      data: toCloudData(p) as unknown as NonNullable<Json>,
      glyph_count: drawnGlyphCount(p),
    };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error, status } = await supabase.from("font_projects").upsert(row, { onConflict: "user_id,local_id" });
    if (!error) return;
    if (attempt === 0 && (status === 401 || error.code === "PGRST303")) {
      const refreshed = await supabase.auth.refreshSession();
      if (refreshed.error || refreshed.data.session?.user.id !== u.user.id) throw new Error("Sign in again to save to your account.");
      continue;
    }
    if (attempt === 0 && (status === 0 || status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      const verified = await supabase.auth.getUser();
      if (verified.data.user?.id !== u.user.id) throw new Error("The account changed. Save again from your current account.");
      continue;
    }
    throw new Error(status === 413 ? "This font is too large to sync. Your device copy is safe." : `Couldn't save to your account: ${error.message}`);
  }
}

export async function loadFromCloud(id: string): Promise<ProjectData> {
  const { data, error } = await supabase.from("font_projects").select("data").eq("id", id).single();
  if (error) throw error;
  return fromCloudData(data.data);
}

export async function renameCloudFont(id: string, name: string, expectedUserId?: string): Promise<{ name: string; localId: string }> {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) throw new Error("Enter a font name");
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) throw new Error("Sign in to rename saved fonts");
  if (expectedUserId && u.user.id !== expectedUserId) throw new Error("The account changed. Reload and try again.");

  const { data, error } = await supabase.from("font_projects").select("local_id, data").eq("id", id).single();
  if (error) throw error;

  const project = fromCloudData(data.data);
  const updated: ProjectData = { ...project, meta: { ...project.meta, familyName: trimmed } };
  const { error: updateErr } = await supabase
    .from("font_projects")
    .update({
      name: trimmed,
      data: toCloudData(updated) as unknown as NonNullable<Json>,
    })
    .eq("id", id);
  if (updateErr) throw updateErr;
  return { name: trimmed, localId: data.local_id };
}

export async function deleteCloudFont(id: string): Promise<void> {
  const { error } = await supabase.from("font_projects").delete().eq("id", id);
  if (error) throw error;
}

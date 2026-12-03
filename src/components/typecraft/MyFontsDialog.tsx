import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cloud, FolderOpen, HardDrive, Loader2, Pencil, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth/auth-context";
import { deleteCloudFont, listCloudFonts, loadFromCloud, renameCloudFont, saveToCloud } from "@/lib/typecraft/cloud";
import {
  deleteSnapshot,
  listLibrary,
  mergeMyFonts,
  openProjectData,
  renameSnapshot,
  saveCurrent,
  switchProject,
  type LibraryEntry,
  type MyFontItem,
} from "@/lib/typecraft/library";
import { projectSnapshot, useProject } from "@/lib/typecraft/store";

export function MyFontsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const currentId = useProject((s) => s.projectId);
  const currentFamily = useProject((s) => s.meta.familyName);
  const [localEntries, setLocalEntries] = useState<LibraryEntry[]>([]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const cloudFonts = useQuery({
    queryKey: ["cloud", "fonts", user?.id],
    queryFn: listCloudFonts,
    enabled: open && !!user,
  });

  const refreshLocal = useCallback(async () => {
    await saveCurrent();
    setLocalEntries(await listLibrary());
  }, []);

  useEffect(() => {
    if (!open) {
      setEditingKey(null);
      setConfirmDeleteKey(null);
      return;
    }
    void refreshLocal().catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't read saved fonts"));
  }, [open, currentId, currentFamily, refreshLocal]);

  const items = useMemo(
    () => mergeMyFonts(cloudFonts.data ?? [], localEntries),
    [cloudFonts.data, localEntries],
  );

  const saveCurrentNow = async () => {
    setBusyKey("save-current");
    try {
      await saveCurrent();
      if (user) {
        try { await saveToCloud(projectSnapshot(useProject.getState()), user.id); }
        catch (error) {
          await refreshLocal();
          toast.warning("Font saved on this device; account sync failed.", {
            description: error instanceof Error ? error.message : "Try saving again when connected.",
          });
          return;
        }
        void queryClient.invalidateQueries({ queryKey: ["cloud", "fonts", user.id] });
      }
      await refreshLocal();
      toast.success("Font saved to My fonts");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save current font");
    } finally {
      setBusyKey(null);
    }
  };

  const openItem = async (item: MyFontItem) => {
    if (item.localId === currentId) {
      onOpenChange(false);
      return;
    }
    setBusyKey(item.key);
    try {
      if (item.cloudId && !item.hasLocal) {
        await openProjectData(await loadFromCloud(item.cloudId));
      } else if (item.hasLocal) {
        await switchProject(item.localId);
      } else if (item.cloudId) {
        await openProjectData(await loadFromCloud(item.cloudId));
      }
      toast.success(`Opened "${item.name}"`);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open font");
    } finally {
      setBusyKey(null);
    }
  };

  const commitRename = async (item: MyFontItem) => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      toast.error("Enter a font name");
      return;
    }
    setBusyKey(item.key);
    try {
      if (item.cloudId) {
        await renameCloudFont(item.cloudId, trimmed, user?.id);
        void queryClient.invalidateQueries({ queryKey: ["cloud", "fonts", user?.id] });
      }
      if (item.hasLocal || item.localId === currentId) {
        await renameSnapshot(item.localId, trimmed);
      }
      await refreshLocal();
      setEditingKey(null);
      toast.success(`Renamed to "${trimmed}"`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't rename font");
    } finally {
      setBusyKey(null);
    }
  };

  const confirmDelete = async (item: MyFontItem) => {
    setBusyKey(item.key);
    try {
      if (item.cloudId) {
        await deleteCloudFont(item.cloudId);
        void queryClient.invalidateQueries({ queryKey: ["cloud", "fonts", user?.id] });
      }
      if (item.hasLocal || item.localId === currentId) {
        await deleteSnapshot(item.localId);
      }
      await refreshLocal();
      setConfirmDeleteKey(null);
      toast.success(`Deleted "${item.name}"`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete font");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] max-w-md flex-col overflow-hidden">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <div>
              <DialogTitle className="flex items-center gap-2 font-display text-3xl font-normal">
                <FolderOpen className="size-6 text-proof" /> My fonts
              </DialogTitle>
              <DialogDescription>Open, rename, or delete your saved fonts.</DialogDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-9 shrink-0"
              disabled={busyKey === "save-current"}
              onClick={() => void saveCurrentNow()}
            >
              {busyKey === "save-current" ? <Loader2 className="animate-spin" /> : <Save />}
              Save open
            </Button>
          </div>
        </DialogHeader>

        <div className="scrollbar-thin flex-1 min-h-0 overflow-y-auto overscroll-contain pr-1">
          {cloudFonts.isPending && !items.length ? (
            <p className="flex items-center gap-2 py-8 justify-center text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading your fonts…
            </p>
          ) : !items.length ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No saved fonts yet. Draw characters on the Grid or Draw page and save your font.
            </p>
          ) : (
            <ul className="space-y-2" aria-label="My fonts list">
              {items.map((item) => {
                const isEditing = editingKey === item.key;
                const isConfirmingDelete = confirmDeleteKey === item.key;
                const isBusy = busyKey === item.key;
                const isOpen = item.localId === currentId;

                return (
                  <li key={item.key} className="rounded-lg border bg-card p-2">
                    {isEditing ? (
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRename(item);
                        }}
                      >
                        <Input
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          maxLength={60}
                          aria-label={`Rename ${item.name}`}
                          className="h-9 flex-1"
                          autoFocus
                        />
                        <Button size="icon" type="submit" className="size-9 shrink-0" disabled={isBusy || !draftName.trim()} aria-label="Save font name">
                          {isBusy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                        </Button>
                        <Button
                          size="icon"
                          type="button"
                          variant="ghost"
                          className="size-9 shrink-0"
                          onClick={() => setEditingKey(null)}
                          aria-label="Cancel rename"
                        >
                          <X className="size-4" />
                        </Button>
                      </form>
                    ) : isConfirmingDelete ? (
                      <div className="flex items-center justify-between gap-2 px-1 py-0.5">
                        <span className="truncate text-xs font-medium text-destructive">Delete “{item.name}”?</span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-8 px-2.5 text-xs"
                            disabled={isBusy}
                            onClick={() => void confirmDelete(item)}
                          >
                            {isBusy ? <Loader2 className="size-3 animate-spin" /> : "Delete"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2 text-xs"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteKey(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={isBusy}
                          onClick={() => void openItem(item)}
                          className="h-auto min-h-11 min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1 text-left"
                        >
                          <span className="flex w-full items-center gap-1.5 text-sm font-medium">
                            <span className="truncate">{item.name}</span>
                            {isOpen && <span className="shrink-0 rounded bg-proof/10 px-1.5 py-0.5 font-mono text-[0.62rem] text-proof">open</span>}
                          </span>
                          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            {item.cloudId ? <Cloud className="size-3 shrink-0" /> : <HardDrive className="size-3 shrink-0" />}
                            <span>{item.glyphCount} glyphs</span>
                            {item.updatedAt > 0 && <span>· {new Date(item.updatedAt).toLocaleDateString()}</span>}
                          </span>
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          type="button"
                          className="size-9 shrink-0"
                          aria-label={`Rename ${item.name}`}
                          title="Rename font"
                          onClick={() => {
                            setConfirmDeleteKey(null);
                            setEditingKey(item.key);
                            setDraftName(item.name);
                          }}
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          type="button"
                          className="size-9 shrink-0 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${item.name}`}
                          title="Delete font"
                          onClick={() => {
                            setEditingKey(null);
                            setConfirmDeleteKey(item.key);
                          }}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

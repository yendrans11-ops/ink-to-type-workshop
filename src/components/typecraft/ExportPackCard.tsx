import { useEffect, useMemo, useState } from "react";
import { FolderArchive, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PreflightList } from "./PreflightPanel";
import { prepareDownload } from "@/lib/typecraft/download";
import { listLibrary, loadSnapshot, type LibraryEntry } from "@/lib/typecraft/library";
import { projectSnapshot, useProject, type ProjectData } from "@/lib/typecraft/store";
import { useFullExport } from "@/lib/typecraft/useFullExport";
import {
  buildFontPackZip,
  DEFAULT_EXPORT_PACK_FORMATS,
  type ExportPackFormats,
  type FamilyPackMember,
} from "@/lib/webfontExport";
import { downloadBlob } from "@/lib/typecraft/imageio";

type FamilyMemberOption = {
  id: string;
  label: string;
  weightClass: number;
  italic: boolean;
  isCurrent: boolean;
  project?: ProjectData;
};

const FORMAT_OPTIONS: { key: keyof ExportPackFormats; label: string }[] = [
  { key: "otf", label: "OTF" },
  { key: "ttf", label: "TTF" },
  { key: "woff2", label: "WOFF2" },
  { key: "woff", label: "WOFF" },
  { key: "css", label: "webfont.css (with @font-face)" },
];

export function ExportPackCard() {
  const state = useProject();
  const { full } = useFullExport();
  const currentProject = useMemo(() => projectSnapshot(state), [state]);
  const normalizedFamily = (currentProject.meta.familyName.trim() || "My Handwriting").toLowerCase();

  const [savedFamilyEntries, setSavedFamilyEntries] = useState<LibraryEntry[]>([]);
  const [formats, setFormats] = useState<ExportPackFormats>(DEFAULT_EXPORT_PACK_FORMATS);
  const [selectedIds, setSelectedIds] = useState<string[]>([currentProject.projectId]);
  const [busy, setBusy] = useState(false);
  const [warningIssues, setWarningIssues] = useState<ReturnType<typeof prepareDownload>["check"]["issues"] | null>(null);

  useEffect(() => {
    let active = true;
    listLibrary()
      .then((entries) => {
        if (!active) return;
        const matches = entries.filter(
          (e) =>
            e.id !== currentProject.projectId &&
            e.glyphCount > 0 &&
            (e.familyName.trim() || "My Handwriting").toLowerCase() === normalizedFamily,
        );
        setSavedFamilyEntries(matches);
        setSelectedIds([currentProject.projectId, ...matches.map((m) => m.id)]);
      })
      .catch(() => {
        if (active) {
          setSavedFamilyEntries([]);
          setSelectedIds([currentProject.projectId]);
        }
      });
    return () => {
      active = false;
    };
  }, [currentProject.projectId, normalizedFamily]);

  const members: FamilyMemberOption[] = useMemo(() => {
    const currentStyle = currentProject.meta.styleName.trim() || "Regular";
    const list: FamilyMemberOption[] = [
      {
        id: currentProject.projectId,
        label: `${currentStyle} (${currentProject.meta.weightClass})`,
        weightClass: currentProject.meta.weightClass,
        italic: currentProject.meta.italic,
        isCurrent: true,
        project: currentProject,
      },
    ];
    for (const entry of savedFamilyEntries) {
      const style = entry.styleName.trim() || "Regular";
      list.push({
        id: entry.id,
        label: style,
        weightClass: 400,
        italic: /italic/i.test(style),
        isCurrent: false,
      });
    }
    return list;
  }, [currentProject, savedFamilyEntries]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allMembersSelected = members.length > 0 && members.every((m) => selectedSet.has(m.id));
  const anyFormatSelected = Object.values(formats).some(Boolean);
  const anyMemberSelected = members.some((m) => selectedSet.has(m.id));

  const toggleAllMembers = () => {
    if (allMembersSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(members.map((m) => m.id));
    }
  };

  const toggleMember = (id: string, checked: boolean) => {
    setSelectedIds((prev) => (checked ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)));
  };

  const runZipExport = async (confirmed = false) => {
    setBusy(true);
    try {
      const chosen = members.filter((m) => selectedSet.has(m.id));
      const loadedMembers: FamilyPackMember[] = [];
      for (const m of chosen) {
        const proj = m.project ?? (await loadSnapshot(m.id));
        if (proj) {
          loadedMembers.push({ id: m.id, label: m.label, project: proj });
        }
      }
      if (!loadedMembers.length) {
        throw new Error("Could not load selected family member(s)");
      }

      const blockingErrors: string[] = [];
      const firstWarnings: ReturnType<typeof prepareDownload>["check"]["issues"] = [];
      for (const mem of loadedMembers) {
        const check = prepareDownload(mem.project, full).check;
        if (check.errors.length) {
          blockingErrors.push(`${mem.label}: ${check.errors.map((e) => e.title).join("; ")}`);
        } else if (check.warnings.length && !firstWarnings.length) {
          firstWarnings.push(...check.issues);
        }
      }
      if (blockingErrors.length) {
        throw new Error(blockingErrors.join(" · "));
      }
      if (firstWarnings.length && !confirmed) {
        setWarningIssues(firstWarnings);
        return;
      }

      const pack = await buildFontPackZip(loadedMembers, formats, { full, allowWarnings: true });
      const zipBuffer = pack.bytes.buffer.slice(
        pack.bytes.byteOffset,
        pack.bytes.byteOffset + pack.bytes.byteLength,
      ) as ArrayBuffer;
      downloadBlob(new Blob([zipBuffer], { type: "application/zip" }), pack.fileName);
      setWarningIssues(null);
      toast.success(`Downloaded ${pack.fileName} · ${pack.fileCount} files`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not build Combined Font Pack ZIP");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="space-y-4 rounded-lg border bg-card p-4" data-testid="export-pack-card">
        <div>
          <p className="font-mono text-[0.68rem] uppercase tracking-wider text-muted-foreground">Web &amp; Family Bundle</p>
          <h2 className="mt-0.5 font-display text-lg">Export Pack / Family ZIP</h2>
        </div>

        <div className="space-y-2">
          <p className="font-mono text-[0.68rem] uppercase tracking-wider text-muted-foreground">Formats to include</p>
          <div className="space-y-1.5">
            {FORMAT_OPTIONS.map((opt) => (
              <label key={opt.key} className="flex cursor-pointer items-center gap-2.5 text-sm">
                <Checkbox
                  checked={formats[opt.key]}
                  onCheckedChange={(v) => setFormats((prev) => ({ ...prev, [opt.key]: v === true }))}
                  aria-label={`Include ${opt.label}`}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="space-y-2 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="font-mono text-[0.68rem] uppercase tracking-wider text-muted-foreground">Font Family members</p>
            <button
              type="button"
              onClick={toggleAllMembers}
              className="text-xs font-medium text-primary hover:underline"
            >
              {allMembersSelected ? "Clear all" : "Select all"}
            </button>
          </div>
          <div className="space-y-1.5">
            {members.map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-2.5">
                  <Checkbox
                    checked={selectedSet.has(m.id)}
                    onCheckedChange={(v) => toggleMember(m.id, v === true)}
                    aria-label={`Include family member ${m.label}`}
                  />
                  <span>{m.label}</span>
                </span>
                {m.isCurrent && (
                  <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[0.65rem] text-muted-foreground">
                    Current
                  </span>
                )}
              </label>
            ))}
          </div>
        </div>

        <Button
          type="button"
          className="h-11 w-full gap-2"
          disabled={busy || !anyFormatSelected || !anyMemberSelected}
          onClick={() => void runZipExport(false)}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <FolderArchive className="size-4" />}
          <span>{busy ? "Building WOFF2 & ZIP…" : "Download Combined ZIP"}</span>
        </Button>
      </div>

      <Dialog open={!!warningIssues} onOpenChange={(open) => !open && setWarningIssues(null)}>
        <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display text-3xl font-normal">Download with warnings?</DialogTitle>
            <DialogDescription>Review the remaining warnings before building the combined font pack.</DialogDescription>
          </DialogHeader>
          {warningIssues && <PreflightList issues={warningIssues} onNavigate={() => setWarningIssues(null)} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setWarningIssues(null)}>Go back</Button>
            <Button disabled={busy} onClick={() => void runZipExport(true)}>
              Download Combined ZIP anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CopyPlus, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/auth/auth-context";
import { saveToCloud } from "@/lib/typecraft/cloud";
import { saveFontToLibrary } from "@/lib/typecraft/library";
import { useProject } from "@/lib/typecraft/store";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function SaveFontDialog({ open, onOpenChange }: Props) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const familyName = useProject((s) => s.meta.familyName);
  const [name, setName] = useState(familyName);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setName(familyName);
  }, [open, familyName]);

  const handleSave = async (asNewCopy: boolean) => {
    setBusy(true);
    try {
      const saved = await saveFontToLibrary(name, asNewCopy);
      if (user) {
        try { await saveToCloud(saved, user.id); }
        catch (error) {
          toast.warning(`Saved "${saved.meta.familyName}" on this device; account sync failed.`, {
            description: error instanceof Error ? error.message : "Try saving again when connected.",
          });
          onOpenChange(false);
          return;
        }
        void queryClient.invalidateQueries({ queryKey: ["cloud", "fonts", user.id] });
      }
      toast.success(
        user
          ? `${asNewCopy ? "Saved new copy" : "Saved"} "${saved.meta.familyName}" to your account & device`
          : `${asNewCopy ? "Saved new copy" : "Saved"} "${saved.meta.familyName}" on this device`,
      );
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save font");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-display text-3xl font-normal">Save font</DialogTitle>
          <DialogDescription>
            {user
              ? "Save this font under a name in My fonts and your account."
              : "Save this font under a name in My fonts on this device."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave(false);
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="save-font-name">Font name</Label>
            <Input
              id="save-font-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              placeholder="My Handwriting"
              className="h-11"
              autoFocus
            />
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <Button type="submit" className="h-11 w-full" disabled={busy || !name.trim()}>
              {busy ? <Loader2 className="animate-spin" /> : <Save />}
              Save font
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full"
              disabled={busy || !name.trim()}
              onClick={() => void handleSave(true)}
            >
              <CopyPlus /> Save as new copy
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

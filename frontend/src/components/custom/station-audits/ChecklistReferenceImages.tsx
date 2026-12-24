import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImagePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cdnService } from "@/api/cdn/cdn.service";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function ChecklistReferenceImages({ images, canEdit, onSave }: {
  images: string[];
  canEdit: boolean;
  onSave: (images: string[]) => Promise<boolean | undefined>;
}) {
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const index = viewIndex === null ? null : Math.min(viewIndex, images.length - 1);
  const selected = index === null ? undefined : images[index];

  function imageUrl(filename: string) {
    return `/cdn/download/${encodeURIComponent(filename)}`;
  }

  async function upload(input: HTMLInputElement, replaceIndex?: number) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!canEdit || busy || !files.length) return;
    if (files.some((file) => !file.type.startsWith("image/"))) {
      toast.error("Choose image files.");
      return;
    }

    setBusy(true);
    try {
      const filenames = await Promise.all(files.map(async (file) => {
        const form = new FormData();
        form.append("file", file);
        return (await cdnService.uploadAuditPhoto(form)).filename;
      }));
      const next = replaceIndex === undefined
        ? [...images, ...filenames]
        : images.map((image, position) => position === replaceIndex ? filenames[0] : image);
      await onSave(next);
    } catch {
      toast.error("Unable to upload the reference images. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function removeImage(position: number) {
    setBusy(true);
    try {
      const saved = await onSave(images.filter((_, imageIndex) => imageIndex !== position));
      if (saved && images.length === 1) setViewIndex(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border bg-slate-50/70 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Reference images</h3>
        {canEdit && <>
          <input ref={addInput} type="file" accept="image/*" multiple hidden onChange={(event) => void upload(event.currentTarget)} />
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => addInput.current?.click()}>
            <ImagePlus className="size-4" /> {busy ? "Saving…" : "Add images"}
          </Button>
        </>}
      </div>
      {images.length > 0 ? (
        <div className="mt-3 grid grid-cols-5 gap-2">
          {images.map((image, position) => (
            <button key={`${image}-${position}`} type="button" className="aspect-square overflow-hidden rounded-md border" aria-label={`View reference image ${position + 1}`} onClick={() => setViewIndex(position)}>
              <img src={imageUrl(image)} alt="" className="size-full object-cover" loading="lazy" />
            </button>
          ))}
        </div>
      ) : <p className="mt-2 text-sm text-slate-600">No reference images attached.</p>}
      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !busy) setViewIndex(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          {selected && index !== null && <>
            <DialogHeader>
              <DialogTitle>Reference image</DialogTitle>
              <DialogDescription>{index + 1} of {images.length}</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="Previous image" disabled={busy || index === 0} onClick={() => setViewIndex(index - 1)}><ChevronLeft /></Button>
              <img src={imageUrl(selected)} alt={`Reference image ${index + 1}`} className="max-h-[55vh] min-w-0 flex-1 object-contain" />
              <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="Next image" disabled={busy || index === images.length - 1} onClick={() => setViewIndex(index + 1)}><ChevronRight /></Button>
            </div>
            {canEdit && <DialogFooter>
              <input ref={replaceInput} type="file" accept="image/*" hidden onChange={(event) => void upload(event.currentTarget, index)} />
              <Button type="button" variant="outline" disabled={busy} onClick={() => replaceInput.current?.click()}>Replace image</Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void removeImage(index)}><Trash2 className="size-4" /> Remove image</Button>
            </DialogFooter>}
          </>}
        </DialogContent>
      </Dialog>
    </div>
  );
}

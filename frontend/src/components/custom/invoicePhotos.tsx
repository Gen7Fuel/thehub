import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, ChevronLeft, ChevronRight, CircleCheck, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { invoiceUploadService, type InvoicePage, type InvoicePhotoMode, type InvoicePhotoCheck } from "@/api/invoice-upload/invoice-upload.service";

type Capture = {
  file: File;
  preview: string;
  replaceIndex: number | null;
  result?: InvoicePhotoCheck;
  error?: string;
  uploadError?: string;
};

type Props = {
  mode: InvoicePhotoMode;
  invoiceImages: InvoicePage[];
  setInvoiceImages: (pages: InvoicePage[]) => void;
  isSubmitting: boolean;
};

const dialogLayout = "max-h-[90dvh] w-full max-w-[calc(100%-1.5rem)] gap-0 overflow-y-auto rounded-2xl border-slate-200 bg-white p-0 shadow-xl sm:max-w-3xl";
const previewFrame = "flex items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 p-2";

export function InvoicePhotos({ mode, invoiceImages, setInvoiceImages, isSubmitting }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [currentCapture, setCurrentCapture] = useState<Capture | null>(null);
  const [isKeeping, setIsKeeping] = useState(false);
  const replacementIndex = useRef<number | null>(null);
  const captureRequest = useRef<AbortController | null>(null);
  const photoUrls = useRef(new Set<string>());
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);

  useEffect(() => {
    const previews = photoUrls.current;
    return () => {
      captureRequest.current?.abort();
      previews.forEach((url) => URL.revokeObjectURL(url));
      previews.clear();
    };
  }, []);

  const openNativeCamera = (index: number | null = null) => {
    replacementIndex.current = index;
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const releasePreview = (url: string) => {
    if (photoUrls.current.delete(url)) URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    captureRequest.current?.abort();
    if (currentCapture) releasePreview(currentCapture.preview);
    const controller = new AbortController();
    captureRequest.current = controller;
    const preview = URL.createObjectURL(file);
    photoUrls.current.add(preview);
    const capture = { file, preview, replaceIndex: replacementIndex.current };
    setGalleryIndex(null);
    setCurrentCapture(capture);

    try {
      const result = await invoiceUploadService.checkPhoto(file, controller.signal, mode);
      if (!controller.signal.aborted) setCurrentCapture({ ...capture, result });
    } catch (error) {
      if (!controller.signal.aborted) {
        setCurrentCapture({ ...capture, error: error instanceof Error ? error.message : "Could not check this photo." });
      }
    }
  };

  const discardCapture = () => {
    captureRequest.current?.abort();
    if (currentCapture) releasePreview(currentCapture.preview);
    setCurrentCapture(null);
  };

  const saveImage = async () => {
    const result = currentCapture?.result;
    const signal = captureRequest.current?.signal;
    if (!currentCapture || !signal || isKeeping || !result || result.quality === "retake") return;

    setIsKeeping(true);
    setCurrentCapture({ ...currentCapture, uploadError: undefined });
    try {
      const { uploadId } = await invoiceUploadService.keepPhoto(currentCapture.file, result.checkToken, signal, mode);
      if (signal.aborted) return;
      const photo = {
        preview: currentCapture.preview,
        uploadId,
      };
      const index = currentCapture.replaceIndex;
      if (index === null) {
        setInvoiceImages([...invoiceImages, photo]);
      } else {
        releasePreview(invoiceImages[index].preview);
        setInvoiceImages(invoiceImages.map((image, i) => i === index ? photo : image));
      }
      setCurrentCapture(null);
    } catch (error) {
      if (!signal.aborted) {
        setCurrentCapture({
          ...currentCapture,
          uploadError: error instanceof Error ? error.message : "Could not queue this photo.",
        });
      }
    } finally {
      if (!signal.aborted) setIsKeeping(false);
    }
  };

  const handleRemoveImage = (idx: number) => {
    releasePreview(invoiceImages[idx].preview);
    const updated = invoiceImages.filter((_, i) => i !== idx);
    setInvoiceImages(updated);
    if (updated.length === 0) setGalleryIndex(null);
    else if (galleryIndex !== null && galleryIndex >= updated.length)
      setGalleryIndex(updated.length - 1);
  };

  return (
    <>
      <input
        type="file"
        accept="image/*"
        capture="environment"
        ref={fileInputRef}
        onChange={handleFileChange}
        className="hidden"
      />
      <div className="space-y-4">
        <h2 className="text-base font-bold text-slate-800">
          Invoice Documentation
        </h2>

        <Button
          onClick={() => openNativeCamera()}
          disabled={isSubmitting}
          variant="outline"
          className="w-full h-36 border-2 border-dashed border-slate-300 hover:border-indigo-500 hover:bg-slate-50 transition-colors flex flex-col gap-2 rounded-xl"
        >
          <Camera className="h-7 w-7 text-slate-400" />
          <span className="text-sm font-medium text-slate-600">
            Tap to Scan/Capture Invoice Page
          </span>
        </Button>

        {/* Captured Array Grid Reel */}
        {invoiceImages.length > 0 && (
          <div className="space-y-3 pt-2">
            <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Captured Pages ({invoiceImages.length})
            </h3>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-4">
              {invoiceImages.map((img, idx) => (
                <div
                  key={idx}
                  className="relative aspect-[3/4] group border border-slate-200 rounded-xl p-1 bg-white shadow-sm"
                >
                  <img
                    src={img.preview}
                    alt={`Page snapshot count entry ${idx + 1}`}
                    className="w-full h-full object-cover rounded-lg cursor-pointer transition-transform active:scale-95"
                    onClick={() => !isSubmitting && setGalleryIndex(idx)}
                  />
                  <Button
                    variant="destructive"
                    size="icon"
                    className="absolute -top-2 -right-2 h-6 w-6 rounded-full shadow-md border border-white"
                    onClick={() => handleRemoveImage(idx)}
                    disabled={isSubmitting}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <Dialog open={currentCapture !== null} onOpenChange={(open) => !open && !isKeeping && discardCapture()}>
        <DialogContent className={dialogLayout} aria-describedby={undefined}>
          <DialogHeader className="border-b border-slate-100 px-5 py-4 pr-12 text-left">
            <DialogTitle className="text-lg font-semibold text-slate-900">Review invoice photo</DialogTitle>
          </DialogHeader>
          {currentCapture && (
            <div className="space-y-3 p-4 sm:p-5">
              <div className={previewFrame}>
                <img src={currentCapture.preview} alt="Invoice photo preview" className="max-h-[62dvh] w-full object-contain" />
              </div>
              <div className="space-y-3">
                <div aria-live="polite" className="space-y-3 text-sm">
                  {currentCapture.error ? (
                    <p className="text-red-700">{currentCapture.error}</p>
                  ) : !currentCapture.result ? (
                    <p className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-slate-700">
                      <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin" /> Checking photo…
                    </p>
                  ) : currentCapture.result.quality === "retake" ? (
                    <div className="flex gap-2.5 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <p className="font-semibold">Retake required</p>
                        <p>Hold the camera steady and try again.</p>
                      </div>
                    </div>
                  ) : currentCapture.result.quality === "warning" ? (
                    <div className="flex gap-2.5 rounded-lg bg-amber-50 px-3 py-2 text-amber-950">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <p className="font-semibold">Photo may be blurry</p>
                        <p>Make sure the invoice items, quantities, and amounts are clearly visible. Retake the photo if needed.</p>
                      </div>
                    </div>
                  ) : (
                    <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 font-medium text-emerald-900">
                      <CircleCheck aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-700" />
                      Photo looks good
                    </p>
                  )}
                  {currentCapture.uploadError && (
                    <p className="mt-2 text-red-700">{currentCapture.uploadError}</p>
                  )}
                </div>
                <div className={currentCapture.result && currentCapture.result.quality !== "retake" ? "grid grid-cols-2 gap-2" : "grid"}>
                  <Button className="h-11 rounded-lg" variant="outline" disabled={isKeeping} onClick={() => openNativeCamera(currentCapture.replaceIndex)}>
                    Retake
                  </Button>
                  {currentCapture.result && currentCapture.result.quality !== "retake" && (
                    <Button className="h-11 whitespace-normal rounded-lg bg-indigo-600 px-2 leading-tight text-white hover:bg-indigo-700" disabled={isKeeping} onClick={saveImage}>
                      {isKeeping ? "Sending photo…" : currentCapture.result.quality === "warning" ? "Use this image" : "Keep Photo"}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Interactive Gallery Lightbox Modal */}
      <Dialog
        open={galleryIndex !== null}
        onOpenChange={() => setGalleryIndex(null)}
      >
        <DialogContent className={dialogLayout} aria-describedby={undefined}>
          <DialogHeader className="border-b border-slate-100 px-5 py-4 pr-12 text-left">
            <DialogTitle className="text-lg font-semibold text-slate-900">Invoice photos</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 p-4 sm:p-5">
            <div className={previewFrame}>
              {galleryIndex !== null && (
                <img
                  src={invoiceImages[galleryIndex]?.preview}
                  alt={`Invoice page ${galleryIndex + 1}`}
                  className="max-h-[52dvh] w-full object-contain"
                />
              )}
            </div>

            {invoiceImages.length > 1 && (
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                <Button
                  onClick={() =>
                    setGalleryIndex((prev) =>
                      prev !== null
                        ? (prev - 1 + invoiceImages.length) %
                          invoiceImages.length
                        : null,
                    )
                  }
                  variant="outline"
                  className="h-10 rounded-lg"
                >
                  <ChevronLeft className="h-4 w-4 mr-1" /> Prev
                </Button>
                <span className="px-2 text-center text-sm font-medium tabular-nums text-slate-600" aria-live="polite">
                  Page {galleryIndex !== null ? galleryIndex + 1 : 0} of{" "}
                  {invoiceImages.length}
                </span>
                <Button
                  onClick={() =>
                    setGalleryIndex((prev) =>
                      prev !== null ? (prev + 1) % invoiceImages.length : null,
                    )
                  }
                  variant="outline"
                  className="h-10 rounded-lg"
                >
                  Next <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-4">
              <Button
                variant="outline"
                className="h-11 rounded-lg px-2"
                onClick={() => galleryIndex !== null && openNativeCamera(galleryIndex)}
              >
                Retake
              </Button>
              <Button
                variant="outline"
                className="h-11 rounded-lg px-2 text-red-700 hover:bg-red-50 hover:text-red-800"
                onClick={() =>
                  galleryIndex !== null && handleRemoveImage(galleryIndex)
                }
              >
                Delete
              </Button>
              <Button
                className="h-11 rounded-lg bg-indigo-600 px-2 text-white hover:bg-indigo-700"
                onClick={() => setGalleryIndex(null)}
              >
                Done
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

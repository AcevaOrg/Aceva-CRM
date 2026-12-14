"use client";
/** Choosing the part of a picture that becomes the profile photo: drag it, zoom it, then Done. */
import * as React from "react";
import { toast } from "sonner";
import { Check, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cropPhoto, cropRect, dragCrop, MAX_ZOOM, startCrop, zoomCrop, type Crop, type Size } from "../photo-crop";

interface Props {
  busy: boolean;
  onCancel: () => void;
  onDone: (photo: Blob) => void;
}

/** Open while there is a chosen file. Stays open while uploading, and after a failed upload so it can be tried again. */
export function PhotoCropDialog({ file, busy, onCancel, onDone }: Props & { file: File | null }) {
  return (
    <Dialog open={!!file} onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Crop photo</DialogTitle>
          <DialogDescription>Drag the picture to place it and zoom to get closer. The circle is what others will see.</DialogDescription>
        </DialogHeader>
        {file && <Cropper file={file} busy={busy} onCancel={onCancel} onDone={onDone} />}
      </DialogContent>
    </Dialog>
  );
}

function Cropper({ file, busy, onCancel, onDone }: Props & { file: File }) {
  const [size, setSize] = React.useState<Size | null>(null);
  const [crop, setCrop] = React.useState<Crop | null>(null);
  const [unreadable, setUnreadable] = React.useState(false);
  const imageRef = React.useRef<HTMLImageElement>(null);
  const windowRef = React.useRef<HTMLDivElement>(null);
  const dragFrom = React.useRef<{ x: number; y: number } | null>(null);

  React.useEffect(() => {
    const url = URL.createObjectURL(file);
    if (imageRef.current) imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const zoomBy = React.useCallback((factor: number) => setCrop((c) => c && size && zoomCrop(size, c, c.zoom * factor)), [size]);
  const moveBy = (dx: number, dy: number, view: number) => setCrop((c) => c && size && dragCrop(size, c, dx, dy, view));

  // The wheel zooms. Added by hand because React's own wheel listener cannot stop the page scrolling.
  React.useEffect(() => {
    const element = windowRef.current;
    if (!element) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const view = e.currentTarget.clientWidth;
    const step: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };
    if (step[e.key]) moveBy(step[e.key][0], step[e.key][1], view);
    else if (e.key === "+" || e.key === "=") zoomBy(1.1);
    else if (e.key === "-") zoomBy(1 / 1.1);
    else return;
    e.preventDefault();
  };

  const done = async () => {
    if (!imageRef.current || !crop) return;
    try {
      onDone(await cropPhoto(imageRef.current, crop));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The picture could not be cropped.");
    }
  };

  const rect = size && crop ? cropRect(size, crop) : null;
  const percent = (value: number) => `${value * 100}%`;

  return (
    <>
      <div
        ref={windowRef}
        tabIndex={0}
        role="group"
        aria-label="Photo position: arrow keys move it, plus and minus zoom"
        data-testid="crop-window"
        className="relative mx-auto aspect-square w-full max-w-[280px] cursor-grab touch-none select-none overflow-hidden rounded-xl bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragFrom.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const from = dragFrom.current;
          if (!from) return;
          dragFrom.current = { x: e.clientX, y: e.clientY };
          moveBy(e.clientX - from.x, e.clientY - from.y, e.currentTarget.clientWidth);
        }}
        onPointerUp={() => (dragFrom.current = null)}
        onPointerCancel={() => (dragFrom.current = null)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture still on this computer, shown from a local blob */}
        <img
          ref={imageRef}
          alt=""
          draggable={false}
          className="pointer-events-none absolute max-w-none"
          style={rect && size ? { width: percent(size.width / rect.side), left: percent(-rect.sx / rect.side), top: percent(-rect.sy / rect.side) } : { opacity: 0 }}
          onLoad={(e) => {
            const loaded = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight };
            setSize(loaded);
            setCrop(startCrop(loaded));
          }}
          onError={() => setUnreadable(true)}
        />
        {unreadable ? (
          <p className="absolute inset-0 grid place-content-center p-6 text-center text-[13px] text-muted-foreground" role="alert">
            This file could not be opened as a picture. Choose a JPEG or PNG.
          </p>
        ) : (
          // Darkens what falls outside the circle.
          <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full border-2 border-white/90 shadow-[0_0_0_200px_rgba(0,0,0,0.5)]" />
        )}
      </div>

      <div className="flex items-center gap-2 text-muted-foreground">
        <ZoomOut className="size-4 shrink-0" aria-hidden />
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={crop?.zoom ?? 1}
          disabled={!size}
          aria-label="Zoom"
          className="w-full accent-primary"
          onChange={(e) => {
            const zoom = Number(e.target.value);
            setCrop((c) => c && size && zoomCrop(size, c, zoom));
          }}
        />
        <ZoomIn className="size-4 shrink-0" aria-hidden />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void done()} disabled={!rect || unreadable} loading={busy}>
          <Check /> Done
        </Button>
      </DialogFooter>
    </>
  );
}

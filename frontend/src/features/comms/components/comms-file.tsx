"use client";
import * as React from "react";
import { toast } from "sonner";
import { Download, Loader2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileCard } from "@/components/shared/timeline";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { liveCommsApi } from "../live-api";
import { isViewableImage } from "../logic";
import type { CommsAttachment } from "../types";

const LIVE = isLive("m14");

/** A shared image, shown in the chat with a Download button. The picture is loaded once and saved from that same copy. */
function ImageViewer({ file, image, onClose }: { file: { fileName: string; sizeBytes: number }; image: { blob: Blob; url: string }; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="xl" className="gap-3">
        <DialogHeader className="pr-8">
          <DialogTitle className="truncate">{file.fileName}</DialogTitle>
          <DialogDescription>{formatBytes(file.sizeBytes)}</DialogDescription>
        </DialogHeader>
        <div className="grid place-content-center rounded-lg bg-muted/60 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- a private file loaded through the API, not a static asset */}
          <img src={image.url} alt={file.fileName} className="max-h-[70dvh] max-w-full rounded object-contain" />
        </div>
        <div className="flex justify-end">
          <Button onClick={() => liveCommsApi.saveBlob(image.blob, file.fileName)}>
            <Download /> Download
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A shared file. Live: it opens through the API (access checked every time, audited) and only once ClamAV has passed it;
 * while it is being checked it says so, and a blocked file (malware found) can never be opened. A shared image opens in
 * the chat, with a Download button; other files are downloaded.
 */
export function CommsFile({ file, className }: { file: Pick<CommsAttachment, "id" | "fileName" | "sizeBytes" | "mimeType"> & { scan?: CommsAttachment["scan"]; discarded?: boolean }; className?: string }) {
  const [busy, setBusy] = React.useState(false);
  // An opened image: the picture and a page-only link to it, released when the viewer closes or the message leaves the screen.
  const [image, setImage] = React.useState<{ blob: Blob; url: string } | null>(null);
  const imageUrl = React.useRef<string | null>(null);
  React.useEffect(() => () => {
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
  }, []);
  const closeImage = () => {
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    imageUrl.current = null;
    setImage(null);
  };
  const scan = file.scan ?? "clean";
  const open = async () => {
    if (!LIVE) return void toast("Opening a private link (demo)", { description: "Links expire in minutes and every download is permission-checked." });
    if (file.discarded) return void toast("This file was never sent", { description: "Files that are not sent within a day are removed." });
    if (scan === "scanning") return void toast("This file is still being checked for viruses", { description: "It can be opened as soon as the check passes." });
    if (scan === "blocked") return void toast.error("This file was blocked", { description: "Malware was found in it, so it was removed and can never be opened." });
    setBusy(true);
    try {
      if (isViewableImage(file.fileName, file.mimeType)) {
        const blob = await liveCommsApi.fileBlob(file.id);
        // The server marks downloads as attachments; the page shows the picture with its real type.
        const url = URL.createObjectURL(new Blob([blob], { type: file.mimeType }));
        if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
        imageUrl.current = url;
        setImage({ blob, url });
      }
      else await liveCommsApi.downloadFile(file.id, file.fileName);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't open the file.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cn("grid gap-0.5", className)} data-scan={scan}>
      <FileCard file={file} onOpen={open} className={cn(scan === "blocked" && "border-danger/40 opacity-70")} />
      {scan === "scanning" && (
        <span className="inline-flex items-center gap-1 px-1 text-[11.5px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> Checking for viruses…
        </span>
      )}
      {scan === "blocked" && (
        <span className="inline-flex items-center gap-1 px-1 text-[11.5px] font-medium text-danger">
          <ShieldAlert className="size-3" /> Blocked: malware found
        </span>
      )}
      {busy && <span className="px-1 text-[11.5px] text-muted-foreground">Opening…</span>}
      {image && <ImageViewer file={file} image={image} onClose={closeImage} />}
    </div>
  );
}

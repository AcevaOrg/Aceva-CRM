"use client";
import { toast } from "sonner";
import { Loader2, ShieldAlert } from "lucide-react";
import { viewFile } from "@/components/shared/file-viewer";
import { FileCard } from "@/components/shared/timeline";
import { isLive } from "@/lib/api/http";
import { cn } from "@/lib/utils";
import { liveCommsApi } from "../live-api";
import type { CommsAttachment } from "../types";

const LIVE = isLive("m14");

/**
 * A shared file. Live: it opens through the API (access checked every time, audited) and only once ClamAV has passed it;
 * while it is being checked it says so, and a blocked file (malware found) can never be opened. It opens in the file
 * viewer, which shows it and has the Download button.
 */
export function CommsFile({ file, className }: { file: Pick<CommsAttachment, "id" | "fileName" | "sizeBytes" | "mimeType"> & { scan?: CommsAttachment["scan"]; discarded?: boolean }; className?: string }) {
  const scan = file.scan ?? "clean";
  const open = () => {
    if (!LIVE) return void toast("Opening a private link (demo)", { description: "Links expire in minutes and every download is permission-checked." });
    if (file.discarded) return void toast("This file was never sent", { description: "Files that are not sent within a day are removed." });
    if (scan === "scanning") return void toast("This file is still being checked for viruses", { description: "It can be opened as soon as the check passes." });
    if (scan === "blocked") return void toast.error("This file was blocked", { description: "Malware was found in it, so it was removed and can never be opened." });
    viewFile({ fileName: file.fileName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, load: () => liveCommsApi.fileBlob(file.id) });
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
    </div>
  );
}

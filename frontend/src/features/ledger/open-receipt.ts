import { toast } from "sonner";
import { viewFile } from "@/components/shared/file-viewer";
import { http, isLive } from "@/lib/api/http";
import type { Attachment } from "@/types";

/** Shows a bill's or a journal entry's receipt (live: GET /receipts/:id, permission-checked and logged). */
export function openReceipt(receipt: Attachment): void {
  if (!isLive("m9")) return void toast("This is demo data, so there is no file to open.");
  viewFile({ fileName: receipt.fileName, mimeType: receipt.mimeType, sizeBytes: receipt.sizeBytes, load: () => http.blob(`/receipts/${receipt.id}`) });
}

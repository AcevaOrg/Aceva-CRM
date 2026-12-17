/**
 * What an attachment can be, wherever one is added (tasks, personal files, finance records; the chat has its own list in
 * features/comms/logic.ts). The server checks again, by the file's content.
 */

export const ATTACHMENT_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "docx", "xlsx", "xls", "csv", "zip"];
/** Receipts and invoices: the same, without Word. */
export const RECEIPT_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "xlsx", "xls", "csv", "zip"];
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** For a file input's `accept`. */
export const acceptOf = (extensions: string[]): string => extensions.map((e) => `.${e}`).join(",");
export const ATTACHMENT_ACCEPT = acceptOf(ATTACHMENT_EXTENSIONS);
export const RECEIPT_ACCEPT = acceptOf(RECEIPT_EXTENSIONS);

/** A sentence when the file is not acceptable, otherwise null. */
export function attachmentProblem(file: { name: string; size: number }, extensions: string[] = ATTACHMENT_EXTENSIONS): string | null {
  const ext = /\.([^./\\]*)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (!extensions.includes(ext)) {
    const word = extensions.includes("docx") ? " Word (.docx)," : "";
    return `Only PDF, PNG, JPEG,${word} Excel (.xlsx, .xls, .csv) and ZIP files can be attached.`;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) return "A file can be at most 10 MB.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

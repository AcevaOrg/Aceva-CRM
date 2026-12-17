"use client";
/**
 * Every attachment is shown before it is downloaded (messages, meetings, tasks, finance records, personal files):
 *
 *   viewFile({ fileName, mimeType, sizeBytes, load: () => http.blob("/…/download") });
 *
 * The dialog shows the picture, the PDF, or what is inside an Excel, CSV, Word or ZIP file, and has the Download button.
 * Nothing is saved to the computer until that button is pressed. <FileViewerHost/> is mounted once in the AppShell.
 */
import * as React from "react";
import { create } from "zustand";
import { Download, FileQuestion, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api/mock";
import { extensionOf, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_ENTRIES, PREVIEW_MAX_ROWS, previewKind, readPreview, safeViewType, type Preview, type PreviewSheet } from "@/lib/file-preview";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ViewableFile {
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  /** Fetches the bytes. Live: through the API, which checks permission every time and records it. */
  load: () => Promise<Blob>;
}

const useViewerStore = create<{ file: ViewableFile | null; opened: number; open: (file: ViewableFile) => void; close: () => void }>((set) => ({
  file: null,
  opened: 0,
  open: (file) => set((s) => ({ file, opened: s.opened + 1 })),
  close: () => set({ file: null }),
}));

/** Opens a file in the viewer. */
export const viewFile = (file: ViewableFile): void => useViewerStore.getState().open(file);

export function FileViewerHost() {
  const { file, opened, close } = useViewerStore();
  return file ? <FileViewer key={opened} file={file} onClose={close} /> : null;
}

function saveToComputer(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a); // some browsers only honour the click when the link is in the page
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

type State =
  | { status: "loading" }
  | { status: "failed"; message: string }
  /** `url` for a picture or a PDF, `preview` for what was read out of the file, `note` when there is neither. */
  | { status: "ready"; blob: Blob; url?: string; preview?: Preview; note?: string };

const NO_PREVIEW = "There is no preview for this kind of file. Download it to open it on your computer.";

function FileViewer({ file, onClose }: { file: ViewableFile; onClose: () => void }) {
  const kind = previewKind(file.fileName, file.mimeType);
  const [state, setState] = React.useState<State>({ status: "loading" });
  // One fetch for each opening, also when React runs the effect twice.
  const fetching = React.useRef<Promise<Blob> | null>(null);

  React.useEffect(() => {
    let gone = false;
    let url: string | undefined;
    (async () => {
      let blob: Blob;
      try {
        blob = await (fetching.current ??= file.load());
      } catch (e) {
        if (!gone) setState({ status: "failed", message: e instanceof ApiError ? e.message : "Couldn't open the file." });
        return;
      }
      if (gone) return;
      const type = safeViewType(kind, file.mimeType ?? "");
      if (type) {
        // Downloads arrive marked "save me"; the link for viewing carries the picture or PDF type and nothing else.
        url = URL.createObjectURL(new Blob([blob], { type }));
        setState({ status: "ready", blob, url });
        return;
      }
      if (kind === "csv" || kind === "xlsx" || kind === "docx" || kind === "zip") {
        try {
          const preview = await readPreview(kind, new Uint8Array(await blob.arrayBuffer()));
          if (!gone) setState({ status: "ready", blob, preview });
        } catch (e) {
          if (!gone) setState({ status: "ready", blob, note: e instanceof Error && e.message ? e.message : NO_PREVIEW });
        }
        return;
      }
      setState({ status: "ready", blob, note: extensionOf(file.fileName) === "xls" ? "Older Excel (.xls) files can't be previewed here. Download it to open it in Excel." : NO_PREVIEW });
    })();
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, kind]);

  const size = file.sizeBytes ?? (state.status === "ready" ? state.blob.size : undefined);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="xl" className="grid-cols-[minmax(0,1fr)] gap-3">
        <DialogHeader>
          <DialogTitle className="truncate" title={file.fileName}>
            {file.fileName}
          </DialogTitle>
          <DialogDescription>
            {extensionOf(file.fileName).toUpperCase() || "FILE"}
            {size !== undefined && ` · ${formatBytes(size)}`}
          </DialogDescription>
        </DialogHeader>
        <div data-testid="file-preview" data-state={state.status} className="max-h-[62dvh] min-h-40 overflow-auto rounded-lg border border-border bg-muted/40">
          {state.status === "loading" && (
            <p className="flex min-h-40 items-center justify-center gap-2 text-[13px] text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" /> Opening…
            </p>
          )}
          {state.status === "failed" && <Message text={state.message} />}
          {state.status === "ready" && <Body fileName={file.fileName} kind={kind} state={state} />}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button type="button" disabled={state.status !== "ready"} onClick={() => state.status === "ready" && saveToComputer(state.blob, file.fileName)}>
            <Download /> Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Message({ text }: { text: string }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
      <FileQuestion className="size-6 text-muted-foreground" />
      <p className="max-w-md text-[13px] text-muted-foreground">{text}</p>
    </div>
  );
}

function Body({ fileName, kind, state }: { fileName: string; kind: string; state: Extract<State, { status: "ready" }> }) {
  if (state.url && kind === "image") {
    // eslint-disable-next-line @next/next/no-img-element -- a private file loaded through the API, not a static asset
    return <img src={state.url} alt={fileName} className="mx-auto max-h-[60dvh] max-w-full object-contain p-2" />;
  }
  if (state.url) {
    // A browser set to download PDFs (most phones) would save it at once: say so and leave it to the button.
    if (typeof navigator !== "undefined" && navigator.pdfViewerEnabled === false) return <Message text="This browser can't show a PDF here. Download it to read it." />;
    // The browser's own PDF bar is hidden: its save button would use a random name. The Download button below is the one.
    return <iframe src={`${state.url}#toolbar=0&navpanes=0`} title={fileName} className="block h-[60dvh] w-full bg-card" />;
  }
  const preview = state.preview;
  if (!preview) return <Message text={state.note ?? NO_PREVIEW} />;
  if (preview.kind === "sheets") return <Sheets sheets={preview.sheets} />;
  if (preview.kind === "archive") {
    return (
      <div className="p-3 text-[13px]">
        <p className="mb-2 text-[12px] text-muted-foreground">
          {preview.total === 1 ? "1 file" : `${preview.total} files`} inside{preview.total > PREVIEW_MAX_ENTRIES ? ` (the first ${PREVIEW_MAX_ENTRIES} are listed)` : ""}. Download the ZIP to open them.
        </p>
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {preview.files.map((f, i) => (
            <li key={i} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
              <span className="min-w-0 break-all">{f.name}</span>
              <span className="shrink-0 text-[11.5px] text-muted-foreground">{formatBytes(f.size)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="grid gap-2 bg-card p-4 text-[13px]">
      <p className="text-[12px] text-muted-foreground">Text only: pictures and page layout are not shown.</p>
      {preview.blocks.map((block, i) =>
        block.type === "table" ? (
          <Grid key={i} rows={block.rows} />
        ) : (
          <p key={i} className={cn("min-h-4 whitespace-pre-wrap break-words", block.heading && "text-[15px] font-semibold")}>
            {block.text}
          </p>
        ),
      )}
      {preview.truncated && <p className="text-[12px] text-muted-foreground">The preview stops here. Download the file to read the rest.</p>}
    </div>
  );
}

function Sheets({ sheets }: { sheets: PreviewSheet[] }) {
  const [shown, setShown] = React.useState(0);
  const sheet = sheets[shown] ?? sheets[0];
  return (
    <div className="grid gap-2 p-2">
      {sheets.length > 1 && (
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Sheets">
          {sheets.map((s, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === shown}
              onClick={() => setShown(i)}
              className={cn("rounded-md px-2.5 py-1 text-[12px]", i === shown ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted")}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      {sheet.rows.length ? <Grid rows={sheet.rows} /> : <Message text="This sheet is empty." />}
      {sheet.truncated && (
        <p className="text-[12px] text-muted-foreground">
          Only the first {PREVIEW_MAX_ROWS} rows and {PREVIEW_MAX_COLUMNS} columns are shown. Download the file to see everything.
        </p>
      )}
    </div>
  );
}

/** Rows of text as a plain table. */
function Grid({ rows }: { rows: string[][] }) {
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  return (
    <div className="overflow-x-auto">
      <table className="border-collapse bg-card text-[12.5px]">
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {Array.from({ length: width }, (_, j) => (
                <td key={j} className="h-6 max-w-72 whitespace-pre-wrap break-words border border-border px-2 py-1 align-top">
                  {row[j] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

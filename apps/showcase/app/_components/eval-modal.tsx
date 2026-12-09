"use client";

import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { track } from "@vercel/analytics";
import { Download, FileCode, X } from "lucide-react";
import { useState } from "react";
import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { errorMessage } from "../_lib/api";
import { useExportEvalQuery } from "../_lib/queries";
import { Badge, Button, ErrorNote, Spinner } from "./ui";

export function EvalModal({ sessionId, onClose }: { readonly sessionId: string | null; readonly onClose: () => void }) {
  // Keep the last session's eval on screen while the dialog animates out.
  const [shownSession, setShownSession] = useState(sessionId);
  if (sessionId !== null && sessionId !== shownSession) setShownSession(sessionId);

  const evalQuery = useExportEvalQuery(sessionId);
  const result = evalQuery.data && evalQuery.data.sessionId === shownSession ? evalQuery.data : null;
  const lineCount = result ? result.code.split("\n").length : 0;

  function download() {
    if (!result) return;
    const blob = new Blob([result.code], { type: "text/typescript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.filename.endsWith(".eval.ts") ? result.filename : `${result.filename.replace(/\.ts$/, "")}.eval.ts`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    track("eval_exported", { action: "download", stubs: result.stubCount });
  }

  return (
    <Dialog
      open={sessionId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogBackdrop className="bg-black/70 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <DialogContent
        initialFocus="content"
        className="m-auto flex max-h-[88vh] w-[min(56rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-hairline-strong bg-surface text-ink shadow-2xl shadow-black outline-none transition-[opacity,translate,scale] duration-200 data-starting-style:translate-y-2 data-starting-style:scale-[0.985] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline px-5 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <FileCode className="mt-0.5 size-4 text-ink-muted" />
            <div className="min-w-0">
              <DialogTitle className="text-sm font-semibold tracking-tight">Generate eve eval</DialogTitle>
              <DialogDescription className="mt-0.5 truncate font-mono text-[11px] text-ink-faint">
                {result ? `evals/${result.filename}` : (shownSession ?? "")}
              </DialogDescription>
            </div>
          </div>
          <DialogClose
            aria-label="Close"
            className="rounded p-1 text-ink-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <X className="size-4" />
          </DialogClose>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-5">
          {evalQuery.isPending && sessionId !== null ? (
            <div className="flex items-center justify-center gap-2 py-16 font-mono text-xs text-ink-faint">
              <Spinner /> Generating eval from trace…
            </div>
          ) : null}
          {evalQuery.error ? (
            <ErrorNote message={errorMessage(evalQuery.error)} onRetry={() => void evalQuery.refetch()} />
          ) : null}
          {result ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge className="border-brand/40 text-sky-300">{result.filename}</Badge>
                <Badge>{lineCount} lines</Badge>
                <Badge className="border-emerald-500/40 text-emerald-300">
                  {result.stubCount} tool stub{result.stubCount === 1 ? "" : "s"}
                </Badge>
                {evalQuery.isFetching ? <Spinner /> : null}
              </div>
              <CodeBlock code={result.code} language="typescript" showLineNumbers className="max-h-[56vh] bg-canvas">
                <CodeBlockCopyButton
                  onCopy={() => track("eval_exported", { action: "copy", stubs: result.stubCount })}
                  className="bg-surface/80 backdrop-blur"
                />
              </CodeBlock>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-hairline bg-canvas/60 px-5 py-3">
          <span className="font-mono text-[10px] text-ink-faint">
            Drop into <span className="text-ink-muted">evals/</span> and run <span className="text-ink-muted">eve eval</span>
          </span>
          <Button variant="primary" disabled={!result} icon={<Download className="size-3.5" />} onClick={download}>
            Download .eval.ts
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

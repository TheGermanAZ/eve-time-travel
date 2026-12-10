"use client";

import { track } from "@vercel/analytics";
import { Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { errorMessage } from "../_lib/api";
import { useExportEvalQuery } from "../_lib/queries";
import { Badge, Button, ErrorNote, Spinner } from "./ui";

function evalFilename(filename: string): string {
  return filename.endsWith(".eval.ts") ? filename : `${filename.replace(/\.ts$/, "")}.eval.ts`;
}

/**
 * The notebook's Eval export panel: the generated `eve eval` for a trace, with copy and download.
 * The query only runs while this panel is mounted (its tab is selected).
 */
export function EvalExport({ sessionId }: { readonly sessionId: string }) {
  const evalQuery = useExportEvalQuery(sessionId);
  const result = evalQuery.data && evalQuery.data.sessionId === sessionId ? evalQuery.data : null;
  const [note, setNote] = useState<{ readonly text: string; readonly tone: "ok" | "bad" } | null>(null);
  const [fallback, setFallback] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const noteTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  function say(text: string, tone: "ok" | "bad") {
    setNote({ text, tone });
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 4000);
  }

  async function copy() {
    if (!result) return;
    const name = evalFilename(result.filename);
    setFallback(false);
    try {
      await navigator.clipboard.writeText(result.code);
      say(`Copied ${name}.`, "ok");
      track("eval_exported", { action: "copy", stubs: result.stubCount });
    } catch {
      // Clipboard blocked: show the source selected so the person can copy it by hand.
      setFallback(true);
      requestAnimationFrame(() => {
        fallbackRef.current?.focus();
        fallbackRef.current?.select();
      });
      say("Clipboard is blocked here. The source is selected below: press Ctrl+C or Cmd+C.", "bad");
    }
  }

  function download() {
    if (!result) return;
    const name = evalFilename(result.filename);
    try {
      const blob = new Blob([result.code], { type: "text/typescript;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(`Downloaded ${name}.`, "ok");
      track("eval_exported", { action: "download", stubs: result.stubCount });
    } catch {
      say("Download was blocked. Use Copy code instead.", "bad");
    }
  }

  return (
    <div>
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold">Pin this run as a regression test</h3>
          <p className="mt-0.5 max-w-[70ch] text-[13.5px] text-ink-muted">
            Writes <code className="font-mono">evals/{result ? evalFilename(result.filename) : "…"}</code>. Run{" "}
            <code className="font-mono">eve eval</code> and CI replays the trace and checks the outcome.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!result} icon={<Copy className="size-3.5" aria-hidden />} onClick={() => void copy()}>
            Copy code
          </Button>
          <Button variant="secondary" disabled={!result} icon={<Download className="size-3.5" aria-hidden />} onClick={download}>
            Download .eval.ts
          </Button>
        </div>
      </div>

      {evalQuery.isPending ? (
        <div className="flex items-center justify-center gap-2 py-12 font-mono text-[13px] text-ink-muted">
          <Spinner /> Generating the eval from this trace…
        </div>
      ) : null}
      {evalQuery.error ? <ErrorNote message={errorMessage(evalQuery.error)} onRetry={() => void evalQuery.refetch()} /> : null}

      {result ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge className="border-teal/50 text-teal">{result.filename}</Badge>
            <Badge>{result.code.split("\n").length} lines</Badge>
            <Badge className="border-olive/50 text-olive">
              {result.stubCount} tool stub{result.stubCount === 1 ? "" : "s"}
            </Badge>
            {evalQuery.isFetching ? <Spinner /> : null}
          </div>
          <CodeBlock
            code={result.code}
            language="typescript"
            showLineNumbers
            className="max-h-[56vh] border-hair bg-stage"
            tabIndex={0}
            aria-label={`${result.filename} source`}
          />
        </div>
      ) : null}

      <p role="status" className={note?.tone === "bad" ? "mt-2 text-[12.5px] text-ruby" : "mt-2 text-[12.5px] text-teal"}>
        {note?.text ?? ""}
      </p>
      {fallback && result ? (
        <textarea
          ref={fallbackRef}
          readOnly
          value={result.code}
          aria-label="Eval source, select all and copy"
          className="mt-2 min-h-32 w-full rounded-lg border border-rule bg-white p-2 font-mono text-[12px] text-ink"
        />
      ) : null}
    </div>
  );
}

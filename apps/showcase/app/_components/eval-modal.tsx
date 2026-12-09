"use client";

import type { ExportEvalResponse } from "eve-time-travel/contracts";
import { Check, Copy, Download, FileCode } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { errorMessage, exportEval } from "../_lib/api";
import { highlightTs } from "../_lib/highlight";
import { Badge, Button, ErrorNote, Modal, Spinner } from "./ui";

export function EvalModal({ sessionId, onClose }: { readonly sessionId: string | null; readonly onClose: () => void }) {
  const [result, setResult] = useState<ExportEvalResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (!sessionId) return;
      setLoading(true);
      setError(null);
      exportEval(sessionId, signal)
        .then(setResult)
        .catch((err: unknown) => {
          if (!signal?.aborted) setError(errorMessage(err));
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        });
    },
    [sessionId],
  );

  useEffect(() => {
    setResult(null);
    setCopied(false);
    if (!sessionId) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [sessionId, load]);

  const tokens = useMemo(() => (result ? highlightTs(result.code) : []), [result]);
  const lineCount = useMemo(() => (result ? result.code.split("\n").length : 0), [result]);

  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.code);
    } catch {
      // Clipboard API unavailable (insecure context): fall back to a hidden textarea.
      const area = document.createElement("textarea");
      area.value = result.code;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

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
  }

  return (
    <Modal
      open={sessionId !== null}
      onClose={onClose}
      width="max-w-4xl"
      icon={<FileCode className="size-4" />}
      title="Generate eve eval"
      subtitle={result ? `evals/${result.filename}` : sessionId ?? undefined}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[10px] text-ink-faint">
            Drop into <span className="text-ink-muted">evals/</span> and run <span className="text-ink-muted">eve eval</span>
          </span>
          <div className="flex gap-2">
            <Button
              disabled={!result}
              icon={copied ? <Check className="size-3.5 text-emerald-300" /> : <Copy className="size-3.5" />}
              onClick={() => void copy()}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
            <Button variant="primary" disabled={!result} icon={<Download className="size-3.5" />} onClick={download}>
              Download .eval.ts
            </Button>
          </div>
        </div>
      }
    >
      <div className="p-5">
        {loading && !result ? (
          <div className="flex items-center justify-center gap-2 py-16 font-mono text-xs text-ink-faint">
            <Spinner /> Generating eval from trace…
          </div>
        ) : null}
        {error ? <ErrorNote message={error} onRetry={() => load()} /> : null}
        {result ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge className="border-accent/40 text-sky-300">{result.filename}</Badge>
              <Badge>{lineCount} lines</Badge>
              <Badge className="border-emerald-500/40 text-emerald-300">
                {result.stubCount} tool stub{result.stubCount === 1 ? "" : "s"}
              </Badge>
            </div>
            <pre className="max-h-[56vh] overflow-auto rounded-md border border-hairline bg-canvas p-4 font-mono text-[12px] leading-[1.6]">
              <code>
                {tokens.map((token, index) =>
                  token.kind === "plain" ? (
                    token.text
                  ) : (
                    <span key={index} className={`tok-${token.kind}`}>
                      {token.text}
                    </span>
                  ),
                )}
              </code>
            </pre>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

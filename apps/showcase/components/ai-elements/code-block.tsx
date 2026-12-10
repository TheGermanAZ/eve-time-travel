"use client";

import { code as codePlugin } from "@streamdown/code";
import { CheckIcon, CopyIcon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  type HTMLAttributes,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Shiki languages Streamdown's code plugin can load, without depending on shiki directly. */
export type CodeBlockLanguage = Parameters<typeof codePlugin.highlight>[0]["language"];
type HighlightResult = NonNullable<ReturnType<typeof codePlugin.highlight>>;
type Token = HighlightResult["tokens"][number][number];

const THEMES: Parameters<typeof codePlugin.highlight>[0]["themes"] = ["github-light", "github-dark"];

type CodeBlockContextType = { code: string };

const CodeBlockContext = createContext<CodeBlockContextType>({ code: "" });

export type CodeBlockProps = HTMLAttributes<HTMLDivElement> & {
  code: string;
  language: CodeBlockLanguage;
  showLineNumbers?: boolean;
};

/** Highlights with the same cached Shiki highlighter Streamdown uses; plain text shows until it loads. */
function useHighlightedTokens(code: string, language: CodeBlockLanguage): HighlightResult | null {
  const [result, setResult] = useState<HighlightResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    const sync = codePlugin.highlight({ code, language, themes: THEMES }, (async) => {
      if (!cancelled) setResult(async);
    });
    setResult(sync);
    return () => {
      cancelled = true;
    };
  }, [code, language]);
  return result;
}

/** The light theme's color: the page is the daylight instrument palette. */
function tokenStyle(token: Token): CSSProperties {
  const light = token.htmlStyle?.["--shiki-light"];
  return { color: light ?? token.color };
}

export const CodeBlock = ({ code, language, showLineNumbers = false, className, children, ...props }: CodeBlockProps) => {
  const highlighted = useHighlightedTokens(code, language);
  const lines = highlighted?.tokens ?? code.split("\n").map((line) => [{ content: line, offset: 0 } as Token]);

  return (
    <CodeBlockContext.Provider value={{ code }}>
      <div
        className={cn(
          "group relative flex w-full flex-col overflow-hidden rounded-md border bg-background text-foreground",
          className,
        )}
        data-language={language}
        {...props}
      >
        <pre className="m-0 min-h-0 flex-1 overflow-auto p-4 font-mono text-[12px] leading-[1.6]">
          <code>
            {lines.map((line, lineIndex) => (
              <span key={lineIndex} className="block min-h-[1.6em]">
                {showLineNumbers ? (
                  <span className="mr-4 inline-block w-8 select-none text-right text-muted-foreground">
                    {lineIndex + 1}
                  </span>
                ) : null}
                {line.map((token, tokenIndex) => (
                  <span key={tokenIndex} style={highlighted ? tokenStyle(token) : undefined}>
                    {token.content}
                  </span>
                ))}
              </span>
            ))}
          </code>
        </pre>
        {children ? <div className="absolute top-2 right-2 flex items-center gap-2">{children}</div> : null}
      </div>
    </CodeBlockContext.Provider>
  );
};

export type CodeBlockCopyButtonProps = ComponentProps<typeof Button> & {
  onCopy?: () => void;
  onError?: (error: Error) => void;
  timeout?: number;
};

export const CodeBlockCopyButton = ({
  onCopy,
  onError,
  timeout = 2000,
  children,
  className,
  ...props
}: CodeBlockCopyButtonProps) => {
  const [isCopied, setIsCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const { code } = useContext(CodeBlockContext);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copyToClipboard = async () => {
    if (typeof window === "undefined" || !navigator?.clipboard?.writeText) {
      onError?.(new Error("Clipboard API not available"));
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setIsCopied(true);
      onCopy?.();
      timer.current = window.setTimeout(() => setIsCopied(false), timeout);
    } catch (error) {
      onError?.(error as Error);
    }
  };

  const Icon = isCopied ? CheckIcon : CopyIcon;

  return (
    <Button
      aria-label={isCopied ? "Copied" : "Copy code"}
      className={cn("shrink-0", className)}
      onClick={() => void copyToClipboard()}
      size="icon-sm"
      variant="ghost"
      {...props}
    >
      {children ?? <Icon size={14} />}
    </Button>
  );
};

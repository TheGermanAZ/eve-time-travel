export interface Token {
  readonly kind: "keyword" | "string" | "comment" | "number" | "type" | "fn" | "punct" | "plain";
  readonly text: string;
}

const KEYWORDS = new Set([
  "import",
  "from",
  "export",
  "default",
  "const",
  "let",
  "var",
  "function",
  "async",
  "await",
  "return",
  "if",
  "else",
  "for",
  "of",
  "in",
  "new",
  "type",
  "interface",
  "as",
  "true",
  "false",
  "null",
  "undefined",
  "satisfies",
  "readonly",
  "typeof",
  "throw",
  "try",
  "catch",
]);

// Order matters: comments and strings must win over everything else.
const PATTERN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d[\d_.]*\b)|([A-Za-z_$][\w$]*)|([{}()[\];,.:=<>+\-*/?!&|]+)|(\s+)|([\s\S])/g;

/** A small, dependency-free TypeScript tokenizer for read-only code previews. */
export function highlightTs(source: string): readonly Token[] {
  const tokens: Token[] = [];
  for (const match of source.matchAll(PATTERN)) {
    const [text, comment, str, num, ident, punct] = match;
    if (comment) tokens.push({ kind: "comment", text });
    else if (str) tokens.push({ kind: "string", text });
    else if (num) tokens.push({ kind: "number", text });
    else if (ident) {
      const next = source[(match.index ?? 0) + text.length];
      if (KEYWORDS.has(ident)) tokens.push({ kind: "keyword", text });
      else if (next === "(") tokens.push({ kind: "fn", text });
      else if (/^[A-Z]/.test(ident)) tokens.push({ kind: "type", text });
      else tokens.push({ kind: "plain", text });
    } else if (punct) tokens.push({ kind: "punct", text });
    else tokens.push({ kind: "plain", text });
  }
  return tokens;
}

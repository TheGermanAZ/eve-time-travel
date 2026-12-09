export interface DiffChunk {
  readonly op: "same" | "add" | "del";
  readonly text: string;
}

const MAX_TOKENS = 1500;

/**
 * Word-level LCS diff. Tokens keep their trailing whitespace so the chunks join back into the
 * original strings. Inputs past MAX_TOKENS fall back to a whole-string replace to bound the
 * O(n·m) table.
 */
export function wordDiff(base: string, fork: string): readonly DiffChunk[] {
  if (base === fork) return base ? [{ op: "same", text: base }] : [];
  const a = base.match(/\S+\s*|\s+/g) ?? [];
  const b = fork.match(/\S+\s*|\s+/g) ?? [];
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return [
      ...(base ? [{ op: "del" as const, text: base }] : []),
      ...(fork ? [{ op: "add" as const, text: fork }] : []),
    ];
  }

  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const out: DiffChunk[] = [];
  const push = (op: DiffChunk["op"], text: string) => {
    const last = out.at(-1);
    if (last && last.op === op) out[out.length - 1] = { op, text: last.text + text };
    else out.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push("same", a[i]!);
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      push("del", a[i]!);
      i++;
    } else {
      push("add", b[j]!);
      j++;
    }
  }
  while (i < n) push("del", a[i++]!);
  while (j < m) push("add", b[j++]!);
  return out;
}

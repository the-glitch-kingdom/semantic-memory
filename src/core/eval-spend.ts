// standalone (no imports): scripts/compare-release.mjs loads it from dist/core/eval-spend.js
const percentile = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : 0);

/**
 * Context cost of a tool response, as the agent receives it. One fixed ratio, so a delta between two releases is comparable
 * (it is an estimate, not a tokenizer: JSON with paths runs nearer 3 characters a token). Never change it without re-measuring every baseline.
 */
export const CHARS_PER_TOKEN = 4;
export const estimateTokens = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

interface Dist { p50: number; p95: number; max: number; total: number }
export interface ToolSpend {
  calls: number;
  /** Calls that returned a non-empty result list (or, for graph_statistics, an object). */
  answered: number;
  chars: Dist;
  tokens: Dist;
  /** Estimated tokens per answered call. */
  tokensPerAnswered: number;
}
export type Spend = Record<string, ToolSpend>;

const dist = (xs: number[]): Dist => ({ p50: percentile(xs, 0.5), p95: percentile(xs, 0.95), max: Math.max(0, ...xs), total: xs.reduce((a, b) => a + b, 0) });

/** The response text of every settled tool call of a run (a retried "Indexing in progress" or stale reply is not counted: the run scores the answer). */
export class SpendLog {
  private readonly by = new Map<string, { chars: number[]; answered: number }>();
  add(tool: string, text: string, answered: boolean): void {
    const e = this.by.get(tool) ?? { chars: [], answered: 0 };
    e.chars.push(text.length);
    if (answered) e.answered++;
    this.by.set(tool, e);
  }
  report(): Spend {
    return Object.fromEntries([...this.by].sort(([a], [b]) => a.localeCompare(b)).map(([tool, e]) => {
      const chars = dist(e.chars), tokens = dist(e.chars.map(estimateTokens));
      return [tool, { calls: e.chars.length, answered: e.answered, chars, tokens, tokensPerAnswered: e.answered ? +(tokens.total / e.answered).toFixed(1) : 0 }];
    }));
  }
}

export function formatSpend(s: Spend): string[] {
  const rows = Object.entries(s).map(([t, v]) => [t, v.calls, v.answered, v.tokens.p50, v.tokens.p95, v.tokens.max, v.tokens.total, v.tokensPerAnswered, v.chars.total].map(String));
  const head = ["tool", "calls", "answered", "tok p50", "tok p95", "tok max", "tok total", "tok/answered", "chars total"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) => "  " + r.map((x, i) => (i ? x.padStart(w[i]) : x.padEnd(w[i]))).join("  ");
  return [`token spend per tool (estimate: ${CHARS_PER_TOKEN} characters a token)`, line(head), ...rows.map(line)];
}

/** Absolute noise floor in tokens: a 3-token reply growing to 4 is not a 33% regression. */
const FLOOR = 5;

/** Fails a tool whose p50 or p95 grew by more than `tol` (and by more than FLOOR tokens). A baseline from before the section only prints the table. */
export function checkSpend(base: Spend | undefined, now: Spend, tol = 0.1): { ok: boolean; lines: string[] } {
  const lines = formatSpend(now);
  if (!base) return { ok: true, lines: [...lines, "tokens: not in the baseline (run eval --baseline to record them), not checked"] };
  let ok = true;
  for (const [tool, n] of Object.entries(now)) {
    const b = base[tool];
    if (!b) { lines.push(`tokens ${tool}: not in the baseline`); continue; }
    for (const k of ["p50", "p95"] as const) {
      const bad = n.tokens[k] > b.tokens[k] * (1 + tol) && n.tokens[k] - b.tokens[k] > FLOOR;
      if (bad) { ok = false; lines.push(`tokens ${tool} ${k}: ${b.tokens[k]} -> ${n.tokens[k]} FAIL (> +${Math.round(tol * 100)}%)`); }
    }
  }
  if (ok) lines.push(`tokens: no tool's p50 or p95 rose by more than ${Math.round(tol * 100)}%`);
  return { ok, lines };
}

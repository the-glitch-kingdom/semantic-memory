/**
 * Turn a failed tool call (error text + command) into a search query for the fact that explains it
 * (v1.6). Error text is noisy — paths, ids, timestamps, hex, stack frames — and fact titles are prose,
 * so the raw text matches poorly. Keep what identifies the trap: the error lines, the error class,
 * the exit code, and the program/subcommand that was run. Pure.
 */

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const NOISE: [RegExp, string | ((match: string) => string)][] = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " "], // uuid
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?\b/g, " "], // timestamp
  [/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, " "], // clock time
  [/\b(?:0x)?[0-9a-f]{7,}\b/gi, " "], // hashes, addresses
  [/\bhttps?:\/\/([^/\s:]+)\S*/g, " $1 "], // URL → host
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, " "], // IPv4[:port]
  [/(?:~|\.{1,2})?(?:\/[\w.@+-]+){2,}\/?/g, (m) => ` ${m.replace(/\/$/, "").split("/").pop()} `], // path → basename
  [/\[REDACTED\]/g, " "],
  [/\b\d{5,}\b/g, " "], // long numbers (pids, ports, sizes)
];

const SIGNAL = /error|exception|fail|denied|not found|no such|cannot|can't|invalid|refused|timed? ?out|fatal|unable|missing|unknown|unexpected|forbidden|unauthori[sz]ed|conflict|exit code|exited|traceback|panic|abort|killed|not allowed|permission/i;

function clean(text: string): string {
  let out = text.replace(ANSI, "");
  for (const [re, rep] of NOISE) out = typeof rep === "string" ? out.replace(re, rep) : out.replace(re, rep);
  // tidy what the removals leave: "config.yaml : x" → "config.yaml: x", "( , )" → ""
  return out.replace(/[ \t]+/g, " ").replace(/ ([:,;.)\]])/g, "$1").replace(/\(\s*[,\s]*\)/g, "").trim();
}

/** Error lines worth searching on: the ones that say what went wrong, deduped, capped. */
export function errorSignal(error: string, maxChars = 400): string {
  const lines = clean(error)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 2 && !/^\s*at\s/.test(l) && !/^File ".*", line \d+/.test(l)); // stack frames
  const signal = lines.filter((l) => SIGNAL.test(l));
  const picked = [...new Set(signal.length > 0 ? signal : lines.slice(0, 3))];
  let out = "";
  for (const l of picked) {
    if (out.length + l.length > maxChars) break;
    out += (out ? "\n" : "") + l;
  }
  return out || (picked[0] ?? "").slice(0, maxChars);
}

/** Program + first subcommand of each segment of a shell command: `cd x && git push -f` → `git push`. */
export function commandVerbs(command: string): string {
  const verbs: string[] = [];
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const words = segment
      .trim()
      .split(/\s+/)
      .filter((w) => w && !/^\w+=/.test(w)); // drop env assignments
    if (words.length === 0) continue;
    const prog = words[0].split("/").pop()!;
    if (["cd", "echo", "true", "sleep", "export", "set", "source", "."].includes(prog)) continue;
    // up to two following plain words or short flags: `git push origin`, `pkill -f`, `python3 -m pytest`
    const args: string[] = [];
    for (const w of words.slice(1)) {
      if (!/^(-[A-Za-z]|[a-z][\w:-]{0,29})$/i.test(w)) break;
      args.push(w);
      if (args.length === 2) break;
    }
    verbs.push([prog, ...args].join(" "));
  }
  return [...new Set(verbs)].slice(0, 4).join(", ");
}

export function failureQuery(error: string, command: string): string {
  const verbs = commandVerbs(command ?? "");
  const signal = errorSignal(error ?? "");
  return [verbs, signal].filter(Boolean).join(": ");
}

// --- v1.37: the shared-phrase gate (#125). On labelled failures, a fact that repeats a run of words from the error was right
// 14 of 15 times on dev, against 22 right of 293 for the score floor alone (facts that existed at the time of the failure).
const PHRASE_STOP = new Set("the a an of to in on for is are was be and or not no it this that with at by from as but if then than into exit code error".split(" "));

/** Words for phrase matching: lowercased, with paths, hashes and numbers removed. */
export function phraseWords(text: string): string[] {
  const t = text.toLowerCase().replace(/(?:\/[\w.@-]+)+/g, " ").replace(/\b[0-9a-f]{7,}\b/g, " ").replace(/\d+/g, " ");
  return t.match(/[a-z][a-z0-9_.-]+/g) ?? [];
}

/** A fact file's text for the gate: its body plus its `symptoms:` lines (the rest of the frontmatter is metadata). */
export function factPhraseText(file: string): string {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(file);
  if (!m) return file;
  const block = /^symptoms:[ \t]*\n((?:[ \t]+-.*\n?)+)/m.exec(m[1]);
  return `${m[2]}\n${block ? block[1] : ""}`;
}

/**
 * The first run of `n` words from the error's first lines (stack frames skipped) that `text` also contains, with at least two
 * words that are not stopwords; null when there is none. A shared run means the fact names this failure, not just its topic.
 */
export function sharedErrorPhrase(error: string, text: string, n = 5): string | null {
  const lines = error.split("\n").filter((l) => l.trim() && !/^\s*(?:at\s|File ")/.test(l)).slice(0, 12).join(" ");
  const ew = phraseWords(lines);
  if (ew.length < n) return null;
  const hay = ` ${phraseWords(text).join(" ")} `;
  for (let i = 0; i + n <= ew.length; i++) {
    const g = ew.slice(i, i + n);
    if (g.filter((w) => !PHRASE_STOP.has(w)).length < 2) continue;
    if (hay.includes(` ${g.join(" ")} `)) return g.join(" ");
  }
  return null;
}

const SHELL_NOISE = new Set(["cd", "echo", "true", "sleep", "export", "set", "source", "."]);

/** Programs a shell command runs (the first word of each segment, env assignments skipped). */
export function commandPrograms(command: string): string[] {
  const out: string[] = [];
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const w = segment.trim().split(/\s+/).filter((x) => x && !/^\w+=/.test(x));
    const p = w[0]?.split("/").pop()?.toLowerCase();
    if (p && !SHELL_NOISE.has(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * Why a fact matches a failure, or null: a shared run of error words (`sharedErrorPhrase`), or, for an error that is only an
 * exit code other than 1 or 2, a fact naming that exit code and one of the command's programs (`pkill -f` exit 144, #29).
 * Labelled failures, facts that existed at the time: dev 18 of 19 right, held-out 4 of 5 (v1.37, #125).
 */
export function failureEvidence(error: string, command: string, text: string, n = 5): string | null {
  const phrase = sharedErrorPhrase(error, text, n);
  if (phrase) return `"${phrase}"`;
  const code = /^\s*Exit code (\d+)\s*$/.exec(error)?.[1];
  if (!code || code === "1" || code === "2") return null;
  const t = text.toLowerCase();
  if (!new RegExp(`\\bexit(?: code| status)? ${code}\\b`).test(t)) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const prog = commandPrograms(command).find((p) => new RegExp(`(?<![\\w-])${esc(p)}(?![\\w-])`).test(t));
  return prog ? `${prog}, exit code ${code}` : null;
}

/** A failure with nothing to match on: under 10 characters, or only "Exit code 1" / "Exit code 2". */
export const noErrorText = (error: string): boolean => error.trim().length < 10 || /^\s*Exit code [12]\s*$/.test(error);

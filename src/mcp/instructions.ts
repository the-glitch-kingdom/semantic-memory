import { relative } from "node:path";

// Standalone (no other imports): the shared-server stub loads it to answer `initialize` before the daemon is up.
// Claude Code loads server instructions at session start even while the tools are deferred (v1.7.2)
export function serverInstructions(notesPath: string, readOnly = false, projectRoot = process.cwd()): string {
  const where = relative(projectRoot, notesPath) || notesPath;
  return (
    `This server indexes ${where} (markdown${readOnly ? ", read-only" : ""}) for semantic search. ` +
    `For a question about what ${where} says, call search_hybrid here before grepping or opening files there, ` +
    `then read_note the hits; search_text finds exact strings. ` +
    `For a broad or end-to-end question (how does X work, overview of Y, several steps), read the top 3 results, not just #1, and search each step separately. ` +
    `If the results carry no_strong_match: true, it is a weak match: verify the notes answer the question before citing them, and say so if they do not. missing_terms lists identifiers from the query that are in neither the docs nor the code; undocumented lists those that exist in code but in no doc; passing_terms lists identifiers that appear only in docs below the top results. A query naming a symbol or file the docs cite gets an entity card on result #1 (where it is, which docs cite it).` +
    (readOnly ? "" : " Write research, decisions and gotchas here with synthesize_note.")
  );
}

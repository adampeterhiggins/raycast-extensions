/** A code block that its own content can't close early. */
export function codeBlock(text: string, language = ""): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
}

const MAX_LINES = 2000;

/** Raycast slows to a crawl on a very long page, so it gets the start and copying gets the rest. */
export function longCodeBlock(text: string, language = ""): string {
  const lines = text.split("\n");
  return lines.length <= MAX_LINES
    ? codeBlock(text, language)
    : `${codeBlock(lines.slice(0, MAX_LINES).join("\n"), language)}\n\n_The first ${MAX_LINES} of ${lines.length} lines. Copy it to get all of them._`;
}

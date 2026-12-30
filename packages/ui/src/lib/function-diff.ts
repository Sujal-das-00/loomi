import type { ChangedFile, DiffHunk, DiffLine } from '@loomi/analyzer/schema';

/** One whole function as it is now, with the lines that were added and the ones that are gone in their place. */
export function functionDiff(file: ChangedFile, source: string, start: number, end: number): DiffHunk {
  const added = new Set<number>();
  /** Deleted lines, by the new line they stood before. */
  const gone = new Map<number, DiffLine[]>();
  for (const hunk of file.hunks) {
    const first = hunk.lines.findIndex((l) => l.new);
    let next = first < 0 ? Infinity : hunk.lines[first]!.new!;
    for (const line of hunk.lines) {
      if (line.kind === 'del') gone.set(next, [...(gone.get(next) ?? []), line]);
      else {
        if (line.kind === 'add') added.add(line.new!);
        next = line.new! + 1;
      }
    }
  }
  const text = source.split(/\r?\n/);
  const lines: DiffLine[] = [];
  let shift = 0; // How far today's line numbers are from the old ones.
  for (let n = 1; n <= Math.min(end, text.length); n++) {
    const before = gone.get(n) ?? [];
    shift -= before.length;
    // Lines deleted just above the function belong to it only when its first line was rewritten.
    if (n > start || (n === start && added.has(n))) lines.push(...before);
    const isNew = added.has(n);
    if (n >= start) lines.push({ kind: isNew ? 'add' : 'same', new: n, old: isNew ? undefined : n - shift, text: text[n - 1]! });
    if (isNew) shift++;
  }
  return { header: '', lines };
}

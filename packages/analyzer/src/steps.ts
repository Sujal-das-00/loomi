import type { FlowGraph, FlowNode, StepChange, StepChanges } from './schema.js';

/** Steps of the same sort can replace each other even when their text has little in common. */
const ONE_OF_A_KIND = new Set(['loop', 'branch', 'return', 'throw', 'catch']);
const ALIKE = 0.5;

/**
 * Which steps of a function are new, changed, moved or gone. Compares the steps rather than the
 * lines, so wrapping code in a `try` marks the `try` and not everything that was indented.
 */
export function compareSteps(before: FlowGraph | null, after: FlowGraph): StepChanges {
  const now: StepChanges['now'] = {};
  const [start, ...is] = after.nodes;
  if (!before) {
    for (const n of after.nodes) if (n !== start) now[n.id] = 'added';
    return { now, removed: [] };
  }
  const [oldStart, ...was] = before.nodes;
  if (start && oldStart && start.text !== oldStart.text) now[start.id] = 'changed';

  const gone = new Set(was);
  const pairs = new Map<FlowNode, FlowNode>();
  const wasIn = containers(before);
  const isIn = containers(after);
  const sameSpot = (o: FlowNode, n: FlowNode) => o.inside?.side === n.inside?.side && wasIn(o)?.text === isIn(n)?.text;
  const mark = (n: FlowNode, change: StepChange, from?: FlowNode) => {
    now[n.id] = change;
    if (from) pair(from, n);
  };
  const pair = (o: FlowNode, n: FlowNode) => {
    gone.delete(o);
    pairs.set(n, o);
  };
  const gaps = unmatched(was, is, sameSpot, pair);
  for (const gap of gaps) {
    for (const n of gap.is) {
      const alike = was.filter((o) => gone.has(o) && o.text === n.text);
      const from = alike.find((o) => sameSpot(o, n)) ?? alike[0];
      if (from) mark(n, 'moved', from);
    }
  }
  for (const gap of gaps) {
    const likely = gap.is
      .filter((n) => !now[n.id])
      .flatMap((n) => gap.was.filter((o) => gone.has(o)).map((o) => ({ n, o, score: likeness(o, n) })))
      .filter((p) => p.score >= ALIKE)
      .sort((a, b) => b.score - a.score);
    for (const { n, o } of likely) if (!now[n.id] && gone.has(o)) mark(n, 'changed', o);
    for (const kind of ONE_OF_A_KIND) {
      const left = gap.is.filter((n) => n.kind === kind && !now[n.id]);
      const right = gap.was.filter((o) => o.kind === kind && gone.has(o));
      if (left.length === 1 && right.length === 1) mark(left[0]!, 'changed', right[0]);
    }
    for (const n of gap.is) now[n.id] ??= 'added';
  }
  // The same step may now run once instead of on every pass, or only when something fails.
  for (const [n, o] of pairs) {
    if (now[n.id]) continue;
    const here = surroundings(n, isIn, (c) => now[c.id] === 'added');
    const there = surroundings(o, wasIn, (c) => gone.has(c));
    if (here?.side !== there?.side || (here && pairs.get(here.container)) !== there?.container) now[n.id] = 'moved';
  }
  return { now, removed: was.filter((o) => gone.has(o)).map((o) => ({ label: o.label, line: o.startLine })) };
}

function containers(flow: FlowGraph) {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  return (n: FlowNode) => (n.inside ? byId.get(n.inside.id) : undefined);
}

/** What a step sits in, looking past wrappers that exist in one version only: those are marked themselves. */
function surroundings(n: FlowNode, containerOf: (n: FlowNode) => FlowNode | undefined, isPassing: (c: FlowNode) => boolean) {
  for (let at = n; ; ) {
    const container = containerOf(at);
    if (!container) return undefined;
    if (!isPassing(container)) return { container, side: at.inside!.side };
    at = container;
  }
}

/**
 * The stretches between steps that stayed the same and in order. Where a step appears twice, the one
 * in the same loop or branch as before is taken.
 */
function unmatched(was: FlowNode[], is: FlowNode[], sameSpot: (o: FlowNode, n: FlowNode) => boolean, onSame: (o: FlowNode, n: FlowNode) => void) {
  const worth = (o: FlowNode, n: FlowNode) => (o.text !== n.text ? 0 : sameSpot(o, n) ? 1001 : 1000);
  const longest = Array.from({ length: was.length + 1 }, () => new Uint32Array(is.length + 1));
  for (let i = was.length - 1; i >= 0; i--)
    for (let j = is.length - 1; j >= 0; j--)
      longest[i]![j] = Math.max(worth(was[i]!, is[j]!) && longest[i + 1]![j + 1]! + worth(was[i]!, is[j]!), longest[i + 1]![j]!, longest[i]![j + 1]!);
  const gaps: { was: FlowNode[]; is: FlowNode[] }[] = [{ was: [], is: [] }];
  let i = 0;
  let j = 0;
  while (i < was.length || j < is.length) {
    const same = i < was.length && j < is.length ? worth(was[i]!, is[j]!) : 0;
    if (same && longest[i]![j] === longest[i + 1]![j + 1]! + same) {
      onSame(was[i++]!, is[j++]!);
      if (gaps.at(-1)!.was.length || gaps.at(-1)!.is.length) gaps.push({ was: [], is: [] });
    } else if (j >= is.length || (i < was.length && longest[i + 1]![j]! >= longest[i]![j + 1]!)) gaps.at(-1)!.was.push(was[i++]!);
    else gaps.at(-1)!.is.push(is[j++]!);
  }
  return gaps;
}

/** Share of words two steps have in common, from 0 to 1. */
function likeness(a: FlowNode, b: FlowNode): number {
  const inside = (kind: string) => kind === 'step' || kind === 'call';
  if (a.kind !== b.kind && !(inside(a.kind) && inside(b.kind))) return 0;
  const words = (text: string) => text.match(/[\p{L}\p{N}_$]+/gu) ?? [];
  const left = new Map<string, number>();
  const x = words(a.text);
  const y = words(b.text);
  for (const w of x) left.set(w, (left.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of y) {
    const n = left.get(w) ?? 0;
    if (n > 0) shared++;
    left.set(w, n - 1);
  }
  return x.length + y.length ? (2 * shared) / (x.length + y.length) : 1;
}

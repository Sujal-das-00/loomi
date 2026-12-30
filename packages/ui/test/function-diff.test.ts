import type { ChangedFile, DiffLine } from '@loomi/analyzer/schema';
import { describe, expect, it } from 'vitest';
import { functionDiff } from '../src/lib/function-diff';

const same = (old: number, now: number, text: string): DiffLine => ({ kind: 'same', old, new: now, text });
const add = (now: number, text: string): DiffLine => ({ kind: 'add', new: now, text });
const del = (old: number, text: string): DiffLine => ({ kind: 'del', old, text });
const file = (...hunks: DiffLine[][]) => ({ path: 'a.ts', hunks: hunks.map((lines) => ({ header: '', lines })) }) as unknown as ChangedFile;
const show = (f: ChangedFile, source: string[], start: number, end: number) =>
  functionDiff(f, source.join('\n'), start, end).lines.map((l) => `${l.old ?? ''}|${l.new ?? ''}|${{ same: ' ', add: '+', del: '-' }[l.kind]}${l.text}`);

describe('the whole function with its changes', () => {
  const source = ['one', 'two', 'function a() {', '  new', '  kept', '}', 'after'];

  it('fills in the lines a diff leaves out and keeps old line numbers right', () => {
    const f = file([same(1, 1, 'one'), add(2, 'two')], [del(3, '  old'), add(4, '  new'), same(4, 5, '  kept')]);
    expect(show(f, source, 3, 6)).toEqual(['2|3|function a() {', '3||-  old', '|4|+  new', '4|5|   kept', '5|6| }'].map((x) => x.replace('2|3|function', '2|3| function')));
  });

  it('leaves out lines deleted just above, unless the first line was rewritten', () => {
    const above = file([same(1, 1, 'one'), same(2, 2, 'two'), del(3, '// gone'), same(4, 3, 'function a() {')]);
    expect(show(above, source, 3, 4)).toEqual(['4|3| function a() {', '5|4|   new']);
    const rewritten = file([same(2, 2, 'two'), del(3, 'function b() {'), add(3, 'function a() {'), same(4, 4, '  new')]);
    expect(show(rewritten, source, 3, 4)).toEqual(['3||-function b() {', '|3|+function a() {', '4|4|   new']);
  });

  it('shows a line deleted right before the end', () => {
    expect(show(file([same(5, 5, '  kept'), del(6, '  last'), same(7, 6, '}')]), source, 5, 6)).toEqual(['5|5|   kept', '6||-  last', '7|6| }']);
  });
});

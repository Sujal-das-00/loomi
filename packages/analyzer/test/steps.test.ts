import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from '../src/index.js';
import { compareSteps } from '../src/steps.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'steps-test-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const flowOf = (body: string, head = 'export async function save(items: any[])') => {
  fs.writeFileSync(path.join(root, 'a.ts'), `declare const db: any, log: any;\nfunction total(x: any) { return x.length; }\nasync function send(x: any) { await db.query(x); }\n${head} {\n${body}\n}\n`);
  return analyze(root).flow('a.ts#save')!;
};
/** Changed steps as `label: change`, then what is gone. */
const compare = (before: string, after: string, head?: string) => {
  const old = flowOf(before);
  const next = flowOf(after, head);
  const { now, removed } = compareSteps(old, next);
  return [...next.nodes.filter((n) => now[n.id]).map((n) => `${n.label}: ${now[n.id]}`), ...removed.map((r) => `${r.label}: gone`)];
};
const BASE = 'const sum = total(items);\nawait send(sum);\nreturn sum;';

describe('comparing the steps of a function', () => {
  it('ignores comments, line breaks, quotes and trailing commas', () => {
    expect(compare("await send({ a: 'x', b: 1 });\nreturn 1;", '// note\nawait send(\n  {\n    a: "x", // why\n    b: 1,\n  },\n)\nreturn 1')).toEqual([]);
  });
  it('notices spacing that matters', () => {
    expect(compare("await send('a b');", "await send('ab');")).toEqual(["await send('ab'): changed"]);
  });
  it('marks a new step and leaves the rest alone', () => {
    expect(compare(BASE, BASE.replace('await send(sum);', 'if (sum > 9) throw new Error("big");\nawait send(sum);'))).toEqual(['if (sum > 9): added', 'throw new Error: added']);
  });
  it('marks only the wrapper when code is moved into a try', () => {
    expect(compare(BASE, `try {\n${BASE}\n} catch (e) {\n  throw e;\n}`)).toEqual(['try: added', 'catch (e): added', 'throw e: added']);
  });
  it('tells a changed step from a new one', () => {
    expect(compare(BASE, BASE.replace('send(sum)', 'send(sum * 2)'))).toEqual(['await send(sum * 2): changed']);
    expect(compare(BASE, BASE.replace('return sum', 'return { ok: true }')).map((x) => x.split(': ').at(-1))).toEqual(['changed']);
  });
  it('marks a loop by its header, not by what is inside', () => {
    const loop = (list: string, call: string) => `for (const x of ${list}) {\n  await send(${call});\n}`;
    expect(compare(loop('items', 'x'), loop('items', 'x.id'))).toEqual(['await send(x.id): changed']);
    expect(compare(loop('items', 'x'), loop('items.slice(1)', 'x'))).toEqual(['for (const x of items.slice(1)): changed']);
  });
  it('does the same for callbacks', () => {
    const all = (call: string) => `await Promise.all(items.map(async (x) => {\n  await send(${call});\n}));`;
    expect(compare(all('x'), all('x.id'))).toEqual(['await send(x.id): changed']);
  });
  it('sees steps that moved or are gone', () => {
    expect(compare('const n = total(items);\nawait send(1);\nawait db.query("x");', 'await send(1);\nawait db.query("x");\nconst n = total(items);')).toEqual(['n = total(items): moved']);
    expect(compare(BASE, BASE.replace('await send(sum);\n', ''))).toEqual(['await send(sum): gone']);
  });
  it('marks a step that went out of a loop, or into or across a branch', () => {
    const [send, log] = ['await send(1);', 'await db.query("x");'];
    const moved = ['await db.query("x"): moved'];
    expect(compare(`for (const x of items) {\n${send}\n${log}\n}`, `for (const x of items) {\n${send}\n}\n${log}`)).toEqual(moved);
    expect(compare(`if (items) {\n${send}\n}\n${log}`, `if (items) {\n${send}\n${log}\n}`)).toEqual(moved);
    expect(compare(`if (items) {\n${send}\n}\n${log}`, `if (items) {\n${send}\n} else {\n${log}\n}`)).toEqual(moved);
    expect(compare(`items.forEach(async (x) => {\n${send}\n${log}\n});`, `items.forEach(async (x) => {\n${send}\n});\n${log}`)).toEqual(moved);
    expect(compare(`try {\n${send}\n${log}\n} catch (e) {\nthrow e;\n}`, `try {\n${send}\n} catch (e) {\nthrow e;\n}\n${log}`)).toEqual(moved);
  });
  it('marks only the wrapper when code is taken out of it', () => {
    expect(compare(`try {\n${BASE}\n} catch (e) {\n  throw e;\n}`, BASE)).toEqual(['try: gone', 'catch (e): gone', 'throw e: gone']);
    expect(compare(`if (items) {\n${BASE}\n}`, BASE)).toEqual(['if (items): gone']);
    expect(compare(BASE, `for (const x of items) {\nif (x) {\n${BASE}\n}\n}`)).toEqual(['for (const x of items): added', 'if (x): added']);
  });
  it('matches repeated steps by where they are', () => {
    expect(compare('if (items) {\n  return null;\n}', 'if (total(items)) {\n  return null;\n}\nif (items) {\n  return null;\n}')).toEqual(['if (total(items)): added', 'return null: added']);
    expect(compare('for (const x of items) {\n  await send(1);\n}', 'await send(1);\nfor (const x of items) {\n  await send(1);\n}')).toEqual(['await send(1): added']);
  });
  it('marks a switch by its cases, not by the steps in them', () => {
    const pick = (one: string) => `switch (items.length) {\n  case 1:\n${one}\n  case 2:\n    await db.query("two");\n}`;
    expect(compare(pick('await send(1);\nbreak;'), pick('await send(1);\nawait send(2);\nbreak;'))).toEqual(['await send(2): added']);
    expect(compare(pick('await send(1);\nbreak;'), pick('await send(1);'))).toEqual(['switch (items.length): changed']);
  });
  it('notices new parameters', () => {
    expect(compare(BASE, BASE, 'export async function save(items: any[], force = false)')).toEqual(['save(items, force): changed']);
  });
  it('marks every step of a new function', () => {
    const flow = flowOf(BASE);
    expect(Object.keys(compareSteps(null, flow).now)).toHaveLength(flow.nodes.length - 1);
  });
});

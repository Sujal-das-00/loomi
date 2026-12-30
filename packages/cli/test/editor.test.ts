import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fileInside, windowFor } from '../src/editor.js';

const top = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'loomi-editor-'));
const at = (...p: string[]) => path.join(top, ...p);
for (const dir of ['sujal/backend/src', 'sujal-old', 'sim']) fs.mkdirSync(at(dir), { recursive: true });
const file = at('sujal/backend/src/app.js');
for (const f of [file, at('sujal-old/app.js'), at('sim/app.js')]) fs.writeFileSync(f, '');
fs.symlinkSync(at('sim/app.js'), at('sujal/link.js'));
afterAll(() => fs.rmSync(top, { recursive: true }));

const open = (...folders: string[]) => folders.map((f) => ({ target: at(f), folders: [at(f)] }));

describe('which VS Code window a file opens in', () => {
  it('uses the window that has the mapped folder', () => {
    expect(windowFor(at('sujal'), file, open('sim', 'sujal/backend', 'sujal'))).toBe(at('sujal'));
  });
  it('uses a window whose folder contains the mapped one, the closest first', () => {
    expect(windowFor(at('sujal/backend'), file, open('.', 'sujal'))).toBe(at('sujal'));
  });
  it('asks for the mapped folder when only other folders are open', () => {
    expect(windowFor(at('sujal'), file, open('sim', 'sujal-old'))).toBe(at('sujal'));
    expect(windowFor(at('sujal'), file, [])).toBe(at('sujal'));
  });
  it('reaches a multi-folder workspace through its workspace file', () => {
    expect(windowFor(at('sujal'), file, [{ target: at('all.code-workspace'), folders: [at('sim'), at('sujal')] }])).toBe(at('all.code-workspace'));
  });
});

describe('which files may be opened', () => {
  it('accepts files in the mapped folder and nothing else', () => {
    expect(fileInside(at('sujal'), 'backend/src/app.js')).toBe(file);
    for (const bad of ['../sim/app.js', at('sim/app.js'), 'backend', 'missing.js', '../sujal-old/app.js', 'link.js', '']) expect(fileInside(at('sujal'), bad)).toBeNull();
  });
});

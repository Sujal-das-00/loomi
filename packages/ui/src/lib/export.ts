import { ISO_MATRIX, type Placed } from './layout';
import { KINDS, RISK_COLOR, type Kind, type Scene } from './scene';

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Drawn from layout data rather than the DOM, so the file stands on its own. */
export function toSvg(placed: Placed, title: string): string {
  const pad = 40;
  const w = Math.ceil(placed.width + pad * 2);
  const h = Math.ceil(placed.height + pad * 2);
  const wires = placed.wires.map((e) => {
    const dash = e.dashed ? ' stroke-dasharray="5 4"' : '';
    const text = clip(e.label, 26);
    const width = text.length * 6 + 12;
    const label = text
      ? `<rect x="${e.labelAt.x - width / 2}" y="${e.labelAt.y - 9}" width="${width}" height="18" rx="4" fill="#111c2d" stroke="${e.color}" stroke-opacity=".5"/>` +
        `<text x="${e.labelAt.x}" y="${e.labelAt.y + 3.5}" text-anchor="middle" font-size="10" fill="#cbd5e1">${escapeXml(text)}</text>`
      : '';
    return {
      line:
        `<path d="${e.path}" fill="none" stroke="${e.color}" stroke-width="1.6"${dash}/>` +
        `<path d="M-8,-4.5 L0,0 L-8,4.5 Z" fill="${e.color}" transform="translate(${e.tip.x},${e.tip.y}) rotate(${e.tip.angle})"/>`,
      label,
    };
  });
  const cards = placed.cards.map((c) => {
    const color = c.risks ? RISK_COLOR : KINDS[c.kind].color;
    const at = placed.iso ? `translate(${c.x},${c.y + c.width / 2}) ${ISO_MATRIX}` : `translate(${c.x},${c.y})`;
    const title = clip(c.method ? `${c.method} ${c.title}` : c.title, Math.floor((c.width - 26) / 7.2));
    return (
      `<g transform="${at}"><rect width="${c.width}" height="${c.height}" rx="8" fill="#152238" stroke="${color}" stroke-width="1.5"/>` +
      `<rect width="4" height="${c.height - 16}" x="0" y="8" rx="2" fill="${color}"/>` +
      `<text x="16" y="23" font-size="12" font-weight="600" fill="#e6edf6">${escapeXml(title)}</text>` +
      `<text x="16" y="40" font-size="10" fill="#8fa1b8">${escapeXml(clip(c.subtitle, Math.floor((c.width - 26) / 6)))}${c.risks ? ' · warning' : ''}</text></g>`
    );
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="ui-monospace, Menlo, Consolas, monospace">` +
    `<title>${escapeXml(title)}</title><rect width="100%" height="100%" fill="#0b1422"/><g transform="translate(${pad},${pad})">` +
    `${wires.map((x) => x.line).join('')}${cards.join('')}${wires.map((x) => x.label).join('')}</g></svg>`
  );
}

const SHAPES: Partial<Record<Kind, [string, string]>> = {
  page: ['([', '])'],
  state: ['[(', ')]'],
  endpoint: ['([', '])'],
  db: ['[(', ')]'],
  branch: ['{', '}'],
  loop: ['{{', '}}'],
  external: ['[[', ']]'],
};

export function toMermaid(scene: Scene, direction: 'LR' | 'TB'): string {
  const ids = new Map(scene.cards.map((c, i) => [c.id, `n${i}`]));
  // Mermaid reads these as syntax even inside quotes.
  const text = (s: string) => s.replace(/[&"<>#;`]/g, (c) => `#${c.charCodeAt(0)};`).replace(/\n/g, ' ');
  const lines = [`flowchart ${direction}`];
  for (const c of scene.cards) {
    const [open, close] = SHAPES[c.kind] ?? ['[', ']'];
    lines.push(`  ${ids.get(c.id)}${open}"${text(c.method ? `${c.method} ${c.title}` : c.title)}"${close}`);
  }
  for (const w of scene.wires) {
    const [a, b] = [ids.get(w.source), ids.get(w.target)];
    if (!a || !b) continue;
    lines.push(`  ${a} ${w.dashed ? '-.->' : '-->'}${w.label ? `|"${text(w.label)}"|` : ''} ${b}`);
  }
  const used = new Set(scene.cards.map((c) => c.kind));
  for (const kind of used) {
    lines.push(`  classDef ${kind} fill:#152238,stroke:${KINDS[kind].color},color:#e6edf6`);
    lines.push(`  class ${scene.cards.filter((c) => c.kind === kind).map((c) => ids.get(c.id)).join(',')} ${kind}`);
  }
  const risky = scene.cards.filter((c) => c.risks).map((c) => ids.get(c.id));
  if (risky.length) lines.push(`  classDef risk stroke:${RISK_COLOR},stroke-width:3px`, `  class ${risky.join(',')} risk`);
  return `${lines.join('\n')}\n`;
}

export function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

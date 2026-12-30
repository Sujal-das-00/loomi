import { Highlight, themes, type PrismTheme } from 'prism-react-renderer';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useEditor } from '../lib/editor';
import { LineNumber } from './LineNumber';

export interface Range {
  file: string;
  start: number;
  end: number;
}

export const theme: PrismTheme = { ...themes.nightOwl, plain: { color: '#d6deeb', backgroundColor: 'transparent' } };
const AROUND = 30;
const STEP = 200;

/** Files are cached per scan; a new scan passes a new `version`. */
const cache = new Map<string, Promise<string>>();
export function loadSource(version: string, file: string) {
  const key = `${version}\0${file}`;
  let text = cache.get(key);
  if (!text) {
    if (cache.size > 60) cache.clear();
    text = api.source(file);
    cache.set(key, text);
    text.catch(() => cache.delete(key));
  }
  return text;
}

export function CodePreview({ range, version, risky, around = AROUND }: { range: Range; version: string; risky: Set<number>; around?: number }) {
  const [text, setText] = useState<{ file: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extra, setExtra] = useState({ above: 0, below: 0 });
  const box = useRef<HTMLDivElement>(null);
  const openInEditor = useEditor();
  const { file, start, end } = range;

  useEffect(() => {
    let live = true;
    setError(null);
    loadSource(version, file).then(
      (value) => live && setText({ file, value }),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [file, version]);

  useEffect(() => setExtra({ above: 0, below: 0 }), [file, start, end]);

  const ready = text?.file === file;
  useEffect(() => {
    const el = box.current;
    const line = el?.querySelector<HTMLElement>(`[data-line="${start}"]`);
    if (!el || !line) return;
    const fits = (end - start + 1) * line.offsetHeight < el.clientHeight;
    const margin = fits ? (el.clientHeight - (end - start + 1) * line.offsetHeight) / 3 : 24;
    el.scrollTop = line.offsetTop - Math.max(margin, 0);
  }, [ready, file, start, end]);

  if (error) return <p className="p-3 text-soft">{error}</p>;
  if (!ready) return <p className="p-3 text-faint">Loading {file}…</p>;

  return (
    <Highlight code={text.value} language={/\.[cm]?tsx?$/.test(file) ? 'tsx' : 'jsx'} theme={theme}>
      {({ tokens, getTokenProps }) => {
        const from = Math.max(0, start - 1 - around - extra.above);
        const to = Math.min(tokens.length, end + around + extra.below);
        return (
          <div ref={box} className="relative h-full overflow-auto py-2 font-mono text-[12.5px] leading-[1.6]" tabIndex={0} role="region" aria-label={`${file}, lines ${start} to ${end} highlighted`}>
            <div className="w-max min-w-full">
              {from > 0 && <More label={`Show ${from} lines above`} onClick={() => setExtra((x) => ({ ...x, above: x.above + STEP }))} />}
              {tokens.slice(from, to).map((line, i) => {
                const number = from + i + 1;
                const inside = number >= start && number <= end;
                const warn = risky.has(number);
                return (
                  <div key={number} data-line={number} className={`flex border-l-2 pr-4 ${warn ? 'border-risk bg-risk/15' : inside ? 'border-accent bg-accent/8' : 'border-transparent opacity-60'}`}>
                    <LineNumber line={number} onOpen={() => openInEditor(file, number)} className="pr-3" />
                    <span className="whitespace-pre">
                      {line.map((token, k) => {
                        const { key: _, ...props } = getTokenProps({ token, key: k }) as { key?: unknown };
                        return <span key={k} {...props} />;
                      })}
                    </span>
                  </div>
                );
              })}
              {to < tokens.length && <More label={`Show ${tokens.length - to} lines below`} onClick={() => setExtra((x) => ({ ...x, below: x.below + STEP }))} />}
            </div>
          </div>
        );
      }}
    </Highlight>
  );
}

const More = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" onClick={onClick} className="sticky left-0 px-3 py-1 font-sans text-[11px] text-accent hover:underline">
    {label}
  </button>
);

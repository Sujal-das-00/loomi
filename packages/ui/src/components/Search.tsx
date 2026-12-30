import type { GraphNode } from '@loomi/analyzer/schema';
import { Search as SearchIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GraphIndex } from '../lib/graph-index';
import { kindOf } from '../lib/scene';
import { KindIcon } from './KindIcon';

const LIMIT = 40;

function search(index: GraphIndex, query: string): GraphNode[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: { node: GraphNode; score: number }[] = [];
  for (const node of index.graph.nodes) {
    const label = node.label.toLowerCase();
    const all = `${label} ${node.filePath.toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) continue;
    const first = words[0]!;
    const at = label.indexOf(first);
    const name = label.split(/[. ]/).pop()!;
    const score = (name === first ? 0 : name.startsWith(first) ? 1 : at === 0 ? 2 : at > 0 ? 3 : 5) + (node.type === 'loop' ? 1.5 : 0) + label.length / 200;
    hits.push({ node, score });
  }
  return hits.sort((a, b) => a.score - b.score).slice(0, LIMIT).map((h) => h.node);
}

export function Search({ index, onPick }: { index: GraphIndex; onPick: (node: GraphNode) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => search(index, query), [index, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(?:INPUT|TEXTAREA)$/.test(e.target.tagName);
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const pick = (node: GraphNode | undefined) => {
    if (!node) return;
    onPick(node);
    setQuery('');
    setOpen(false);
    input.current?.blur();
  };
  const what = `Search ${[index.pages.length && 'pages', index.components.length && 'components', index.endpoints.length && 'endpoints', 'functions'].filter(Boolean).slice(0, 3).join(', ')}`;
  const showing = open && query.trim() !== '';

  return (
    <div className="relative w-full max-w-md min-w-0">
      <SearchIcon size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" aria-hidden />
      <input
        ref={input}
        value={query}
        role="combobox"
        aria-expanded={showing}
        aria-controls="search-results"
        aria-activedescendant={showing && hits[at] ? `hit-${at}` : undefined}
        aria-label={what}
        placeholder={`${what}…`}
        className="h-8 w-full rounded-md border border-line bg-ink pr-12 pl-8 max-[900px]:pr-2 placeholder:text-faint"
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setAt((i) => Math.min(i + 1, hits.length - 1));
          else if (e.key === 'ArrowUp') setAt((i) => Math.max(i - 1, 0));
          else if (e.key === 'Enter') return pick(hits[at]);
          else if (e.key === 'Escape') return input.current?.blur();
          else return;
          e.preventDefault();
        }}
      />
      <kbd className="max-[900px]:hidden pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line px-1 font-sans text-[10px] text-faint">Ctrl K</kbd>
      {showing && (
        <ul ref={list} id="search-results" role="listbox" className="absolute top-9 left-0 z-50 max-h-96 w-[min(560px,90vw)] overflow-y-auto rounded-md border border-line bg-panel py-1 shadow-2xl">
          {!hits.length && <li className="px-3 py-2 text-soft">Nothing matches “{query}”.</li>}
          {hits.map((n, i) => (
            <li
              key={n.id}
              id={`hit-${i}`}
              role="option"
              aria-selected={i === at}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(n);
              }}
              onMouseEnter={() => setAt(i)}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${i === at ? 'bg-raised' : ''}`}
            >
              <KindIcon kind={kindOf(n)} size={13} />
              <span className="truncate font-mono text-[12px]">{n.label}</span>
              <span className="ml-auto shrink-0 pl-3 font-mono text-[11px] text-faint">
                {n.filePath.split('/').slice(-2).join('/')}:{n.startLine}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

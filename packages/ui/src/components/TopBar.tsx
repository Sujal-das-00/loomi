import type { GraphNode } from '@loomi/analyzer/schema';
import { ChevronDown, Download, FolderOpen, GitBranch, GitCompare, PanelLeft, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { GraphIndex } from '../lib/graph-index';
import type { Level } from '../lib/view';
import logo from '../logo.svg';
import { Search } from './Search';

/** Named after what the project has, so a frontend is not described in backend words. */
const levelsOf = (index: GraphIndex): { level: Level; label: string }[] => [
  { level: 'endpoint', label: !index.pages.length ? 'Endpoint' : index.endpoints.length ? 'Page / API' : 'Page' },
  { level: 'function', label: index.components.length && !index.endpoints.length ? 'Components' : 'Call graph' },
  { level: 'flow', label: 'Loops & flow' },
  { level: 'impact', label: 'Impact' },
];

export type ExportKind = 'svg' | 'mermaid' | 'copy';

interface Props {
  index: GraphIndex;
  level: Level;
  busy: boolean;
  canExport: boolean;
  reviewing: boolean;
  sidebar: boolean;
  onSidebar: () => void;
  onReview: () => void;
  onLevel: (level: Level) => void;
  onPick: (node: GraphNode) => void;
  onOpenFolder: () => void;
  onRescan: () => void;
  onExport: (kind: ExportKind) => void;
}

export function TopBar({ index, level, busy, canExport, reviewing, sidebar, onSidebar, onReview, onLevel, onPick, onOpenFolder, onRescan, onExport }: Props) {
  const { graph } = index;
  const levels = levelsOf(index);
  return (
    <header className="flex h-13 min-w-0 items-center gap-3 max-[900px]:gap-2 max-[900px]:px-2 border-b border-line bg-panel px-4">
      <button type="button" aria-expanded={sidebar} aria-label="Side bar" onClick={onSidebar} title={`${sidebar ? 'Hide' : 'Show'} the side bar (Ctrl+B)`} className={`-ml-1.5 shrink-0 rounded-md p-1.5 hover:bg-raised hover:text-text max-[900px]:ml-0 ${sidebar ? 'text-soft' : 'text-accent'}`}>
        <PanelLeft size={17} aria-hidden />
      </button>
      <h1 className="flex shrink-0 items-center gap-2 text-[15px] font-semibold">
        <img src={logo} alt="" width={30} height={30} />
        <span className="hidden xl:inline" aria-hidden>Loomi</span>
        <span className="sr-only">Loomi</span>
      </h1>
      <button type="button" onClick={onOpenFolder} title={`${graph.root}\nOpen another folder`} className="flex h-8 max-w-[240px] min-w-0 shrink items-center gap-2 rounded-md border border-line bg-raised px-2.5 hover:border-accent">
        <FolderOpen size={14} className="shrink-0 text-accent" aria-hidden />
        <span className="truncate">{graph.name}</span>
        {graph.branch && (
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-soft max-[900px]:hidden">
            <GitBranch size={11} aria-hidden />
            <span className="max-w-20 truncate">{graph.branch}</span>
          </span>
        )}
        <ChevronDown size={13} className="shrink-0 text-faint" aria-hidden />
      </button>
      <div className="flex min-w-0 flex-1 justify-center">
        <Search index={index} onPick={onPick} />
      </div>
      <div role="group" aria-label="Zoom level" className="flex shrink-0 rounded-md border border-line bg-ink p-0.5 max-[900px]:hidden">
        {levels.map((l) => (
          <button key={l.level} type="button" aria-pressed={!reviewing && level === l.level} onClick={() => onLevel(l.level)} className={`h-7 rounded px-2.5 text-[12px] whitespace-nowrap ${!reviewing && level === l.level ? 'bg-accent/20 font-semibold text-accent' : 'text-soft hover:text-text'}`}>
            {l.label}
          </button>
        ))}
      </div>
      <select aria-label="Zoom level" value={reviewing ? '' : level} onChange={(e) => onLevel(e.target.value as Level)} className="h-8 shrink-0 rounded-md border border-line bg-ink px-2 text-[12px] min-[900px]:hidden">
        {reviewing && <option value="">Changes</option>}
        {levels.map((l) => <option key={l.level} value={l.level}>{l.label}</option>)}
      </select>
      <button type="button" aria-pressed={reviewing} onClick={onReview} title="Review what changed in git" className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 hover:border-accent ${reviewing ? 'border-accent bg-accent/20 font-semibold text-accent' : 'border-line'}`}>
        <GitCompare size={13} aria-hidden />
        <span>Review<span className="max-[900px]:hidden"> changes</span></span>
      </button>
      <button type="button" onClick={onRescan} disabled={busy} title="Read the folder again" className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line px-2.5 hover:border-accent">
        <RefreshCw size={13} className={busy ? 'spin' : ''} aria-hidden />
        <span className="max-[900px]:sr-only">{busy ? 'Scanning…' : 'Re-scan'}</span>
      </button>
      <ExportMenu disabled={!canExport} onExport={onExport} />
    </header>
  );
}

function ExportMenu({ disabled, onExport }: { disabled: boolean; onExport: (kind: ExportKind) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as globalThis.Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  const items: [ExportKind, string][] = [
    ['svg', 'Download SVG'],
    ['mermaid', 'Download Mermaid'],
    ['copy', 'Copy Mermaid'],
  ];
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 hover:border-accent">
        <Download size={13} aria-hidden />
        <span className="max-[900px]:sr-only">Export</span>
      </button>
      {open && (
        <div role="menu" className="absolute top-9 right-0 z-50 w-44 rounded-md border border-line bg-panel py-1 shadow-2xl">
          {items.map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onExport(kind);
              }}
              className="block w-full px-3 py-1.5 text-left hover:bg-raised"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

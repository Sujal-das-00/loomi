import type { FlowNode, GraphNode, HookUse, Risk, RiskCode } from '@loomi/analyzer/schema';
import { ChevronRight, CornerDownRight, ExternalLink, Maximize2, Network, Radius, Repeat, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bodyBehind, entryNoun, impactOf, isCode, isEntry, reachOf, type GraphIndex, type Impact } from '../lib/graph-index';
import { useNarrow, useSaved } from '../lib/layout-prefs';
import { KINDS, kindOf, subtitleOf } from '../lib/scene';
import type { Level } from '../lib/view';
import { useEditor } from '../lib/editor';
import { CodePreview, type Range } from './CodePreview';
import { KindIcon } from './KindIcon';
import { Splitter } from './Splitter';

const RISK_TITLES: Record<RiskCode, string> = {
  N_PLUS_ONE_LOOP: 'N+1 calls in a loop',
  DEAD_FUNCTION: 'Unused function',
  UNHANDLED_ASYNC: 'Unhandled async error',
};

interface Props {
  index: GraphIndex;
  node: GraphNode;
  /** A step inside the function, when the control-flow view is open. */
  step: FlowNode | null;
  /** Lines the user jumped to, e.g. from a warning. */
  range: Range | null;
  onRange: (range: Range) => void;
  onGo: (node: GraphNode) => void;
  onInspect: (id: string) => void;
  onImpact: (id: string) => void;
  level: Level;
}

export function Inspector({ index, node, step, range, onRange, onGo, onInspect, onImpact, level }: Props) {
  const inFlow = level === 'flow';
  const narrow = useNarrow();
  // Closed at first where space is short, and remembered separately.
  const wide = useSaved<boolean>('details-open', () => true);
  const small = useSaved<boolean>('details-open-narrow', () => false);
  const [open, setOpen] = narrow ? small : wide;
  const [height, setHeight] = useSaved<number>('details-height', () => DETAILS);
  const [full, setFull] = useState(false);
  const openInEditor = useEditor();
  const panel = useRef<HTMLElement>(null);
  const kind = kindOf(node);
  const { metadata } = node;
  const stepInto = step?.callsId === node.id ? undefined : bodyBehind(index, step?.callsId);
  const shown: Range = range ?? {
    file: step?.filePath ?? node.filePath,
    start: step?.startLine ?? node.startLine,
    end: step?.endLine ?? node.endLine,
  };
  const risks = metadata.risks ?? [];
  const risky = useMemo(() => {
    const lines = new Set<number>();
    for (const r of risks) if (r.code !== 'DEAD_FUNCTION') for (let l = r.startLine; l <= r.endLine; l++) lines.add(l);
    return lines;
  }, [node]);
  const byRisk = Object.entries(Object.groupBy(risks, (r) => r.code)) as [RiskCode, Risk[]][];

  const callers = related(index, node, 'in');
  const callees = related(index, node, 'out');
  const isComponent = metadata.role === 'component';
  const canImpact = isCode(node) || node.type === 'state' || node.type === 'db' || node.type === 'external_api';
  const impact = useMemo(() => (canImpact ? impactOf(index, [node.id]) : null), [index, node]);
  const inputs = isComponent ? [] : metadata.inputs?.length ? metadata.inputs : metadata.params;
  const [usedBy, uses] = namesFor(node);
  const jump = (line: number) => onRange({ file: node.filePath, start: line, end: line });

  return (
    <aside ref={panel} aria-label="Details" className="flex h-full min-h-0 min-w-0 flex-col bg-panel">
      <header className="border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span title={KINDS[kind].name} className="shrink-0">
            <KindIcon kind={kind} size={15} />
          </span>
          <h2 className="min-w-0 truncate font-mono text-[14px] font-semibold" title={node.label}>{node.label}</h2>
          <span className="shrink-0 text-[11px] text-faint">
            {[metadata.async && 'async', isCode(node) ? (metadata.role ?? 'function') : KINDS[kind].name].filter(Boolean).join(' · ')}
          </span>
        </div>
        <button type="button" onClick={() => onRange({ file: node.filePath, start: node.startLine, end: node.endLine })} className="mt-0.5 block max-w-full truncate font-mono text-[11.5px] text-accent hover:underline" title={`${node.filePath}:${node.startLine}`}>
          {node.filePath}:{node.startLine}
        </button>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {!inFlow && bodyBehind(index, node.id) && (
            <Action onClick={() => onInspect(node.id)}>
              <Repeat size={13} /> {isComponent || node.type === 'page' ? 'Step through code' : 'Inspect internals'}
            </Action>
          )}
          {stepInto && (
            <Action onClick={() => onInspect(stepInto.id)}>
              <CornerDownRight size={13} /> Open {stepInto.label}
            </Action>
          )}
          {(inFlow || level === 'impact' || (isComponent && level === 'endpoint')) && isCode(node) && (
            <Action onClick={() => onGo(node)}>
              <Network size={13} /> {isComponent ? 'What it uses' : 'Show in call graph'}
            </Action>
          )}
          {canImpact && level !== 'impact' && (
            <Action onClick={() => onImpact(node.id)}>
              <Radius size={13} /> See impact
            </Action>
          )}
          <Action onClick={() => setFull(true)}>
            <Maximize2 size={13} /> Full code
          </Action>
          <Action onClick={() => openInEditor(shown.file, shown.start)}>
            <ExternalLink size={13} /> Open in VS Code
          </Action>
        </div>
      </header>

      {byRisk.length > 0 && (
        <div className="max-h-[32%] shrink-0 overflow-y-auto border-b border-line bg-risk/8">
          {byRisk.map(([code, list]) => (
            <div key={code} className="px-4 py-2.5">
              <p className="flex items-center gap-1.5 font-semibold text-risk">
                <TriangleAlert size={14} aria-hidden /> {RISK_TITLES[code]}
                <code className="ml-auto text-[10px] font-normal opacity-80">{code}</code>
              </p>
              {list.map((r) => (
                <button key={`${r.startLine}${r.message}`} type="button" onClick={() => onRange({ file: node.filePath, start: r.startLine, end: r.endLine })} className="mt-1 block text-left text-[12px] leading-snug text-text hover:text-white">
                  {r.message} <span className="text-accent">Line {r.startLine}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      <section className="min-h-0 flex-1 bg-ink" aria-label="Code">
        <CodePreview range={shown} version={index.graph.generatedAt} risky={shown.file === node.filePath ? risky : NONE} />
      </section>

      <div className="relative shrink-0 border-t border-line">
        {open && (
          <Splitter axis="y" label="Height of the details" value={height} min={90} max={(panel.current?.clientHeight ?? 700) - 260} onChange={setHeight} onReset={() => setHeight(DETAILS)} className="absolute inset-x-0 -top-1" />
        )}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[12px] font-semibold text-soft hover:text-text">
          <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
          Details
          {impact && <span className="ml-auto truncate font-normal text-faint">{impactLine(index, impact)}</span>}
        </button>
      </div>
      {open && (
      <div className="shrink-0 overflow-y-auto px-4 pb-4" style={{ height, maxHeight: '55%' }}>
        {impact && (
          <Block title="Affected if you change this" count={impact.pages.length + impact.endpoints.length + impact.functions.length}>
            {!impact.endpoints.length && !impact.pages.length && <p className="text-[12px] text-faint">No {entryNoun(index).one} depends on this.</p>}
            <Rows nodes={[...impact.pages, ...impact.endpoints]} limit={level === 'impact' ? 400 : 6} impact={impact} onGo={onGo} onMore={() => onImpact(node.id)} />
            {level === 'impact' && <Rows nodes={impact.functions} limit={400} impact={impact} onGo={onGo} onMore={() => {}} />}
          </Block>
        )}
        {metadata.callSites && (
          <Block title="Used at" count={metadata.callSites.length}>
            {metadata.callSites.map((s, i) => (
              <Item key={i} onClick={() => onRange({ file: s.filePath, start: s.line, end: s.endLine })} title={s.text}>
                <span className="truncate font-mono">{s.text}</span>
                <span className="ml-auto shrink-0 text-faint">{s.filePath.split('/').pop()}:{s.line}</span>
              </Item>
            ))}
          </Block>
        )}
        <Links title={usedBy} links={callers} onGo={onGo} empty={node.type === 'page' || (node.type === 'endpoint' && !callers.length) ? null : isComponent ? 'Nothing here shows this directly.' : 'Nothing calls this directly.'} />
        <Links title={uses} links={callees} onGo={onGo} empty={isCode(node) ? 'Calls nothing else in this folder.' : null} />
        {!!metadata.globalMiddleware?.length && (
          <Block title="Library middleware">
            <p className="font-mono text-[11.5px] text-soft">{metadata.globalMiddleware.join(', ')}</p>
          </Block>
        )}
        {!!metadata.props?.length && (
          <Block title="Props">
            <Values list={metadata.props} />
          </Block>
        )}
        {!!metadata.state?.length && (
          <Block title="Keeps" count={metadata.state.length}>
            {metadata.state.map((s) => <Hook key={`${s.line}${s.label}`} use={s} onJump={jump} />)}
          </Block>
        )}
        {!!metadata.effects?.length && (
          <Block title="Effects run" count={metadata.effects.length}>
            {metadata.effects.map((s, i) => <Hook key={i} use={s} onJump={jump} />)}
          </Block>
        )}
        {!!inputs?.length && (
          <Block title="Inputs">
            <Values list={inputs} />
          </Block>
        )}
        {!isComponent && (!!metadata.returns?.length || metadata.returnType) && (
          <Block title="Returns">
            {metadata.returnType && <p className="font-mono text-[11.5px] text-accent">{metadata.returnType}</p>}
            <Values list={metadata.returns ?? []} />
          </Block>
        )}
      </div>
      )}
      {full && <FullCode title={node.label} range={shown} version={index.graph.generatedAt} risky={shown.file === node.filePath ? risky : NONE} onClose={() => setFull(false)} />}
    </aside>
  );
}

const DETAILS = 230;

/** Headings for the two directions, in words that suit the item. */
function namesFor(node: GraphNode): [string, string] {
  if (node.type === 'endpoint') return ['Requested by', 'Request path'];
  if (node.type === 'page') return ['', 'Layouts, then the page'];
  if (node.type === 'state') return ['Read by', 'Provided by'];
  if (node.type === 'db' || node.type === 'external_api') return ['Used by', ''];
  return node.metadata.role === 'component' || node.metadata.role === 'hook' ? ['Used by', 'Uses'] : ['Incoming calls', 'Outgoing calls'];
}

const Hook = ({ use, onJump }: { use: HookUse; onJump: (line: number) => void }) => (
  <Item onClick={() => onJump(use.line)} title={`Line ${use.line}`}>
    <span className="min-w-0 truncate font-mono">{use.label}</span>
    <span className="ml-auto shrink-0 text-faint">line {use.line}</span>
  </Item>
);

function impactLine(index: GraphIndex, { pages, endpoints, functions }: Impact): string {
  const n = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  if (!pages.length && !endpoints.length && !functions.length) return 'nothing depends on this';
  return `used by ${reachOf(index, pages.length, endpoints.length)}, ${n(functions.length, index.components.length ? 'component or function' : 'function').replace('component or functions', 'components and functions')}`;
}

function Rows({ nodes, limit, impact, onGo, onMore }: { nodes: GraphNode[]; limit: number; impact: Impact; onGo: (n: GraphNode) => void; onMore: () => void }) {
  return (
    <>
      {nodes.slice(0, limit).map((n) => (
        <Item key={n.id} onClick={() => onGo(n)} title={`${n.label}\n${n.filePath}:${n.startLine}`}>
          <KindIcon kind={kindOf(n)} size={12} />
          <span className="min-w-0 truncate font-mono">{n.label}</span>
          {impact.possible.has(n.id) && <span className="ml-auto shrink-0 text-faint" title="Reached through a call that was matched by name">possibly</span>}
        </Item>
      ))}
      {nodes.length > limit && (
        <button type="button" onClick={onMore} className="py-1 text-[11.5px] text-accent hover:underline">
          Show all {nodes.length}
        </button>
      )}
    </>
  );
}

function FullCode({ title, range, version, risky, onClose }: { title: string; range: Range; version: string; risky: Set<number>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const openInEditor = useEditor();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label={`Code of ${title}`} className="m-auto h-[92vh] max-h-none w-[94vw] max-w-[1500px] flex-col overflow-hidden rounded-xl border border-line bg-ink p-0 text-text shadow-2xl backdrop:bg-black/60 open:flex">
      <header className="flex shrink-0 items-center gap-3 border-b border-line bg-panel px-4 py-2.5">
        <h2 className="min-w-0 truncate font-mono font-semibold">{title}</h2>
        <span className="min-w-0 truncate font-mono text-[12px] text-soft">{range.file}:{range.start}</span>
        <span className="ml-auto" />
        <Action onClick={() => openInEditor(range.file, range.start)}>
          <ExternalLink size={13} /> Open in VS Code
        </Action>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close" className="rounded p-1 hover:bg-raised">
          <X size={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1">
        <CodePreview range={range} version={version} risky={risky} around={400} />
      </div>
    </dialog>
  );
}

const NONE = new Set<number>();

interface Link {
  node: GraphNode;
  label: string;
  inferred: boolean;
}

function related(index: GraphIndex, node: GraphNode, side: 'in' | 'out'): Link[] {
  if (isEntry(node) && side === 'out') {
    const wiring = index.graph.edges.filter((e) => e.metadata?.endpointId === node.id);
    return (node.metadata.chain ?? []).flatMap((id) => {
      const target = index.nodes.get(id);
      return target ? [{ node: target, label: wiring.find((e) => e.target === id)?.label ?? '', inferred: false }] : [];
    });
  }
  const links = new Map<string, Link>();
  const add = (id: string, label: string, inferred: boolean) => {
    const other = index.nodes.get(id);
    if (other && !links.has(id)) links.set(id, { node: other, label, inferred });
  };
  if (side === 'in') {
    for (const e of index.entries) if (e.metadata.chain?.includes(node.id)) add(e.id, '', false);
    if (node.metadata.parentId) add(node.metadata.parentId, 'contains this loop', false);
  }
  for (const e of index[side].get(node.id) ?? []) add(side === 'in' ? e.source : e.target, e.label, !!e.metadata?.inferred);
  return [...links.values()];
}

const LIMIT = 40;

function Links({ title, links, onGo, empty }: { title: string; links: Link[]; onGo: (n: GraphNode) => void; empty: string | null }) {
  if (!links.length && !empty) return null;
  return (
    <Block title={title} count={links.length}>
      {!links.length && <p className="text-[12px] text-faint">{empty}</p>}
      {links.slice(0, LIMIT).map(({ node, label, inferred }) => (
        <Item key={node.id} onClick={() => onGo(node)} title={`${node.label}\n${node.filePath}:${node.startLine}`}>
          <KindIcon kind={kindOf(node)} size={12} />
          <span className="min-w-0 truncate font-mono">{node.label}</span>
          {inferred && <span className="shrink-0 text-faint" title="Matched by name, because the type could not be followed">by name</span>}
          <span className="ml-auto max-w-[45%] shrink-0 truncate font-mono text-faint">{label || subtitleOf(node)}</span>
        </Item>
      ))}
      {links.length > LIMIT && <p className="px-1.5 text-[11px] text-faint">and {links.length - LIMIT} more</p>}
    </Block>
  );
}

const Block = ({ title, count, children }: { title: string; count?: number; children: ReactNode }) => (
  <section className="pt-3">
    <h3 className="mb-1 text-[12px] font-semibold text-soft">
      {title}
      {count !== undefined && count > 0 && <span className="ml-1.5 font-normal text-faint tabular-nums">{count}</span>}
    </h3>
    {children}
  </section>
);

const Item = ({ onClick, title, children }: { onClick: () => void; title: string; children: ReactNode }) => (
  <button type="button" onClick={onClick} title={title} className="-mx-1.5 flex w-[calc(100%+12px)] items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11.5px] hover:bg-raised">
    {children}
  </button>
);

const Values = ({ list }: { list: string[] }) => (
  <ul className="flex flex-wrap gap-1">
    {list.map((v) => (
      <li key={v} className="max-w-full truncate rounded bg-raised px-1.5 py-0.5 font-mono text-[11px]" title={v}>
        {v}
      </li>
    ))}
  </ul>
);

const Action = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className="flex max-w-full items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-0.5 text-[12px] whitespace-nowrap hover:border-accent">
    {children}
  </button>
);

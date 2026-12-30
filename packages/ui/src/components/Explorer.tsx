import type { GraphNode } from '@loomi/analyzer/schema';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isEntry, type GraphIndex } from '../lib/graph-index';
import { kindOf } from '../lib/scene';
import { methodColor } from './Canvas';
import { KindIcon } from './KindIcon';

interface Props {
  index: GraphIndex;
  /** The endpoint, function or loop that is open. */
  active: string | null;
  riskOnly: boolean;
  onRiskOnly: (on: boolean) => void;
  onPick: (node: GraphNode) => void;
  /** Hidden rather than removed, so open sections and scroll position survive. */
  hidden: boolean;
}

export function Explorer({ index, active, riskOnly, onRiskOnly, onPick, hidden }: Props) {
  const { stats } = index.graph;
  const total = stats.risks.N_PLUS_ONE_LOOP + stats.risks.DEAD_FUNCTION + stats.risks.UNHANDLED_ASYNC;
  const risksOf = (n: GraphNode) => (isEntry(n) ? (index.pathRisks.get(n.id) ?? 0) : (n.metadata.risks?.length ?? 0));
  const keep = (list: GraphNode[]) => (riskOnly ? list.filter(risksOf) : list);

  const endpoints = keep(index.endpoints);
  const pages = keep(index.pages);
  const byName = (list: GraphNode[]) => keep(list).sort((a, b) => a.label.localeCompare(b.label));
  const components = useMemo(() => byName([...index.components]), [index, riskOnly]);
  const hooks = useMemo(() => byName(index.functions.filter((n) => n.metadata.role === 'hook')), [index, riskOnly]);
  const shared = useMemo(() => byName(index.graph.nodes.filter((n) => n.type === 'state')), [index, riskOnly]);
  const requests = useMemo(() => byName(index.components.length ? index.graph.nodes.filter((n) => n.type === 'external_api' && n.metadata.role === 'HTTP') : []), [index, riskOnly]);
  const functions = useMemo(() => byFile(keep(index.functions.filter((n) => n.metadata.role !== 'component' && n.metadata.role !== 'hook'))), [index, riskOnly]);
  const twins = useMemo(() => tellApart([...index.components, ...index.functions.filter((n) => n.metadata.role === 'hook'), ...index.graph.nodes.filter((n) => n.type === 'state')]), [index]);
  const named = (n: GraphNode) => (
    <Row key={n.id} node={n} active={active === n.id} risks={risksOf(n)} onPick={onPick}>
      <KindIcon kind={kindOf(n)} size={12} />
      <span className="truncate font-mono text-[11.5px]">{n.label}</span>
      {twins.has(n.id) && <span className="min-w-0 shrink-[2] truncate text-[11px] text-faint">{twins.get(n.id)}</span>}
    </Row>
  );
  const loops = useMemo(() => byFile(keep(index.loops)), [index, riskOnly]);

  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!hidden) nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [hidden]);

  return (
    <nav ref={nav} hidden={hidden} aria-label="Code explorer" className="flex h-full min-h-0 flex-col border-r border-line bg-panel">
      <label className="flex cursor-pointer items-center gap-2 border-b border-line px-3 py-2.5">
        <input type="checkbox" checked={riskOnly} onChange={(e) => onRiskOnly(e.target.checked)} className="accent-risk" />
        <span className="flex-1">Show warnings only</span>
        <span className={`rounded px-1.5 text-[11px] tabular-nums ${total ? 'bg-risk/15 text-risk' : 'bg-raised text-soft'}`}>{total}</span>
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {index.pages.length > 0 && (
          <Section title="Pages" count={pages.length} empty="No page reaches a warning.">
            {pages.map((n, i) => (
              <Fragment key={n.id}>
                {n.metadata.app && n.metadata.app !== pages[i - 1]?.metadata.app && <p className="truncate px-7 pt-1.5 pb-0.5 text-[11px] text-faint" title={n.metadata.app}>{n.metadata.app}</p>}
                {named(n)}
              </Fragment>
            ))}
          </Section>
        )}
        {index.components.length > 0 && <Section title="Components" count={components.length} empty="No warnings here.">{components.map(named)}</Section>}
        {hooks.length > 0 && <Section title="Hooks" count={hooks.length} empty="">{hooks.map(named)}</Section>}
        {shared.length > 0 && <Section title="Shared state" count={shared.length} empty="">{shared.map(named)}</Section>}
        {requests.length > 0 && <Section title="API requests" count={requests.length} empty="">{requests.map(named)}</Section>}
        {(index.endpoints.length > 0 || !index.components.length) && <Section title="API endpoints" count={endpoints.length} empty={riskOnly ? 'No endpoint reaches a warning.' : 'No Express, Fastify, Hono or Next.js routes found.'}>
          {endpoints.map((n) => (
            <Row key={n.id} node={n} active={active === n.id} risks={risksOf(n)} onPick={onPick}>
              <span className="w-[46px] shrink-0 font-mono text-[10px] font-semibold" style={{ color: methodColor(n.metadata.httpMethod) }}>
                {n.metadata.httpMethod}
              </span>
              <span className="truncate font-mono text-[11.5px]" dir="rtl">
                <bdi>{n.metadata.route}</bdi>
              </span>
            </Row>
          ))}
        </Section>}
        <Section title={index.endpoints.length || !index.components.length ? 'Functions and services' : 'Functions'} count={functions.count} empty={riskOnly ? 'No warnings here.' : 'No functions found.'}>
          <Files groups={functions.files} open={riskOnly} active={active} risksOf={risksOf} onPick={onPick} />
        </Section>
        <Section title="Loops" count={loops.count} empty={riskOnly ? 'No loop has a warning.' : 'No loops found.'}>
          <Files groups={loops.files} open={riskOnly} active={active} risksOf={risksOf} onPick={onPick} />
        </Section>
      </div>
    </nav>
  );
}

function byFile(nodes: GraphNode[]) {
  const files = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    const list = files.get(n.filePath);
    if (list) list.push(n);
    else files.set(n.filePath, [n]);
  }
  for (const list of files.values()) list.sort((a, b) => a.startLine - b.startLine);
  return { count: nodes.length, files: [...files].sort(([a], [b]) => a.localeCompare(b)) };
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <h2 className="sticky top-0 z-10 bg-panel">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 px-2 pt-3 pb-1.5 text-left font-semibold hover:text-white">
          <ChevronRight size={14} className={`text-faint transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
          <span className="flex-1">{title}</span>
          <span className="pr-1 text-[11px] font-normal text-faint tabular-nums">{count}</span>
        </button>
      </h2>
      {open && (count ? children : <p className="px-7 py-1 text-[12px] text-faint">{empty}</p>)}
    </section>
  );
}

function Files(props: { groups: [string, GraphNode[]][]; open: boolean; active: string | null; risksOf: (n: GraphNode) => number; onPick: (n: GraphNode) => void }) {
  return props.groups.map(([file, nodes]) => <FileGroup key={file} file={file} nodes={nodes} {...props} />);
}

function FileGroup({ file, nodes, open: forced, active, risksOf, onPick }: { file: string; nodes: GraphNode[]; open: boolean; active: string | null; risksOf: (n: GraphNode) => number; onPick: (n: GraphNode) => void }) {
  const holdsActive = nodes.some((n) => n.id === active);
  const [open, setOpen] = useState(forced || holdsActive);
  useEffect(() => {
    if (forced || holdsActive) setOpen(true);
  }, [forced, holdsActive]);
  const risks = nodes.reduce((sum, n) => sum + risksOf(n), 0);
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={file} className="flex w-full items-center gap-1.5 py-1 pr-3 pl-5 text-left text-[12px] text-soft hover:bg-raised">
        <ChevronRight size={12} className={`shrink-0 text-faint transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="min-w-0 flex-1 truncate" dir="rtl">
          <bdi>{file}</bdi>
        </span>
        {risks > 0 && !open && <TriangleAlert size={12} className="shrink-0 text-risk" aria-label={`${risks} warnings`} />}
        <span className="text-[11px] text-faint tabular-nums">{nodes.length}</span>
      </button>
      {open &&
        nodes.map((n) => (
          <Row key={n.id} node={n} indent active={active === n.id} risks={risksOf(n)} onPick={onPick}>
            <KindIcon kind={kindOf(n)} size={12} />
            <span className="truncate font-mono text-[11.5px]">{n.label}</span>
          </Row>
        ))}
    </div>
  );
}

function Row({ node, active, indent, risks, onPick, children }: { node: GraphNode; active: boolean; indent?: boolean; risks: number; onPick: (n: GraphNode) => void; children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <button
      ref={ref}
      type="button"
      aria-current={active || undefined}
      title={node.label}
      onClick={() => onPick(node)}
      className={`flex w-full items-center gap-2 py-1 pr-3 text-left ${indent ? 'pl-10' : 'pl-7'} ${active ? 'bg-accent/15 text-white' : 'text-text hover:bg-raised'}`}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {risks > 0 && <TriangleAlert size={12} className="shrink-0 text-risk" aria-label={`${risks} warning${risks > 1 ? 's' : ''}`} />}
    </button>
  );
}

/** For items that share a name: the first folder or file in which their paths differ, by id. */
function tellApart(nodes: GraphNode[]): Map<string, string> {
  const groups = new Map<string, GraphNode[]>();
  for (const n of nodes) groups.set(n.label, [...(groups.get(n.label) ?? []), n]);
  const hints = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const paths = group.map((n) => n.filePath.split('/'));
    const at = paths[0]!.findIndex((part, i) => paths.some((p) => p[i] !== part));
    const folder = (i: number) => paths[i]![at] ?? paths[i]!.at(-1)!;
    const file = (i: number) => (at < 0 || folder(i) === paths[i]!.at(-1) ? '' : `${folder(i)} … `) + paths[i]!.at(-1)!;
    // As short as possible: the folder, else the file, else the line as well.
    const ways = [...(at < 0 ? [] : [folder]), file, (i: number) => `${file(i)}:${group[i]!.startLine}`];
    group.forEach((n, i) => hints.set(n.id, (ways.find((way) => group.every((_, j) => j === i || way(j) !== way(i))) ?? ways.at(-1)!)(i)));
  }
  return hints;
}

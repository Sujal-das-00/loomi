import type { FlowGraph, FlowKind, GraphEdge, GraphNode, StepChange, StepChanges } from '@loomi/analyzer/schema';
import { bodyBehind, type GraphIndex, type Scope } from './graph-index';

/** What a card looks like. Colors for each live in `KINDS`. */
export type Kind = 'page' | 'component' | 'hook' | 'state' | 'request' | 'endpoint' | 'middleware' | 'function' | 'db' | 'external' | 'loop' | 'branch' | 'step' | 'try' | 'exit' | 'error';

export const KINDS: Record<Kind, { color: string; name: string }> = {
  page: { color: '#2dd4bf', name: 'Page' },
  component: { color: '#a3e635', name: 'Component' },
  hook: { color: '#e879f9', name: 'Hook' },
  state: { color: '#f472b6', name: 'Shared state' },
  request: { color: '#22d3ee', name: 'API request' },
  endpoint: { color: '#2dd4bf', name: 'Endpoint' },
  middleware: { color: '#fb923c', name: 'Middleware' },
  function: { color: '#60a5fa', name: 'Function / service' },
  db: { color: '#a78bfa', name: 'Database / queue' },
  external: { color: '#94a3b8', name: 'Outside service' },
  loop: { color: '#e2c05c', name: 'Loop' },
  branch: { color: '#f472b6', name: 'Branch' },
  step: { color: '#7c8ba1', name: 'Step' },
  try: { color: '#5eead4', name: 'try / finally' },
  exit: { color: '#4ade80', name: 'Return' },
  error: { color: '#f87171', name: 'Error path' },
};
export const RISK_COLOR = '#fbbf24';

export interface Card {
  id: string;
  kind: Kind;
  title: string;
  subtitle: string;
  /** Number of warnings. */
  risks: number;
  method?: string;
  awaits?: boolean;
  /** Set while reviewing changes. */
  change?: StepChange;
  /** Marked by its edge alone, for when every card would carry the same tag. */
  untagged?: boolean;
  /** Name of the function that a double-click goes into. */
  opens?: string;
  width: number;
  height: number;
}

export interface Wire {
  id: string;
  source: string;
  target: string;
  label: string;
  color: string;
  dashed: boolean;
}

export interface Scene {
  key: string;
  cards: Card[];
  wires: Wire[];
  focus: string;
  hidden: number;
  direction: 'auto' | 'TB';
}

const CARD_HEIGHT = 54;
const widthOf = (title: string, subtitle: string) =>
  Math.round(Math.min(320, Math.max(150, 60 + Math.max(title.length * 7.9, subtitle.length * 6.7))));

/** A path on a backend that is not part of this folder, as opposed to another company's service. */
const isRequest = (n: GraphNode) => n.type === 'external_api' && n.label.startsWith('/');

export function kindOf(n: GraphNode): Kind {
  switch (n.type) {
    case 'endpoint':
    case 'page':
    case 'state':
    case 'middleware':
    case 'db':
    case 'loop':
    case 'branch':
      return n.type;
    case 'external_api':
      return isRequest(n) ? 'request' : 'external';
    default:
      return n.metadata.role === 'component' || n.metadata.role === 'hook' ? n.metadata.role : 'function';
  }
}

export const fileName = (path: string) => path.split('/').pop() ?? path;

export function subtitleOf(n: GraphNode): string {
  if (n.type === 'db') return n.metadata.role ?? 'Database';
  if (n.type === 'page') return [n.metadata.app, n.metadata.framework].filter(Boolean).join(' · ');
  if (n.type === 'state') return n.metadata.role ?? 'Shared state';
  if (isRequest(n)) return 'API request';
  if (n.type === 'external_api') return n.metadata.role === 'HTTP' ? 'HTTP request' : 'Outside service';
  if (n.type === 'endpoint') return n.metadata.framework ?? 'endpoint';
  return `${fileName(n.filePath)}:${n.startLine}`;
}

/** Long qualified names keep the part that tells functions apart. */
export function shortLabel(n: GraphNode): string {
  if (n.type === 'endpoint' || n.type === 'page') return n.metadata.route ?? n.label;
  if (n.label.length <= 34 || / /.test(n.label)) return n.label;
  return n.label.split('.').slice(-1)[0]!;
}

/** How a card names itself: `<Card>`, `save()` or `/products`. */
export function titleOf(n: GraphNode): string {
  const name = shortLabel(n);
  if (n.metadata.role === 'component') return `<${name}>`;
  return (n.type === 'function' || n.type === 'service') && !/ |\.[cm]?[jt]sx?$/.test(n.label) ? `${name}()` : name;
}

function wireColor(e: GraphEdge): string {
  if (e.type === 'uses_state') return KINDS.state.color;
  if (e.type === 'calls' && e.label === 'renders') return KINDS.component.color;
  if (e.type === 'routes_to') return KINDS.endpoint.color;
  if (e.type === 'reads_db' || e.type === 'writes_db') return KINDS.db.color;
  if (e.type === 'data_flow') return KINDS.external.color;
  if (e.type === 'contains') return '#475569';
  return KINDS.function.color;
}

export function graphScene(index: GraphIndex, scope: Scope, focus: string, level: string, changes?: Map<string, 'added' | 'changed'>): Scene {
  const cards = scope.ids
    .map((id) => index.nodes.get(id))
    .filter((n): n is GraphNode => !!n)
    .map((n): Card => {
      const method = n.type === 'endpoint' ? n.metadata.httpMethod : undefined;
      const title = titleOf(n);
      const subtitle = subtitleOf(n);
      return {
        id: n.id,
        kind: kindOf(n),
        title,
        subtitle,
        method,
        change: changes?.get(n.id),
        opens: n.type === 'state' || n.type === 'page' ? n.label : bodyBehind(index, n.id)?.label,
        risks: n.metadata.risks?.length ?? 0,
        width: widthOf(method ? `${method} ${title}` : title, subtitle) + (changes?.has(n.id) ? 62 : 0),
        height: CARD_HEIGHT,
      };
    });
  const wires = scope.edges.map(
    (e): Wire => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.type === 'contains' ? (index.nodes.get(e.source)?.metadata.role === 'component' ? 'inside' : 'creates') : e.label,
      color: wireColor(e),
      dashed: !!e.metadata?.inferred || e.type === 'contains',
    }),
  );
  return { key: `${level}:${focus}`, cards, wires, focus, hidden: scope.hidden, direction: 'auto' };
}

const FLOW_KIND: Record<FlowKind, Kind> = {
  entry: 'function',
  step: 'step',
  call: 'function',
  loop: 'loop',
  branch: 'branch',
  try: 'try',
  catch: 'error',
  finally: 'try',
  return: 'exit',
  throw: 'error',
};

/** `steps`: how the function differs from an older version, while reviewing. */
export function flowScene(index: GraphIndex, flow: FlowGraph, steps?: StepChanges): Scene {
  const allNew = !!steps && flow.nodes.every((n) => n.kind === 'entry' || steps.now[n.id] === 'added');
  const cards = flow.nodes.map((n): Card => {
    const lines = n.startLine === n.endLine ? `line ${n.startLine}` : `lines ${n.startLine}–${n.endLine}`;
    const touch = n.touches === 'db' ? ' · database' : n.touches ? ' · request' : '';
    const kind = n.touches && n.kind === 'call' ? (n.touches === 'db' ? 'db' : 'external') : FLOW_KIND[n.kind];
    const subtitle = lines + touch;
    const opens = n.callsId === flow.functionId ? undefined : bodyBehind(index, n.callsId)?.label;
    return {
      id: n.id,
      kind,
      title: n.label,
      subtitle,
      awaits: n.awaits,
      opens,
      change: steps?.now[n.id],
      untagged: allNew,
      risks: n.risks.length,
      width: widthOf(n.label, subtitle) + (opens ? 20 : 0) + (steps?.now[n.id] && !allNew ? 62 : 0),
      height: CARD_HEIGHT,
    };
  });
  const wires = flow.edges.map(
    (e): Wire => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.label,
      color: e.label === 'on error' ? KINDS.error.color : e.back ? KINDS.loop.color : '#7c8ba1',
      dashed: !!e.back,
    }),
  );
  return { key: `flow:${flow.functionId}`, cards, wires, focus: flow.nodes[0]?.id ?? '', hidden: 0, direction: 'TB' };
}

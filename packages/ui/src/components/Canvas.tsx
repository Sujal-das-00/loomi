import {
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Box, CornerDownRight, Maximize, Minus, MoveRight, Plus, Square, TriangleAlert } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import { frame, ISO_MATRIX, type Placed, type PlacedCard, type PlacedWire } from '../lib/layout';
import { KINDS, RISK_COLOR, type Kind } from '../lib/scene';
import { ChangeTag } from './ChangeTag';
import { KindIcon } from './KindIcon';

type CardNode = Node<{ card: PlacedCard; iso: boolean; selected: boolean; dim: boolean; stepInto: boolean }, 'card'>;
type WireEdge = Edge<{ wire: PlacedWire; lit: boolean; dim: boolean; moving: boolean }, 'wire'>;

const METHOD_COLORS: Record<string, string> = { GET: '#60a5fa', POST: '#2dd4bf', PUT: '#fb923c', PATCH: '#fb923c', DELETE: '#f87171' };
export const methodColor = (method?: string) => METHOD_COLORS[method ?? ''] ?? '#94a3b8';

const CardView = memo(({ data }: NodeProps<CardNode>) => {
  const { card, iso, selected, dim, stepInto } = data;
  const style = {
    '--kind': KINDS[card.kind].color,
    width: card.width,
    height: card.height,
    ...(iso && { position: 'absolute', left: 0, top: card.width / 2, transformOrigin: '0 0', transform: ISO_MATRIX }),
  } as CSSProperties;
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button
        type="button"
        data-selected={selected}
        data-risk={card.risks > 0}
        data-change={card.change}
        data-iso={iso}
        className={`card flex items-center gap-2.5 rounded-lg px-3 text-left ${dim ? 'opacity-45' : ''}`}
        style={style}
        title={card.opens ? `${card.title}\nDouble-click to open ${card.opens}` : card.title}
        aria-label={`${KINDS[card.kind].name}: ${card.method ?? ''} ${card.title}${card.change ? `, ${card.change === 'added' ? 'new' : card.change}` : ''}${card.risks ? `, ${card.risks} warning(s)` : ''}`}
      >
        <KindIcon kind={card.kind} size={17} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[13px] leading-tight font-semibold">
            {card.method && <span style={{ color: methodColor(card.method) }}>{card.method} </span>}
            {card.title}
          </span>
          <span className="mt-1 block truncate font-mono text-[11px] leading-tight text-soft">
            {card.subtitle}
            {card.awaits && <span className="text-accent"> · await</span>}
          </span>
        </span>
        {card.change && !card.untagged && <ChangeTag change={card.change} />}
        {card.risks > 0 && <TriangleAlert size={15} color={RISK_COLOR} className="shrink-0" aria-hidden />}
        {stepInto && <CornerDownRight size={14} className="shrink-0 text-faint" aria-hidden />}
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
});

const WireView = memo(({ data }: EdgeProps<WireEdge>) => {
  if (!data) return null;
  const { wire, lit, dim, moving } = data;
  return (
    <>
      <g opacity={dim ? 0.25 : 1}>
        {lit && <path d={wire.path} fill="none" stroke={wire.color} strokeWidth={7} opacity={0.18} />}
        <path d={wire.path} fill="none" stroke={wire.color} strokeWidth={lit ? 2.2 : 1.5} opacity={lit ? 1 : 0.7} strokeDasharray={wire.dashed ? '5 4' : undefined} />
        {moving && <path d={wire.path} fill="none" stroke="#fff" strokeWidth={2.4} opacity={0.75} className="wire-moving" />}
        <path d="M-8,-4.5 L0,0 L-8,4.5 Z" fill={wire.color} transform={`translate(${wire.tip.x},${wire.tip.y}) rotate(${wire.tip.angle})`} />
      </g>
      {wire.label && (
        <EdgeLabelRenderer>
          <span
            className="pointer-events-auto absolute max-w-[170px] truncate rounded border bg-panel px-1.5 py-px font-mono text-[11px] text-soft"
            style={{
              transform: `translate(-50%, -50%) translate(${wire.labelAt.x}px, ${wire.labelAt.y}px)`,
              borderColor: `${wire.color}66`,
              opacity: dim ? 0.3 : 1,
              zIndex: 5,
            }}
            title={wire.label}
          >
            {wire.label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const nodeTypes = { card: CardView };
const edgeTypes = { wire: WireView };

/** The canvas floor. React Flow's own background cannot be skewed. */
function Grid({ iso }: { iso: boolean }) {
  const { x, y, zoom } = useViewport();
  const id = useId();
  const flat = iso ? `matrix(0.866 0.5 -0.866 0.5 0 0)` : '';
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <pattern id={id} width={48} height={48} patternUnits="userSpaceOnUse" patternTransform={`translate(${x} ${y}) scale(${zoom}) ${flat}`}>
        <path d="M48 0H0V48" fill="none" stroke={iso ? '#2b4160' : '#1f3049'} strokeWidth={iso ? 1.2 : 0.8} />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

interface Props {
  placed: Placed | null;
  selected: string | null;
  iso: boolean;
  moving: boolean;
  onIso: (iso: boolean) => void;
  onMoving: (moving: boolean) => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  /** A card to bring into view when it is not. */
  reveal?: string | null;
  children?: ReactNode;
}

export function Canvas({ placed, selected, iso, moving, onIso, onMoving, onSelect, onOpen, reveal, children }: Props) {
  const flow = useReactFlow();
  const box = useRef<HTMLDivElement>(null);
  const { zoom } = useViewport();

  const fit = useCallback(
    (animate: boolean) => {
      const el = box.current;
      if (!el || !placed) return;
      void flow.setViewport(frame(placed, { width: el.clientWidth, height: el.clientHeight }), { duration: animate ? 250 : 0 });
    },
    [flow, placed],
  );
  const key = placed?.key;
  const size = placed?.cards.length;
  const room = placed?.room;
  useEffect(() => {
    const id = requestAnimationFrame(() => fit(false));
    return () => cancelAnimationFrame(id);
    // Only a different drawing or canvas size should move the camera, not a selection.
  }, [key, size, room]);
  useEffect(() => {
    const el = box.current;
    const card = reveal && placed?.cards.find((c) => c.id === reveal);
    if (!el || !card) return;
    const v = flow.getViewport();
    const left = card.x * v.zoom + v.x;
    const top = card.y * v.zoom + v.y;
    if (left >= 0 && top >= 0 && left + card.boxWidth * v.zoom <= el.clientWidth && top + card.boxHeight * v.zoom <= el.clientHeight - 60) return;
    void flow.setCenter(card.x + card.boxWidth / 2, card.y + card.boxHeight / 2, { zoom: v.zoom, duration: 250 });
  }, [reveal]);

  const nodes = useMemo<CardNode[]>(() => {
    if (!placed) return [];
    const near = new Set<string>(selected ? [selected] : []);
    for (const w of placed.wires) {
      if (w.source === selected) near.add(w.target);
      if (w.target === selected) near.add(w.source);
    }
    const dimming = !!selected && placed.cards.some((c) => c.id === selected) && placed.focus !== selected;
    return placed.cards.map((card) => ({
      id: card.id,
      type: 'card',
      position: { x: card.x, y: card.y },
      width: card.boxWidth,
      height: card.boxHeight,
      // Cards further down the screen stand in front.
      zIndex: iso ? Math.round(card.y + card.boxHeight) : 1,
      style: { pointerEvents: iso ? 'none' : 'all' },
      data: { card, iso, selected: card.id === selected, dim: dimming && !near.has(card.id), stepInto: !!card.opens && placed.key.startsWith('flow:') },
    }));
  }, [placed, selected, iso]);

  const edges = useMemo<WireEdge[]>(() => {
    if (!placed) return [];
    const dimming = !!selected && placed.cards.some((c) => c.id === selected) && placed.focus !== selected;
    return placed.wires.map((wire) => {
      const lit = wire.source === selected || wire.target === selected;
      return { id: wire.id, source: wire.source, target: wire.target, type: 'wire', data: { wire, lit, dim: dimming && !lit, moving } };
    });
  }, [placed, selected, moving]);

  const kinds = useMemo(() => [...new Set(placed?.cards.map((c) => c.kind))], [placed]);
  const hasRisk = placed?.cards.some((c) => c.risks);

  return (
    <div ref={box} className={`relative h-full min-w-0 overflow-hidden bg-ink ${iso ? 'iso' : ''}`}>
      <Grid iso={iso} />
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDoubleClick={(_, node) => onOpen(node.id)}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
        minZoom={0.15}
        maxZoom={2.5}
        attributionPosition="bottom-center"
        style={{ background: 'transparent' }}
      />
      {children}
      {placed && (
        <>
          <ul className="max-[900px]:hidden pointer-events-none absolute bottom-3 left-3 flex max-w-[min(55%,calc(100%-290px))] flex-wrap gap-x-3 gap-y-1 rounded-md bg-ink/80 px-2 py-1 text-[11px] text-soft" aria-label="Legend">
            {kinds.map((k: Kind) => (
              <li key={k} className="flex items-center gap-1.5">
                <KindIcon kind={k} size={12} />
                {KINDS[k].name}
              </li>
            ))}
            {hasRisk && (
              <li className="flex items-center gap-1.5">
                <TriangleAlert size={12} color={RISK_COLOR} aria-hidden /> Warning
              </li>
            )}
          </ul>
          <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border border-line bg-panel p-1 shadow-lg">
            <Tool label={iso ? 'Switch to flat 2D' : 'Switch to isometric 3D'} on={iso} onClick={() => onIso(!iso)}>
              {iso ? <Square size={14} /> : <Box size={14} />}
              <span>{iso ? '2D' : '3D'}</span>
            </Tool>
            <Tool label="Animate data flow" on={moving} onClick={() => onMoving(!moving)}>
              <MoveRight size={14} />
              <span>Flow</span>
            </Tool>
            <span className="mx-1 h-4 w-px bg-line" />
            <Tool label="Zoom out" onClick={() => void flow.zoomOut({ duration: 120 })}>
              <Minus size={14} />
            </Tool>
            <span className="w-9 text-center text-[11px] text-soft tabular-nums">{Math.round(zoom * 100)}%</span>
            <Tool label="Zoom in" onClick={() => void flow.zoomIn({ duration: 120 })}>
              <Plus size={14} />
            </Tool>
            <Tool label="Fit to screen" onClick={() => fit(true)}>
              <Maximize size={14} />
            </Tool>
          </div>
        </>
      )}
    </div>
  );
}

function Tool({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      className={`flex h-7 min-w-7 items-center justify-center gap-1.5 rounded px-1.5 text-[11px] hover:bg-raised ${on ? 'bg-accent/15 text-accent' : 'text-soft'}`}
    >
      {children}
    </button>
  );
}

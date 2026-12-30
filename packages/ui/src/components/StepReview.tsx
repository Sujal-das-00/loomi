import type { ChangedFile, ChangedFunction, ChangedRisk, FlowGraph, FlowNode } from '@loomi/analyzer/schema';
import { ReactFlowProvider } from '@xyflow/react';
import { ChevronLeft, ChevronRight, Network, Radar } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { functionDiff } from '../lib/function-diff';
import type { GraphIndex } from '../lib/graph-index';
import { place } from '../lib/layout';
import { useNarrow, useSaved } from '../lib/layout-prefs';
import { useRoom } from '../lib/room';
import { flowScene } from '../lib/scene';
import { Canvas } from './Canvas';
import { loadSource } from './CodePreview';
import { FunctionDiffView } from './DiffView';
import { Splitter } from './Splitter';

interface Props {
  index: GraphIndex;
  file: ChangedFile;
  fn: ChangedFunction;
  risks: ChangedRisk[];
  onImpact: (id: string) => void;
  /** Goes into the function that a step calls. */
  onInside: (id: string) => void;
}

const WORDS = { added: 'new', changed: 'changed', moved: 'moved' } as const;
const DRAWN = 250;
const codeWidth = () => Math.round(Math.max(360, window.innerWidth * 0.4));
const codeHeight = () => Math.round(window.innerHeight * 0.42);

/** One changed function: its steps on the left with the new ones marked, its code on the right. */
export function StepReview({ index, file, fn, risks, onImpact, onInside }: Props) {
  const node = index.nodes.get(fn.id)!;
  const version = index.graph.generatedAt;
  const [data, setData] = useState<{ id: string; flow: FlowGraph; source: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [iso, setIso] = useState(false);
  const [moving, setMoving] = useState(false);
  const [stage, room] = useRoom();
  const narrow = useNarrow();
  const [width, setWidth] = useSaved('review-code', codeWidth);
  const [height, setHeight] = useSaved('review-code-height', codeHeight);

  useEffect(() => {
    let live = true;
    setError(null);
    setSelected(null);
    Promise.all([api.flow(fn.id), loadSource(version, fn.filePath)]).then(
      ([flow, source]) => live && setData({ id: fn.id, flow, source }),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [fn, version]);

  const ready = data?.id === fn.id ? data : null;
  const steps = fn.steps!;
  /** In reading order. In a new function every step is new, so only those with a warning are worth a stop. */
  const stops = useMemo(() => {
    const nodes = ready?.flow.nodes ?? [];
    return fn.change === 'added' ? nodes.filter((n) => n.risks.length && n.kind !== 'loop') : nodes.filter((n) => steps.now[n.id]);
  }, [ready, fn]);
  const placed = useMemo(() => {
    if (!ready) return null;
    const scene = flowScene(index, ready.flow, steps);
    // A long function opens at its first change instead of at the top.
    return place({ ...scene, focus: stops[0]?.id ?? scene.focus }, iso, room);
  }, [ready, index, steps, stops, iso, room]);
  const hunk = useMemo(() => ready && functionDiff(file, ready.source, node.startLine, node.endLine), [ready, file, node]);

  const step = ready?.flow.nodes.find((n) => n.id === selected) ?? null;
  const at = stops.findIndex((n) => n.id === selected);
  const select = (id: string | null) => setSelected(id === selected ? null : id);
  const move = (by: number) => {
    const next = at < 0 ? (by > 0 ? 0 : stops.length - 1) : (at + by + stops.length) % stops.length;
    setSelected(stops[next]!.id);
  };
  const pickLine = (line: number) => {
    const around = (n: FlowNode) => n.kind !== 'entry' && n.startLine <= line && line <= n.endLine;
    const inner = ready?.flow.nodes.filter(around).sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine))[0];
    if (inner) select(inner.id);
  };
  const open = (id: string) => {
    const target = ready?.flow.nodes.find((n) => n.id === id)?.callsId;
    if (target && target !== fn.id && index.nodes.has(target)) onInside(target);
  };

  const grid = narrow
    ? { gridTemplateRows: `minmax(0,1fr) min(${height}px, calc(100% - 160px))` }
    : { gridTemplateColumns: `minmax(0,1fr) min(${width}px, calc(100% - 300px))` };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-panel px-4 py-1.5 text-[12px]">
        <p className="min-w-0 text-soft">{summary(fn)}</p>
        {stops.length > 0 && (
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={() => move(-1)} aria-label="Previous step to check" title="Previous step to check" className="rounded border border-line p-0.5 hover:border-accent">
              <ChevronLeft size={14} />
            </button>
            <button type="button" onClick={() => move(1)} aria-label="Next step to check" title="Next step to check" className="rounded border border-line p-0.5 hover:border-accent">
              <ChevronRight size={14} />
            </button>
            <span className="ml-1 text-faint tabular-nums" role="status">
              {at < 0 ? `${stops.length} to check` : `${at + 1} of ${stops.length}`}
            </span>
          </div>
        )}
        <div className="ml-auto flex shrink-0 gap-1.5">
          <button type="button" onClick={() => onInside(fn.id)} title="Open these steps on the map" className="flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 hover:border-accent">
            <Network size={13} aria-hidden /> Open on the map
          </button>
          <button type="button" onClick={() => onImpact(fn.id)} title={`See what depends on ${fn.label}`} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 hover:border-accent">
            <Radar size={13} aria-hidden /> See impact
          </button>
        </div>
      </div>
      <div className="grid min-h-0 flex-1" style={grid}>
        <section ref={stage} aria-label={`Steps of ${fn.label}`} className="min-h-0 min-w-0">
          <ReactFlowProvider>
            <Canvas placed={placed} selected={selected} iso={iso} moving={moving} onIso={setIso} onMoving={setMoving} onSelect={select} onOpen={open} reveal={selected}>
              {!placed && <p className="absolute inset-0 grid place-items-center p-8 text-center text-soft">{error ?? 'Reading the function…'}</p>}
              {ready && ready.flow.nodes.length > DRAWN && (
                <p className="absolute top-3 left-3 rounded-md border border-line bg-panel px-3 py-1.5 text-[12px] text-soft">This function is too long to draw in full. Check the end of its code yourself.</p>
              )}
            </Canvas>
          </ReactFlowProvider>
        </section>
        <div className={`relative min-h-0 min-w-0 ${narrow ? 'border-t border-line' : 'border-l border-line'}`}>
          <Splitter
            axis={narrow ? 'y' : 'x'}
            label={narrow ? 'Height of the code' : 'Width of the code'}
            value={narrow ? height : width}
            min={narrow ? 140 : 300}
            max={narrow ? window.innerHeight - 330 : window.innerWidth - 560}
            onChange={narrow ? setHeight : setWidth}
            onReset={() => (narrow ? setHeight(codeHeight()) : setWidth(codeWidth()))}
            className={narrow ? 'absolute inset-x-0 -top-1' : 'absolute inset-y-0 -left-1'}
          />
          {hunk ? (
            <FunctionDiffView key={fn.id} path={fn.filePath} name={fn.label} hunk={hunk} risks={risks} active={step && step.kind !== 'entry' ? { start: step.startLine, end: step.endLine } : step ? { start: step.startLine, end: step.startLine } : null} onPick={pickLine} />
          ) : (
            <p className="p-4 text-faint">{error ?? 'Loading the code…'}</p>
          )}
        </div>
      </div>
    </div>
  );
}

function summary(fn: ChangedFunction): string {
  const { now, removed } = fn.steps!;
  if (fn.change === 'added') return 'This whole function is new.';
  const count = (change: keyof typeof WORDS) => Object.values(now).filter((c) => c === change).length;
  const parts = (['added', 'changed', 'moved'] as const).filter(count).map((c) => `${count(c)} ${WORDS[c]}`);
  if (removed.length) parts.push(`${removed.length} removed`);
  if (!parts.length) return 'No step is marked. The function may only have moved within the file. If not, check the coloured lines for a changed nested function, break or continue.';
  const total = Object.keys(now).length + removed.length;
  return `${parts.join(', ')} ${total === 1 ? 'step' : 'steps'}.`;
}

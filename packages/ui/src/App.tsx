import type { CodeGraph, FlowGraph, GitInfo, GraphNode, Review } from '@loomi/analyzer/schema';
import { ChevronRight, EyeOff, Info, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Canvas } from './components/Canvas';
import type { Range } from './components/CodePreview';
import { Explorer } from './components/Explorer';
import { Inspector } from './components/Inspector';
import { OpenFolder, rememberFolder } from './components/OpenFolder';
import { ReviewScreen } from './components/ReviewScreen';
import { Splitter } from './components/Splitter';
import { TopBar, type ExportKind } from './components/TopBar';
import { api } from './lib/api';
import { EditorContext, type OpenInEditor } from './lib/editor';
import { download, toMermaid, toSvg } from './lib/export';
import { bodyBehind, buildIndex, defaultEntry, defaultFunction, endpointScope, functionScope, hasBody, impactScope, isCode, isEntry, type GraphIndex } from './lib/graph-index';
import { place, type Room } from './lib/layout';
import { flowScene, graphScene, type Scene } from './lib/scene';
import { useNarrow, useSaved } from './lib/layout-prefs';
import { extend, useView, type Level, type View } from './lib/view';

export function App() {
  const [graph, setGraph] = useState<CodeGraph | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const index = useMemo(() => (graph ? buildIndex(graph) : null), [graph]);
  useEffect(() => {
    api.graph().then(setGraph, (e: Error) => setFailure(e.message));
  }, []);

  if (!index) {
    return (
      <main className="grid h-full place-items-center p-8 text-center">
        <p className={failure ? 'max-w-md text-red-300' : 'text-soft'} role="status">
          {failure ?? 'Loading the map…'}
        </p>
      </main>
    );
  }
  return <Studio index={index} onGraph={setGraph} />;
}

type MapView = View & { level: Level };

const sideSize = () => Math.round(Math.max(340, Math.min(720, window.innerWidth * 0.38)));
const drawerSize = () => Math.round(window.innerHeight * 0.55);

/** Canvas space available for a drawing, in coarse steps so small resizes do not re-layout. */
function useRoom(): [RefObject<HTMLElement | null>, Room] {
  const ref = useRef<HTMLElement>(null);
  const [room, setRoom] = useState<Room>({ width: 600, height: 600 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const step = (v: number) => Math.max(200, Math.round(v / 80) * 80);
    const measure = () => {
      const next = { width: step(el.clientWidth), height: step(el.clientHeight) };
      setRoom((old) => (old.width === next.width && old.height === next.height ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, room];
}

/** The view to open first, or when the URL points at something that no longer exists. */
function startView(index: GraphIndex): MapView | null {
  const entry = defaultEntry(index);
  if (entry) return { level: 'endpoint', id: entry };
  const fn = defaultFunction(index);
  return fn ? { level: 'function', id: fn } : null;
}

function Studio({ index, onGraph }: { index: GraphIndex; onGraph: (graph: CodeGraph) => void }) {
  const { view: hashView, trail, go } = useView();
  const fallback = useMemo(() => startView(index), [index]);
  /** The map stays loaded behind a review, on the view it was left on. */
  const [lastMap, setLastMap] = useState<MapView | null>(null);
  const reviewing = hashView?.level === 'review' ? hashView.id : null;
  const wanted = (reviewing ? lastMap : hashView) as MapView | null;
  const view = wanted && index.nodes.has(wanted.id) ? wanted : fallback;
  const drill = useCallback((to: View) => go(to, extend(trail, reviewing ? hashView : view, to)), [go, trail, reviewing, hashView, view]);

  const [selected, setSelected] = useState<string | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [flow, setFlow] = useState<FlowGraph | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [iso, setIso] = useState(false);
  const [moving, setMoving] = useState(false);
  const [riskOnly, setRiskOnly] = useState(false);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lastEndpoint, setLastEndpoint] = useState<string | null>(null);

  const level = view?.level ?? 'endpoint';
  const viewId = view?.id ?? null;
  const version = index.graph.generatedAt;

  // A new view clears leftovers from the old one.
  useEffect(() => {
    setRange(null);
    setShowAll(false);
    if (level === 'endpoint' && viewId) setLastEndpoint(viewId);
    if (viewId) setLastMap({ level, id: viewId });
  }, [level, viewId]);

  useEffect(() => {
    if (level !== 'flow' || !viewId) return;
    let live = true;
    setFlowError(null);
    api.flow(viewId).then(
      (f) => live && setFlow(f),
      (e: Error) => live && setFlowError(e.message),
    );
    return () => {
      live = false;
    };
  }, [level, viewId, version]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // ---- Reviewing changes
  const [info, setInfo] = useState<GitInfo | null>(null);
  const [compared, setCompared] = useState<{ base: string; review: Review } | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  /** The file being read, kept so that coming back from the map returns to it. */
  const [reviewFile, setReviewFile] = useState<string | null>(null);
  const run = useRef(0);
  const compare = useCallback(
    async (asked: string) => {
      const mine = ++run.current;
      const live = () => run.current === mine;
      setComparing(true);
      setReviewError(null);
      try {
        const git = await api.git();
        if (!live()) return;
        setInfo(git);
        if (git.problem) return;
        // With nothing uncommitted, the latest commit is the most useful thing to look at.
        const base = asked !== 'auto' ? asked : git.uncommitted || !git.commits[1] ? 'HEAD' : git.commits[1].sha;
        const next = await api.review(base);
        if (!live()) return;
        onGraph(next.graph);
        setCompared({ base, review: next.review });
      } catch (e) {
        if (live()) setReviewError((e as Error).message);
      } finally {
        if (live()) setComparing(false);
      }
    },
    [onGraph],
  );
  useEffect(() => {
    if (!reviewing) return;
    if (compared && (reviewing === 'auto' || compared.base === reviewing)) return setReviewError(null);
    void compare(reviewing);
  }, [reviewing, compared]);
  /** Opened from the top bar: files may have changed since last time, so look again. */
  const startReview = () => {
    setCompared(null);
    setReviewFile(null);
    go({ level: 'review', id: 'auto' });
  };
  const changes = useMemo(() => {
    if (!compared) return undefined;
    const map = new Map<string, 'added' | 'changed'>();
    for (const f of compared.review.functions) if (f.change !== 'removed') map.set(f.id, f.change);
    for (const e of compared.review.endpoints) if (e.change !== 'removed') map.set(e.id, e.change === 'added' ? 'added' : 'changed');
    return map;
  }, [compared]);

  const activeFlow = level === 'flow' && flow?.functionId === viewId ? flow : null;
  const scene = useMemo<Scene | null>(() => {
    if (!viewId) return null;
    if (level === 'flow') return activeFlow && flowScene(index, activeFlow);
    const scope = (level === 'endpoint' ? endpointScope : level === 'impact' ? impactScope : functionScope)(index, viewId, showAll);
    return graphScene(index, scope, viewId, level, changes);
  }, [index, level, viewId, showAll, activeFlow, changes]);
  const narrow = useNarrow();
  const [side, setSide] = useSaved('side', sideSize);
  const [drawer, setDrawer] = useSaved('drawer', drawerSize);
  const wideBar = useSaved<boolean>('explorer', () => true);
  const smallBar = useSaved<boolean>('explorer-narrow', () => true);
  const [sidebar, setSidebar] = narrow ? smallBar : wideBar;
  useEffect(() => {
    const toggle = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'b' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      setSidebar(!sidebar);
    };
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, [sidebar, narrow]);
  const columns = narrow
    ? { gridTemplateColumns: `${sidebar ? '180px ' : ''}minmax(0,1fr)`, gridTemplateRows: `minmax(0,1fr) min(${drawer}px, calc(100% - 170px))` }
    : { gridTemplateColumns: `${sidebar ? 'clamp(180px,18vw,290px) ' : ''}minmax(0,1fr) min(${side}px, calc(100vw - 500px))` };
  const [stage, room] = useRoom();
  const placed = useMemo(() => scene && place(scene, iso, room), [scene, iso, room]);

  const onCanvas = !!selected && !!scene?.cards.some((c) => c.id === selected);
  const step = level === 'flow' && onCanvas ? (activeFlow?.nodes.find((n) => n.id === selected) ?? null) : null;
  const shownStep = step?.kind === 'entry' ? null : step;
  const detail = (level === 'flow' ? undefined : onCanvas ? index.nodes.get(selected!) : undefined) ?? (viewId ? index.nodes.get(viewId) : undefined);
  const crumb = viewId ? index.nodes.get(viewId) : undefined;

  const select = (id: string) => {
    setSelected(id);
    setRange(null);
  };

  /** Opens whatever view explains a node best. */
  const openNode = useCallback(
    (node: GraphNode, move: (to: View) => void) => {
      setSelected(node.id);
      setRange(null);
      if (isEntry(node)) move({ level: 'endpoint', id: node.id });
      else if (node.type === 'loop') move({ level: 'flow', id: node.metadata.parentId! });
      else move({ level: 'function', id: node.id });
    },
    [],
  );
  /** From the explorer or search: a fresh start. */
  const pick = useCallback((node: GraphNode) => openNode(node, go), [openNode, go]);
  /** From something on screen: one step further along the trail. */
  const follow = useCallback((node: GraphNode) => openNode(node, drill), [openNode, drill]);
  const showImpact = (id: string) => {
    setSelected(null);
    setRange(null);
    drill({ level: 'impact', id });
  };
  const inspect = useCallback(
    (id: string) => {
      const node = index.nodes.get(id);
      if (!node) return;
      if (node.type === 'loop' || node.type === 'state') return follow(node);
      const target = bodyBehind(index, id);
      if (!target) {
        setToast(node.type === 'db' || node.type === 'external_api' ? `${node.label} is outside this code, so there is nothing inside to show.` : `${node.label} has no steps to show.`);
        return;
      }
      setSelected(null);
      setRange(null);
      drill({ level: 'flow', id: target.id });
    },
    [index, drill, follow],
  );
  const openCard = (id: string) => {
    if (level !== 'flow') {
      const node = index.nodes.get(id);
      const isOpen = id === viewId;
      // Inside a component is what it shows and uses. Its steps are one more double-click away.
      if (node && !isOpen && (node.metadata.role === 'component' || node.type === 'page' || (node.type === 'endpoint' && level === 'endpoint'))) return follow(node);
      return inspect(id);
    }
    const callee = activeFlow?.nodes.find((n) => n.id === id)?.callsId;
    if (callee && callee !== viewId && bodyBehind(index, callee)) return inspect(callee);
    select(id);
    setToast('This step does not call another function in this project.');
  };

  const changeLevel = (next: Level) => {
    if (next === level) {
      if (reviewing && view) go(view);
      return;
    }
    if (next === 'endpoint') {
      // Prefer an endpoint that runs the function being looked at.
      const runs = viewId ? index.entries.filter((e) => index.servedBy.get(viewId)?.includes(e.id)) : [];
      const via = runs.find((e) => e.metadata.chain?.at(-1) === viewId) ?? runs[0];
      const id = via?.id ?? (lastEndpoint && index.nodes.has(lastEndpoint) ? lastEndpoint : defaultEntry(index));
      if (!id) return setToast('This folder has no pages or API endpoints to show.');
      return drill({ level: next, id });
    }
    const candidates = [onCanvas ? selected : null, viewId, crumb?.metadata.chain?.at(-1) ?? null, defaultFunction(index) ?? null];
    const target = candidates.map((id) => (id ? index.nodes.get(id) : undefined)).find((n) => n && (next === 'flow' ? hasBody(n) : isCode(n) || n.type === 'state' || (next === 'impact' && (n.type === 'db' || n.type === 'external_api'))));
    if (!target) return setToast('Choose a function first.');
    setSelected(null);
    drill({ level: next, id: target.id });
  };

  const scan = async (path?: string) => {
    setBusy(true);
    setError(null);
    try {
      const before = index.graph.stats;
      const next = await api.scan(path);
      const s = next.stats;
      if (next.root !== index.graph.root) {
        go(null);
        setSelected(null);
        setLastEndpoint(null);
        setRiskOnly(false);
      }
      rememberFolder(next.root);
      onGraph(next);
      setCompared(null); // It described the code as it was.
      if (next.root !== index.graph.root) setReviewFile(null);
      setInfo(null);
      setOpening(false);
      const sum = (r: typeof s.risks) => r.DEAD_FUNCTION + r.N_PLUS_ONE_LOOP + r.UNHANDLED_ASYNC;
      const change = path ? '' : sum(s.risks) === sum(before.risks) ? ', same warnings as before' : `, warnings ${sum(before.risks)} → ${sum(s.risks)}`;
      setToast(`Mapped ${s.files} files in ${(s.durationMs / 1000).toFixed(1)}s${change}.`);
    } catch (e) {
      const message = (e as Error).message;
      if (opening) setError(message);
      else setToast(message);
    } finally {
      setBusy(false);
    }
  };

  const onExport = async (kind: ExportKind) => {
    if (!scene || !placed || !crumb) return;
    const name = `${index.graph.name}-${crumb.label}`.replace(/[^\w.-]+/g, '-').slice(0, 80);
    if (kind === 'svg') download(`${name}.svg`, toSvg(placed, crumb.label), 'image/svg+xml');
    else if (kind === 'mermaid') download(`${name}.mmd`, toMermaid(scene, placed.direction), 'text/plain');
    else {
      try {
        await navigator.clipboard.writeText(toMermaid(scene, placed.direction));
        setToast('Mermaid diagram copied.');
      } catch {
        setToast('The browser blocked the clipboard. Use Download Mermaid instead.');
      }
    }
  };

  const openInEditor = useCallback<OpenInEditor>((file, line) => {
    setToast('Opening in VS Code…');
    api.open(file, line).then(
      () => setToast(`Opened ${file.split('/').pop()}:${line} in VS Code.`),
      (e: Error) => setToast(e.message),
    );
  }, []);

  const [notice, setNotice] = useState(true);
  useEffect(() => setNotice(true), [version]);

  return (
    <EditorContext value={openInEditor}>
    <div className="grid h-full grid-rows-[auto_minmax(0,1fr)]">
      <TopBar index={index} level={level} busy={busy || comparing} canExport={!!placed && !reviewing} reviewing={!!reviewing} sidebar={sidebar} onSidebar={() => setSidebar(!sidebar)} onReview={() => (reviewing ? view && go(view) : startReview())} onLevel={changeLevel} onPick={pick} onOpenFolder={() => setOpening(true)} onRescan={() => (reviewing ? void compare(compared?.base ?? reviewing) : void scan())} onExport={(k) => void onExport(k)} />
      <div className="relative min-h-0">
      <div inert={!!reviewing} className={`grid h-full ${narrow ? '[&>nav]:row-span-2' : ''}`} style={columns}>
        <Explorer index={index} active={level === 'flow' && selected && index.nodes.get(selected)?.type === 'loop' ? selected : viewId} riskOnly={riskOnly} onRiskOnly={setRiskOnly} onPick={pick} hidden={!sidebar} />
        <main ref={stage} className="min-h-0 min-w-0">
          <Canvas placed={placed} selected={selected} iso={iso} moving={moving} onIso={setIso} onMoving={setMoving} onSelect={select} onOpen={openCard}>
            {crumb && (
              <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-3">
                <Trail index={index} trail={trail} current={crumb.label} level={level} isPage={crumb.type === 'page'} onGo={(v, i) => go(v, trail.slice(0, i))} />
                {scene && (scene.hidden > 0 || showAll) && (
                  <button type="button" onClick={() => setShowAll(!showAll)} title="Shared helpers and distant calls are left out to keep this readable" className="pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 text-[12px] text-soft hover:border-accent">
                    <EyeOff size={12} aria-hidden /> {showAll ? 'Hide helpers' : `${scene.hidden} hidden, show all`}
                  </button>
                )}
              </div>
            )}
            {!placed && (
              <div className="absolute inset-0 grid place-items-center p-8 text-center text-soft">
                {level === 'flow' && viewId ? (
                  <p>{flowError ?? 'Reading the function…'}</p>
                ) : (
                  <div>
                    <p className="mb-3">
                      {index.graph.stats.files ? 'No functions or endpoints found in this folder.' : 'No JavaScript or TypeScript files found in this folder.'}
                    </p>
                    <button type="button" onClick={() => setOpening(true)} className="rounded-md bg-accent px-4 py-2 font-semibold text-ink">
                      Open another folder
                    </button>
                  </div>
                )}
              </div>
            )}
            {notice && index.graph.notices.length > 0 && (
              <div className="absolute top-12 left-3 flex max-w-md items-start gap-2 rounded-md border border-line bg-panel px-3 py-2 text-[12px] text-soft">
                <Info size={14} className="mt-px shrink-0" aria-hidden />
                <div>{index.graph.notices.map((n) => <p key={n}>{n}</p>)}</div>
                <button type="button" onClick={() => setNotice(false)} aria-label="Dismiss" className="rounded p-0.5 hover:bg-raised">
                  <X size={13} />
                </button>
              </div>
            )}
          </Canvas>
        </main>
        <div className={`relative min-h-0 min-w-0 ${narrow ? 'border-t border-line' : 'border-l border-line'}`}>
        <Splitter
          axis={narrow ? 'y' : 'x'}
          label={narrow ? 'Height of the code panel' : 'Width of the code panel'}
          value={narrow ? drawer : side}
          min={narrow ? 180 : 300}
          max={narrow ? window.innerHeight - 240 : window.innerWidth - 520}
          onChange={narrow ? setDrawer : setSide}
          onReset={() => (narrow ? setDrawer(drawerSize()) : setSide(sideSize()))}
          className={narrow ? 'absolute inset-x-0 -top-1' : 'absolute inset-y-0 -left-1'}
        />
        {detail ? (
          <Inspector index={index} node={detail} step={shownStep} range={range} onRange={setRange} onGo={follow} onInspect={inspect} onImpact={showImpact} level={level} />
        ) : (
          <aside className="bg-panel" />
        )}
        </div>
      </div>
      {reviewing && (
        <ReviewScreen
          index={index}
          info={info}
          base={compared && (reviewing === 'auto' || compared.base === reviewing) ? compared.base : reviewing === 'auto' ? null : reviewing}
          review={compared?.review ?? null}
          busy={comparing}
          error={reviewError}
          path={reviewFile}
          onPath={setReviewFile}
          onBase={(ref) => {
            setReviewFile(null);
            go({ level: 'review', id: ref });
          }}
          onImpact={showImpact}
          onEndpoint={follow}
          onClose={() => view && go(view)}
          sidebar={sidebar}
        />
      )}
      </div>
      {opening && (
        <OpenFolder
          current={index.graph.root}
          busy={busy}
          error={error}
          onOpen={(p) => void scan(p)}
          onClose={() => {
            setOpening(false);
            setError(null);
          }}
        />
      )}
      <div role="status" className="pointer-events-none fixed bottom-16 left-1/2 z-50 -translate-x-1/2">
        {toast && <p className="rounded-md border border-line bg-raised px-4 py-2 shadow-2xl">{toast}</p>}
      </div>
    </div>
    </EditorContext>
  );
}

const LEVEL_NAMES: Record<Level, string> = { endpoint: 'Request path', function: 'Callers and calls', flow: 'Inside', impact: 'Affected by changing' };

/** How you got here. Each step is a way back. */
function Trail({ index, trail, current, level, isPage, onGo }: { index: GraphIndex; trail: View[]; current: string; level: Level; isPage: boolean; onGo: (view: View, at: number) => void }) {
  const steps = trail.map((view, at) => ({ view, at, label: view.level === 'review' ? 'Changes' : index.nodes.get(view.id)?.label })).filter((s) => s.label);
  const shown = steps.length > 3 ? [steps[0]!, null, ...steps.slice(-2)] : steps;
  return (
    <nav aria-label="How you got here" className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-md bg-ink/85 px-2 py-1 text-[12px] text-soft">
      {!steps.length && <span className="shrink-0">{isPage ? 'Page' : LEVEL_NAMES[level]}</span>}
      {!steps.length && <ChevronRight size={12} className="shrink-0 text-faint" aria-hidden />}
      {shown.map((s, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {s ? (
            <button type="button" onClick={() => onGo(s.view, s.at)} title={`Back to ${s.label}`} className="min-w-6 truncate font-mono text-accent hover:underline">
              {s.label}
            </button>
          ) : (
            <span title={steps.slice(1, -2).map((x) => x.label).join(' › ')}>…</span>
          )}
          <ChevronRight size={12} className="shrink-0 text-faint" aria-hidden />
        </span>
      ))}
      <span className="min-w-12 truncate font-mono text-text" aria-current="page">{current}</span>
      {level === 'impact' && steps.length > 0 && <span className="shrink-0">(impact)</span>}
    </nav>
  );
}

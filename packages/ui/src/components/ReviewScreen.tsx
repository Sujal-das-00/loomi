import type { ChangedFile, ChangedFunction, GitInfo, GraphNode, Review } from '@loomi/analyzer/schema';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ExternalLink, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useEditor } from '../lib/editor';
import { entryNoun, impactOf, reachOf, type GraphIndex, type Impact } from '../lib/graph-index';
import { kindOf } from '../lib/scene';
import { ChangeTag } from './ChangeTag';
import { DiffView, isGenerated } from './DiffView';
import { KindIcon } from './KindIcon';
import { StepReview } from './StepReview';

/** What is open: a file, and one of its functions. `null` is the whole file, and nothing means the function most worth a look. */
export interface ReviewSpot {
  path: string;
  fn?: string | null;
}

interface Props {
  index: GraphIndex;
  info: GitInfo | null;
  /** What the code is compared with: `HEAD`, a commit or `branch:name`. */
  base: string | null;
  review: Review | null;
  busy: boolean;
  error: string | null;
  /** What is open, or null for the summary. */
  spot: ReviewSpot | null;
  onSpot: (spot: ReviewSpot | null) => void;
  /** Leaves for the steps of a function on the map. */
  onInside: (id: string) => void;
  onBase: (ref: string) => void;
  onImpact: (id: string) => void;
  onEndpoint: (node: GraphNode) => void;
  onClose: () => void;
  /** The file list, folded away with the same button as the explorer. */
  sidebar: boolean;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const CODE = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/;

export function ReviewScreen({ index, info, base, review, busy, error, spot, onSpot, onInside, onBase, onImpact, onEndpoint, onClose, sidebar }: Props) {
  const [viewed, setViewed] = useViewed(index.graph.root);
  const path = spot?.path ?? null;
  const setPath = (next: string | null) => onSpot(next === null ? null : { path: next });
  const file = review?.files.find((f) => f.path === path) ?? null;
  const fresh = useMemo(() => review?.risks.filter((r) => r.change === 'new' && r.filePath === path) ?? [], [review, path]);
  /** Changed functions whose steps can be drawn next to their code. */
  const drawn = useMemo(() => (file && review && !file.truncated ? functionsIn(file, review).filter((f) => f.steps && index.nodes.has(f.id)) : []), [file, review, index]);
  const fn = spot?.fn === null ? null : (drawn.find((f) => f.id === spot?.fn) ?? drawn.find((f) => fresh.some((r) => r.nodeId === f.id)) ?? drawn[0] ?? null);
  const groups = useMemo(() => {
    const files = review?.files ?? [];
    return [
      { title: 'Code', files: files.filter((f) => CODE.test(f.path) && !isGenerated(f.path)) },
      { title: 'Other files', files: files.filter((f) => !CODE.test(f.path) || isGenerated(f.path)) },
    ].filter((g) => g.files.length);
  }, [review]);
  const ordered = groups.flatMap((g) => g.files);
  const impacts = useMemo(() => {
    const map = new Map<string, Impact>();
    for (const f of review?.functions ?? []) if (index.nodes.has(f.id)) map.set(f.id, impactOf(index, [f.id]));
    return map;
  }, [review, index]);
  const done = ordered.filter((f) => viewed.has(f)).length;
  const move = (by: number) => setPath(ordered[ordered.findIndex((f) => f.path === path) + by]?.path ?? null);

  return (
    <section aria-label="Review changes" className={`absolute inset-0 z-30 grid bg-ink ${sidebar ? 'grid-cols-[clamp(200px,24vw,330px)_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)]'}`}>
      <nav aria-label="Changed files" hidden={!sidebar} className="flex min-h-0 flex-col border-r border-line bg-panel">
        <div className="border-b border-line px-3 py-2.5">
          <button type="button" onClick={onClose} className="mb-2 flex items-center gap-1 text-[12px] text-accent hover:underline">
            <ArrowLeft size={13} aria-hidden /> Back to the map
          </button>
          {!info?.problem && (
            <label className="block text-[12px] text-soft">
              Show changes since
              <BasePicker info={info} value={base} busy={busy} onChange={onBase} />
            </label>
          )}
        </div>
        {review && ordered.length > 0 && (
          <div className="min-h-0 flex-1 overflow-y-auto pb-6">
            <button type="button" aria-current={!file || undefined} onClick={() => setPath(null)} className={`flex w-full items-center px-3 py-2 text-left font-semibold ${file ? 'hover:bg-raised' : 'bg-accent/15 text-white'}`}>
              Summary
              <span className="ml-auto text-[11px] font-normal text-faint tabular-nums">{done} of {ordered.length} viewed</span>
            </button>
            {groups.map((g) => (
              <div key={g.title}>
                <h2 className="px-3 pt-3 pb-1 text-[12px] font-semibold text-soft">{g.title}</h2>
                {g.files.map((f) => (
                  <FileRow key={f.path} file={f} active={f === file} viewed={viewed.has(f)} risky={review.risks.some((r) => r.change === 'new' && r.filePath === f.path)} onPick={() => setPath(f.path)} />
                ))}
              </div>
            ))}
          </div>
        )}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-col">
        {error || info?.problem ? (
          <Message>{error ?? info?.problem}</Message>
        ) : busy || !review ? (
          <Message>Comparing versions…</Message>
        ) : !ordered.length ? (
          <Message>Nothing changed since “{review.base.subject}”. Choose an earlier commit or a branch to compare with.</Message>
        ) : file ? (
          <>
            <FileHeader index={index} file={file} review={review} impacts={impacts} viewed={viewed.has(file)} onViewed={(on) => setViewed(file, on)} drawn={drawn} fn={fn} onFn={(id) => onSpot({ path: file.path, fn: id })} onImpact={onImpact} onMove={move} last={file === ordered.at(-1)} />
            {fn ? (
              <StepReview index={index} file={file} fn={fn} risks={fresh} onImpact={onImpact} onInside={(id) => (drawn.some((f) => f.id === id && f !== fn) ? onSpot({ path: file.path, fn: id }) : onInside(id))} />
            ) : (
              <DiffView key={file.path} file={file} risks={fresh} />
            )}
          </>
        ) : (
          <Summary index={index} review={review} impacts={impacts} onFile={(at, id) => onSpot({ path: at, fn: id })} onImpact={onImpact} onEndpoint={onEndpoint} />
        )}
      </div>
    </section>
  );
}

const Message = ({ children }: { children: ReactNode }) => (
  <div role="status" className="grid flex-1 place-items-center p-8 text-center text-soft">
    <p className="max-w-md">{children}</p>
  </div>
);

function BasePicker({ info, value, busy, onChange }: { info: GitInfo | null; value: string | null; busy: boolean; onChange: (ref: string) => void }) {
  const known = value === 'HEAD' || info?.commits.some((c) => c.sha === value) || info?.branches.some((b) => `branch:${b}` === value);
  return (
    <select value={value ?? ''} disabled={busy || !info} onChange={(e) => onChange(e.target.value)} className="mt-1 block h-8 w-full rounded-md border border-line bg-ink px-2 text-[12.5px] text-text">
      {!value && <option value="">Loading…</option>}
      {value && !known && <option value={value}>{value.replace(/^branch:/, '').slice(0, 40)}</option>}
      <option value="HEAD">The last commit ({plural(info?.uncommitted ?? 0, 'uncommitted file')})</option>
      {!!info?.branches.length && (
        <optgroup label="Leaving a branch">
          {info.branches.map((b) => <option key={b} value={`branch:${b}`}>{b}</option>)}
        </optgroup>
      )}
      {(info?.commits.length ?? 0) > 1 && (
        <optgroup label="An earlier commit">
          {info!.commits.slice(1).map((c) => <option key={c.sha} value={c.sha}>{c.sha.slice(0, 7)} {c.subject.slice(0, 60)} ({c.when})</option>)}
        </optgroup>
      )}
    </select>
  );
}

const LETTER = { added: ['A', 'text-add'], deleted: ['D', 'text-del'], modified: ['M', 'text-sky-300'], renamed: ['R', 'text-risk'] } as const;

function FileRow({ file, active, viewed, risky, onPick }: { file: ChangedFile; active: boolean; viewed: boolean; risky: boolean; onPick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const [letter, color] = LETTER[file.status];
  return (
    <button ref={ref} type="button" aria-current={active || undefined} onClick={onPick} title={`${file.path} (${file.status})`} className={`flex w-full items-center gap-2 px-3 py-1 text-left ${active ? 'bg-accent/15 text-white' : 'hover:bg-raised'}`}>
      <span className={`w-3 shrink-0 font-mono text-[11px] font-semibold ${color}`} aria-label={file.status}>{letter}</span>
      <span className={`min-w-0 flex-1 truncate font-mono text-[11.5px] ${viewed ? 'text-faint' : ''}`} dir="rtl">
        <bdi>{file.path}</bdi>
      </span>
      {risky && <TriangleAlert size={12} className="shrink-0 text-risk" aria-label="New warning" />}
      {viewed ? <Check size={13} className="shrink-0 text-accent" aria-label="Viewed" /> : <Counts file={file} />}
    </button>
  );
}

const Counts = ({ file }: { file: ChangedFile }) => (
  <span className="shrink-0 text-[11px] tabular-nums">
    {file.additions > 0 && <span className="text-add">+{file.additions}</span>} {file.deletions > 0 && <span className="text-del">-{file.deletions}</span>}
  </span>
);

const functionsIn = (file: ChangedFile, review: Review) =>
  review.functions.filter((f) => f.filePath === file.path || (f.change === 'removed' && f.filePath === file.oldPath)).sort((a, b) => a.startLine - b.startLine);

function FileHeader({ index, file, review, impacts, viewed, onViewed, drawn, fn, onFn, onImpact, onMove, last }: { index: GraphIndex; file: ChangedFile; review: Review; impacts: Map<string, Impact>; viewed: boolean; onViewed: (on: boolean) => void; drawn: ChangedFunction[]; fn: ChangedFunction | null; onFn: (id: string | null) => void; onImpact: (id: string) => void; onMove: (by: number) => void; last: boolean }) {
  const openInEditor = useEditor();
  const firstLine = file.hunks[0]?.lines.find((l) => l.kind === 'add')?.new ?? file.hunks[0]?.lines.find((l) => l.new)?.new ?? 1;
  const functions = functionsIn(file, review);
  const outside = file.topLevel && file.status !== 'added';
  return (
    <header className="shrink-0 border-b border-line bg-panel px-4 py-2.5">
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 truncate font-mono text-[13px] font-semibold" title={file.path}>
          {file.oldPath && <span className="font-normal text-faint">{file.oldPath} → </span>}
          {file.path}
        </h1>
        <Counts file={file} />
        <button type="button" onClick={() => openInEditor(file.path, firstLine)} disabled={file.status === 'deleted'} title={file.status === 'deleted' ? 'This file was deleted' : 'Open the first change in VS Code'} className="ml-auto flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-0.5 text-[12px] hover:border-accent">
          <ExternalLink size={13} aria-hidden /> <span>Open<span className="max-[900px]:sr-only"> in VS Code</span></span>
        </button>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[12px]">
          <input type="checkbox" checked={viewed} onChange={(e) => onViewed(e.target.checked)} className="accent-accent" /> Viewed
        </label>
        <button type="button" onClick={() => onMove(-1)} aria-label="Previous file" title="Previous" className="shrink-0 rounded border border-line p-1 hover:border-accent">
          <ChevronLeft size={14} />
        </button>
        <button type="button" onClick={() => onMove(1)} disabled={last} aria-label="Next file" title="Next" className="shrink-0 rounded border border-line p-1 hover:border-accent">
          <ChevronRight size={14} />
        </button>
      </div>
      {(functions.length > 0 || outside) && (
        <ul className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto" aria-label="Functions changed in this file">
          {functions.map((f) => (
            <li key={`${f.change}${f.id}`} className="max-w-full min-w-0">
              <FunctionChip index={index} fn={f} impact={impacts.get(f.id)} active={f === fn} onOpen={drawn.includes(f) ? () => onFn(f.id) : impacts.has(f.id) ? () => onImpact(f.id) : undefined} />
            </li>
          ))}
          {drawn.length > 0 && (
            <li>
              <button type="button" aria-pressed={!fn} onClick={() => onFn(null)} title={outside ? 'Imports, constants, route setup or tests changed too. Their effect is not traced.' : 'All the changes in this file as text'} className={`rounded-md border px-1.5 py-0.5 text-[12px] ${fn ? 'border-line bg-ink hover:border-accent' : 'border-accent bg-accent/15 text-white'}`}>
                Whole file{outside && <span className="text-faint"> · also changed outside these functions</span>}
              </button>
            </li>
          )}
          {!drawn.length && outside && (
            <li className="px-1 py-0.5 text-[12px] text-soft" title="Imports, constants, route setup or tests. Their effect is not traced.">
              {functions.length ? 'Also changed' : 'Changed'} outside any mapped function
            </li>
          )}
        </ul>
      )}
    </header>
  );
}

function FunctionChip({ index, fn, impact, active, onOpen }: { index: GraphIndex; fn: ChangedFunction; impact?: Impact; active: boolean; onOpen?: () => void }) {
  const inside = (
    <>
      <ChangeTag change={fn.change} />
      <span className="min-w-0 truncate font-mono">{fn.label}</span>
      {impact && <span className="shrink-0 text-faint">{reachOf(index, impact.pages.length, impact.endpoints.length)}</span>}
    </>
  );
  const look = `flex max-w-full items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[12px] ${active ? 'border-accent bg-accent/15 text-white' : 'border-line bg-ink'}`;
  // A removed function is not on the map any more.
  return onOpen ? (
    <button type="button" aria-pressed={active} onClick={onOpen} title={fn.steps ? `See the steps of ${fn.label} beside its code` : `See what depends on ${fn.label}`} className={`${look} hover:border-accent`}>{inside}</button>
  ) : (
    <span className={look}>{inside}</span>
  );
}

function Summary({ index, review, impacts, onFile, onImpact, onEndpoint }: { index: GraphIndex; review: Review; impacts: Map<string, Impact>; onFile: (path: string, fn?: string | null) => void; onImpact: (id: string) => void; onEndpoint: (node: GraphNode) => void }) {
  const { files, functions, endpoints, risks } = review;
  const lines = files.filter((f) => !isGenerated(f.path)).reduce((n, f) => ({ add: n.add + f.additions, del: n.del + f.deletions }), { add: 0, del: 0 });
  const fresh = risks.filter((r) => r.change === 'new');
  const fixed = risks.filter((r) => r.change === 'fixed');

  /** Existing endpoints and pages whose behaviour may differ, with the changed functions they run. */
  const affected = useMemo(() => {
    const listed = new Set(endpoints.map((e) => e.id));
    const map = new Map<string, { node: GraphNode; via: string[]; sure: boolean }>();
    for (const f of functions) {
      const impact = impacts.get(f.id);
      for (const node of [...(impact?.pages ?? []), ...(impact?.endpoints ?? [])]) {
        if (listed.has(node.id)) continue;
        const entry = map.get(node.id) ?? { node, via: [], sure: false };
        entry.via.push(f.label);
        entry.sure ||= !impact!.possible.has(node.id);
        map.set(node.id, entry);
      }
    }
    return [...map.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || a.node.label.localeCompare(b.node.label));
  }, [review, impacts]);
  const noun = entryNoun(index);
  const reach = (f: ChangedFunction) => (impacts.get(f.id)?.pages.length ?? 0) + (impacts.get(f.id)?.endpoints.length ?? 0);
  const count = (type: string) => affected.filter((a) => a.node.type === type).length + endpoints.filter((e) => e.type === type).length;
  const ranked = useMemo(() => [...functions].sort((a, b) => reach(b) - reach(a) || a.label.localeCompare(b.label)), [review, impacts]);
  const outside = files.filter((f) => f.topLevel && f.status !== 'added');

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 py-5">
        <h1 className="text-[17px] font-semibold">Changes since “{review.base.subject}”</h1>
        <p className="mt-1 text-soft">
          {plural(files.length, 'file')}, <span className="text-add">+{lines.add}</span> <span className="text-del">-{lines.del}</span> lines without generated files, {plural(functions.length, 'function')}, {reachOf(index, count('page'), count('endpoint'))} affected.
        </p>

        {fresh.length > 0 && (
          <Part title="New warnings" count={fresh.length}>
            {fresh.map((r, i) => (
              <Line key={i} onClick={() => onFile(r.filePath, r.nodeId)}>
                <TriangleAlert size={13} className="shrink-0 text-risk" aria-hidden />
                <span className="shrink-0 font-mono">{r.label}</span>
                <span className="min-w-0 truncate text-soft" title={r.risk.message}>{r.risk.message}</span>
              </Line>
            ))}
          </Part>
        )}
        {endpoints.length > 0 && (
          <Part title={`${noun.many[0]!.toUpperCase()}${noun.many.slice(1)} added, removed or rewired`} count={endpoints.length}>
            {endpoints.map((e) => {
              const node = index.nodes.get(e.id);
              const verb = e.type === 'page' ? ['no longer uses', 'now uses'] : ['no longer runs', 'now runs'];
              return (
                <Line key={`${e.change}${e.id}`} onClick={node && (() => onEndpoint(node))}>
                  <ChangeTag change={e.change} />
                  {index.pages.length > 0 && <KindIcon kind={e.type === 'page' ? 'page' : 'endpoint'} size={13} />}
                  <span className="shrink-0 font-mono">{e.label}</span>
                  {node?.metadata.app && <span className="shrink-0 text-[12px] text-faint">{node.metadata.app}</span>}
                  {e.change === 'rewired' && (
                    <span className="min-w-0 truncate font-mono text-[12px]">
                      {e.lost.length > 0 && <span className="text-del">{verb[0]} {e.lost.join(', ')}</span>}
                      {e.lost.length > 0 && e.gained.length > 0 && <span className="text-faint"> · </span>}
                      {e.gained.length > 0 && <span className="text-add">{verb[1]} {e.gained.join(', ')}</span>}
                    </span>
                  )}
                </Line>
              );
            })}
          </Part>
        )}
        <Part title={`Existing ${noun.many} that may behave differently`} count={affected.length}>
          {!affected.length && <p className="px-2 text-soft">None use a changed function.</p>}
          {affected.map(({ node, via, sure }) => (
            <Line key={node.id} onClick={() => onEndpoint(node)}>
              {index.pages.length > 0 && <KindIcon kind={kindOf(node)} size={13} />}
              <span className="shrink-0 font-mono">{node.label}</span>
              {node.metadata.app && <span className="shrink-0 text-[12px] text-faint">{node.metadata.app}</span>}
              <span className="ml-auto min-w-0 truncate text-[12px] text-faint" title={via.join(', ')}>
                {sure ? '' : 'possibly '}{node.type === 'page' ? 'depends on' : 'runs'} {via.slice(0, 3).join(', ')}{via.length > 3 ? ` and ${via.length - 3} more` : ''}
              </span>
            </Line>
          ))}
        </Part>
        <Part title="Functions, widest reach first" count={functions.length}>
          {!functions.length && <p className="px-2 text-soft">No function changed.</p>}
          {ranked.map((f) => (
            <Line key={`${f.change}${f.id}`} onClick={f.steps ? () => onFile(f.filePath, f.id) : impacts.has(f.id) ? () => onImpact(f.id) : undefined}>
              <ChangeTag change={f.change} />
              <span className="min-w-0 truncate font-mono">{f.label}</span>
              <span className="ml-auto shrink-0 text-[12px] text-faint">{f.change === 'removed' ? f.filePath : reachOf(index, impacts.get(f.id)?.pages.length ?? 0, impacts.get(f.id)?.endpoints.length ?? 0)}</span>
            </Line>
          ))}
        </Part>
        {outside.length > 0 && (
          <Part title="Changed outside any mapped function" count={outside.length}>
            <p className="px-2 pb-1 text-[12px] text-soft">Imports, constants, route setup or tests. Their effect is not traced, so read these yourself.</p>
            {outside.map((f) => (
              <Line key={f.path} onClick={() => onFile(f.path, null)}>
                <span className="min-w-0 truncate font-mono">{f.path}</span>
              </Line>
            ))}
          </Part>
        )}
        {fixed.length > 0 && (
          <Part title="Warnings that went away" count={fixed.length}>
            {fixed.map((r, i) => (
              <Line key={i}>
                <Check size={13} className="shrink-0 text-add" aria-hidden />
                <span className="shrink-0 font-mono">{r.label}</span>
                <span className="min-w-0 truncate text-soft" title={r.risk.message}>{r.risk.message}</span>
              </Line>
            ))}
          </Part>
        )}
      </div>
    </div>
  );
}

const Part = ({ title, count, children }: { title: string; count: number; children: ReactNode }) => (
  <section className="mt-6">
    <h2 className="mb-1.5 px-2 font-semibold">
      {title} <span className="ml-1 font-normal text-faint tabular-nums">{count}</span>
    </h2>
    {children}
  </section>
);

const Line = ({ onClick, children }: { onClick?: () => void; children: ReactNode }) =>
  onClick ? (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-raised">{children}</button>
  ) : (
    <p className="flex items-center gap-2 px-2 py-1">{children}</p>
  );

/** A file counts as viewed until its changes differ from what was looked at. */
const printOf = (f: ChangedFile) => {
  let h = 5381;
  for (const l of f.hunks.flatMap((x) => x.lines)) for (const c of l.kind[0] + l.text) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return `${f.additions}.${f.deletions}.${h}`;
};

function useViewed(root: string) {
  const key = `loomi:viewed:${root}`;
  const load = (): Record<string, string> => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    } catch {
      return {};
    }
  };
  const [marks, setMarks] = useState(load);
  useEffect(() => setMarks(load()), [key]);
  const prints = useRef(new WeakMap<ChangedFile, string>());
  const print = (f: ChangedFile) => {
    let p = prints.current.get(f);
    if (!p) prints.current.set(f, (p = printOf(f)));
    return p;
  };
  const set = (f: ChangedFile, on: boolean) => {
    const next = { ...marks };
    if (on) next[f.path] = print(f);
    else delete next[f.path];
    setMarks(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Storage is blocked: marks last until the page closes.
    }
  };
  return [{ has: (f: ChangedFile) => marks[f.path] === print(f) }, set] as const;
}

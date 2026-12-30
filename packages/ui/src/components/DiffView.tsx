import type { ChangedFile, ChangedRisk, DiffHunk, DiffLine } from '@loomi/analyzer/schema';
import { Highlight, type RenderProps } from 'prism-react-renderer';
import { TriangleAlert } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { useEditor } from '../lib/editor';
import { theme } from './CodePreview';
import { LineNumber } from './LineNumber';

const LANGUAGES: [RegExp, string][] = [
  [/\.[cm]?ts$|\.tsx$/, 'tsx'],
  [/\.[cm]?jsx?$/, 'jsx'],
  [/\.json$/, 'json'],
  [/\.s?css$/, 'css'],
  [/\.(?:html?|vue|svelte|xml|svg)$/, 'markup'],
  [/\.mdx?$/, 'markdown'],
  [/\.ya?ml$/, 'yaml'],
  [/\.py$/, 'python'],
  [/\.sql$/, 'sql'],
];
const GENERATED = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|\.(?:min\.[cm]?js|map|snap)$/;
const LONG = 1200;

export const isGenerated = (path: string) => GENERATED.test(path);

/** One file's changes. New warnings appear under the line that causes them. */
export function DiffView({ file, risks }: { file: ChangedFile; risks: ChangedRisk[] }) {
  const size = file.additions + file.deletions;
  const folded = isGenerated(file.path) || size > LONG;
  const [open, setOpen] = useState(!folded);
  const openInEditor = useEditor();
  const openLine = useMemo(() => (file.status === 'deleted' ? undefined : (line: number) => openInEditor(file.path, line)), [file, openInEditor]);
  useEffect(() => setOpen(!folded), [file]);

  if (file.binary) return <Empty>This is a binary or very large file, so there are no lines to show.</Empty>;
  if (!file.hunks.length) return <Empty>{file.status === 'renamed' ? 'Renamed without other changes.' : 'No lines changed.'}</Empty>;
  if (!open) {
    return (
      <Empty>
        <p className="mb-3">{isGenerated(file.path) ? 'Generated file' : 'Long file'}: {size} changed lines.</p>
        <button type="button" onClick={() => setOpen(true)} className="rounded-md border border-line bg-raised px-3 py-1.5 text-text hover:border-accent">
          Show the changes
        </button>
      </Empty>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-ink font-mono text-[12.5px] leading-[1.6]" tabIndex={0} role="region" aria-label={`Changes in ${file.path}`}>
      <div className="w-max min-w-full pb-6">
        {file.hunks.map((h, i) => (
          <Hunk key={i} hunk={h} language={LANGUAGES.find(([re]) => re.test(file.path))?.[1] ?? 'text'} risks={risks} first={i === 0} onLine={openLine} />
        ))}
        {file.truncated && <p className="px-4 py-3 font-sans text-soft">The rest is not shown because this file has too many changed lines.</p>}
      </div>
    </div>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => <div className="grid flex-1 place-items-center bg-ink p-8 text-center text-soft"><div>{children}</div></div>;

/** Both sides are highlighted as whole pieces of code, so strings and comments that span lines stay right. */
const Hunk = memo(({ hunk, language, risks, first, onLine }: { hunk: DiffHunk; language: string; risks: ChangedRisk[]; first: boolean; onLine?: (line: number) => void }) => {
  const side = (skip: DiffLine['kind']) => hunk.lines.filter((l) => l.kind !== skip).map((l) => l.text).join('\n');
  return (
    <Highlight code={side('del')} language={language} theme={theme}>
      {(after) => (
        <Highlight code={side('add')} language={language} theme={theme}>
          {(before) => <Lines hunk={hunk} after={after} before={before} risks={risks} first={first} onLine={onLine} />}
        </Highlight>
      )}
    </Highlight>
  );
});

const ROW = { add: 'border-add bg-add/12', del: 'border-del bg-del/12', same: 'border-transparent' };
const MARK = { add: '+', del: '-', same: ' ' };

function Lines({ hunk, after, before, risks, first, onLine }: { hunk: DiffHunk; after: RenderProps; before: RenderProps; risks: ChangedRisk[]; first: boolean; onLine?: (line: number) => void }) {
  let a = 0;
  let b = 0;
  const start = hunk.lines.find((l) => l.new)?.new ?? hunk.lines[0]?.old;
  return (
    <>
      {(!first || (start ?? 1) > 1) && (
        <p className={`sticky left-0 border-line bg-panel px-4 py-1 text-[11.5px] text-faint ${first ? 'border-b' : 'border-y'}`}>
          Line {start}
          {hunk.header && <span className="ml-3">{hunk.header}</span>}
        </p>
      )}
      {hunk.lines.map((line, i) => {
        const from = line.kind === 'del' ? before : after;
        const tokens = from.tokens[line.kind === 'del' ? b : a] ?? [];
        if (line.kind !== 'add') b++;
        if (line.kind !== 'del') a++;
        const notes = line.new ? risks.filter((r) => r.risk.startLine === line.new) : [];
        return (
          <div key={i}>
            <div className={`flex border-l-2 pr-4 ${ROW[line.kind]}`}>
              <LineNumber line={line.old} />
              <LineNumber line={line.new} onOpen={onLine && line.new ? () => onLine(line.new!) : undefined} />
              <span className={`w-5 shrink-0 select-none ${line.kind === 'add' ? 'text-add' : 'text-del'}`} aria-label={line.kind === 'add' ? 'added' : line.kind === 'del' ? 'removed' : undefined}>{MARK[line.kind]}</span>
              <span className="whitespace-pre">
                {tokens.map((token, k) => {
                  const { key: _, ...props } = from.getTokenProps({ token, key: k }) as { key?: unknown };
                  return <span key={k} {...props} />;
                })}
              </span>
            </div>
            {notes.map((n, k) => (
              <p key={k} className="sticky left-0 flex w-fit items-center gap-2 border-l-2 border-risk bg-risk/12 py-1 pr-4 pl-4 font-sans text-[12px] text-risk">
                <TriangleAlert size={13} aria-hidden /> {n.risk.message}
              </p>
            ))}
          </div>
        );
      })}
    </>
  );
}

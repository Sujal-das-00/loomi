import { CornerLeftUp, Folder, FolderCode, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, type FolderListing } from '../lib/api';

const RECENT = 'loomi.recent';
function recentFolders(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function rememberFolder(path: string) {
  try {
    localStorage.setItem(RECENT, JSON.stringify([path, ...recentFolders().filter((p) => p !== path)].slice(0, 5)));
  } catch {
    // Private windows may refuse storage; recents are optional.
  }
}

interface Props {
  current: string;
  busy: boolean;
  error: string | null;
  onOpen: (path: string) => void;
  onClose: () => void;
}

export function OpenFolder({ current, busy, error, onOpen, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(current);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const recent = recentFolders().filter((p) => p !== current);

  const browse = (to?: string) =>
    api.browse(to).then(
      (l) => {
        setListing(l);
        setProblem(null);
        if (to) setPath(l.path);
      },
      (e: Error) => setProblem(e.message),
    );
  useEffect(() => {
    dialog.current?.showModal();
    void browse();
  }, []);

  const shown = error ?? problem;
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="open-title" className="m-auto w-[min(620px,94vw)] rounded-xl border border-line bg-panel p-0 text-text shadow-2xl backdrop:bg-black/60">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) onOpen(path);
        }}
      >
        <header className="flex items-center justify-between px-5 pt-4 pb-3">
          <h2 id="open-title" className="text-[15px] font-semibold">
            Open a folder
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-soft hover:bg-raised">
            <X size={16} />
          </button>
        </header>
        <div className="px-5">
          <label htmlFor="folder" className="text-soft">
            Folder location on this computer
          </label>
          <div className="mt-1.5 flex gap-2">
            <input id="folder" autoFocus spellCheck={false} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/home/you/projects/shop" className="h-9 min-w-0 flex-1 rounded-md border border-line bg-ink px-3 font-mono text-[12px]" />
            <button type="submit" disabled={busy || !path.trim()} className="flex h-9 items-center gap-2 rounded-md bg-accent px-4 font-semibold text-ink hover:brightness-110">
              {busy && <LoaderCircle size={14} className="spin" />}
              {busy ? 'Mapping…' : 'Map folder'}
            </button>
          </div>
          <p role="alert" className="min-h-5 pt-1.5 text-[12px] text-red-300">
            {shown}
          </p>
          {recent.length > 0 && (
            <div className="pb-3">
              <h3 className="mb-1 text-[12px] text-soft">Recent</h3>
              {recent.map((p) => (
                <button key={p} type="button" disabled={busy} onClick={() => onOpen(p)} className="block w-full truncate rounded px-2 py-1 text-left font-mono text-[12px] hover:bg-raised">
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>
        {listing && (
          <div className="border-t border-line">
            <p className="truncate px-5 pt-3 font-mono text-[11px] text-faint" title={listing.path}>
              {listing.path}
            </p>
            <ul className="h-64 overflow-y-auto px-3 py-2">
              {listing.parent && (
                <li>
                  <button type="button" onClick={() => browse(listing.parent!)} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-soft hover:bg-raised">
                    <CornerLeftUp size={14} /> Up one folder
                  </button>
                </li>
              )}
              {listing.folders.map((f) => (
                <li key={f.name}>
                  <button type="button" onClick={() => browse(`${listing.path === '/' ? '' : listing.path}/${f.name}`)} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-raised">
                    {f.isProject ? <FolderCode size={14} className="text-accent" /> : <Folder size={14} className="text-faint" />}
                    <span className="truncate">{f.name}</span>
                    {f.isProject && <span className="ml-auto text-[11px] text-faint">package.json</span>}
                  </button>
                </li>
              ))}
              {!listing.folders.length && <li className="px-2 py-1 text-faint">No folders inside. Map this one, or go up.</li>}
            </ul>
          </div>
        )}
      </form>
    </dialog>
  );
}

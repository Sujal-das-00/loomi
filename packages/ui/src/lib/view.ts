import { useCallback, useSyncExternalStore } from 'react';

export type Level = 'endpoint' | 'function' | 'flow' | 'impact';

/** What is on screen. Kept in the URL so back, forward and reload all work. */
export interface View {
  /** `review` compares the code with the version named by `id`. */
  level: Level | 'review';
  id: string;
}

const CHANGED = 'viewchange';
const MAX_TRAIL = 12;
export const sameView = (a: View, b: View) => a.level === b.level && a.id === b.id;

/** The views someone came through live in the history entry, so the trail follows Back and Forward. */
const read = () => `${JSON.stringify(history.state?.trail ?? [])}\n${window.location.hash}`;
const subscribe = (onChange: () => void) => {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGED, onChange);
  };
};

function parse(hash: string): View | null {
  const m = /^#(endpoint|function|flow|impact|review)\/(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return { level: m[1] as View['level'], id: decodeURIComponent(m[2]!) };
  } catch {
    return null;
  }
}

export function useView() {
  const [trail, hash] = useSyncExternalStore(subscribe, read).split('\n') as [string, string];
  const go = useCallback((view: View | null, trail: View[] = []) => {
    const next = view ? `#${view.level}/${encodeURIComponent(view.id)}` : '';
    const state = { trail: trail.slice(-MAX_TRAIL) };
    if (!view) history.replaceState(state, '', window.location.pathname);
    else if (next === window.location.hash) history.replaceState(state, '', next);
    else history.pushState(state, '', next);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  return { view: parse(hash), trail: JSON.parse(trail) as View[], go };
}

/** The trail after going deeper. Returning to something on it cuts it back to there. */
export function extend(trail: View[], from: View | null, to: View): View[] {
  const full = from ? [...trail, from] : trail;
  const at = full.findIndex((v) => sameView(v, to));
  if (at >= 0) return full.slice(0, at);
  // Switching between views of one function is not a step deeper.
  return full.filter((v) => v.id !== to.id);
}

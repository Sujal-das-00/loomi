import { useState, useSyncExternalStore } from 'react';

/** A setting remembered in this browser. */
export function useSaved<T extends number | boolean>(name: string, initial: () => T): [T, (value: T) => void] {
  const key = `loomi:${name}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      return typeof saved === typeof initial() ? saved : initial();
    } catch {
      return initial();
    }
  });
  const save = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Storage is blocked: the setting lasts until the page closes.
    }
  };
  return [value, save];
}

const narrow = window.matchMedia('(max-width: 899px)');
/** Too narrow for three columns, so details go below the canvas. */
export const useNarrow = () =>
  useSyncExternalStore(
    (onChange) => {
      narrow.addEventListener('change', onChange);
      return () => narrow.removeEventListener('change', onChange);
    },
    () => narrow.matches,
  );

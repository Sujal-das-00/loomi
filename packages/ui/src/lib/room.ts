import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Room } from './layout';

/** Canvas space available for a drawing, in coarse steps so small resizes do not re-layout. */
export function useRoom(): [RefObject<HTMLElement | null>, Room] {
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

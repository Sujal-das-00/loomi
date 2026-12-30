import { useRef } from 'react';

interface Props {
  /** `x` drags left and right, `y` up and down. The panel being sized is after the splitter. */
  axis: 'x' | 'y';
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onReset: () => void;
  className?: string;
}

/** A draggable edge. Arrow keys work too, and a double-click restores the default. */
export function Splitter({ axis, label, value, min, max, onChange, onReset, className = '' }: Props) {
  const drag = useRef<{ at: number; from: number } | null>(null);
  const limit = (v: number) => Math.round(Math.max(min, Math.min(Math.max(min, max), v)));
  const at = (e: { clientX: number; clientY: number }) => (axis === 'x' ? e.clientX : e.clientY);
  const [grow, shrink] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, max)}
      title="Drag to resize, double-click to reset"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { at: at(e), from: limit(value) };
      }}
      onPointerMove={(e) => drag.current && onChange(limit(drag.current.from + drag.current.at - at(e)))}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key !== grow && e.key !== shrink) return;
        e.preventDefault();
        onChange(limit(value + (e.key === grow ? 32 : -32)));
      }}
      className={`group z-20 grid touch-none place-items-center ${axis === 'x' ? 'w-2 cursor-col-resize' : 'h-2 cursor-row-resize'} ${className}`}
    >
      <span className={`rounded-full bg-line group-hover:bg-accent group-focus-visible:bg-accent ${axis === 'x' ? 'h-10 w-1' : 'h-1 w-10'}`} />
    </div>
  );
}

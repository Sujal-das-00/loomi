const STYLES = {
  added: ['new', 'bg-add/20 text-add'],
  changed: ['changed', 'bg-sky-400/20 text-sky-300'],
  moved: ['moved', 'bg-violet-400/20 text-violet-300'],
  removed: ['removed', 'bg-del/20 text-del'],
  rewired: ['rewired', 'bg-risk/20 text-risk'],
} as const;

export function ChangeTag({ change }: { change: keyof typeof STYLES }) {
  const [text, colors] = STYLES[change];
  return <span className={`shrink-0 rounded px-1.5 py-px text-[10.5px] leading-snug font-semibold ${colors}`}>{text}</span>;
}

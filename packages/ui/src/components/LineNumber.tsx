/** Kept out of the tab order: every place that shows code also has a button for this. */
export function LineNumber({ line, onOpen, className = 'pr-2' }: { line: number | undefined; onOpen?: () => void; className?: string }) {
  const look = `w-11 shrink-0 text-right text-faint select-none ${className}`;
  if (!line || !onOpen) return <span className={look}>{line}</span>;
  return (
    <button type="button" tabIndex={-1} onClick={(e) => {
        e.stopPropagation(); // The line around it may do something else.
        onOpen();
      }} title={`Open line ${line} in VS Code`} aria-label={`Open line ${line} in VS Code`} className={`${look} hover:text-accent hover:underline`}>
      {line}
    </button>
  );
}

export function Spinner({ size = 'md', label = 'Loading...' }) {
  const dimensions =
    size === 'sm'
      ? 'h-4 w-4 border-2'
      : size === 'lg'
        ? 'h-9 w-9 border-[3px]'
        : 'h-6 w-6 border-2';

  return (
    <div
      role="status"
      className="inline-flex items-center gap-2 text-slate-500 dark:text-slate-400"
    >
      <span
        aria-hidden="true"
        className={`${dimensions} animate-spin rounded-full border-blue-600 border-t-transparent dark:border-blue-400`}
      />
      <span className="sr-only">{label}</span>
    </div>
  );
}

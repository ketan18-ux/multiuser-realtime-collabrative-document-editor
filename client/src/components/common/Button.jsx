const VARIANT_CLASSES = {
  primary:
    'bg-[#896A55] text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.2)_inset,0_2px_6px_-1px_rgba(58,39,26,0.3)] hover:bg-[#775B48] focus-visible:ring-[#896A55] disabled:bg-[#B09A8A] dark:bg-blue-500 dark:text-white dark:shadow-none dark:hover:bg-blue-600 dark:focus-visible:ring-blue-500 dark:disabled:bg-blue-400',
  secondary:
    'border border-[#CFC7BB] bg-[#F7F4EF] text-[#3D2E23] shadow-2xs hover:bg-[#E7E1D7] focus-visible:ring-[#896A55] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:shadow-none dark:hover:bg-slate-700 dark:focus-visible:ring-slate-400',
  danger:
    'bg-red-700 text-white hover:bg-red-800 focus-visible:ring-red-500 disabled:bg-red-400 dark:bg-red-600 dark:hover:bg-red-700',
  ghost:
    'text-[#5C4637] hover:bg-[#DED7CB] hover:text-[#2F231B] focus-visible:ring-[#896A55] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white dark:focus-visible:ring-slate-400',
};

const SIZE_CLASSES = {
  sm: 'h-8 px-3 text-xs',
  md: 'h-10 px-4 text-sm',
  lg: 'h-11 px-5 text-base',
};

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  className = '',
  type = 'button',
  ...props
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:focus-visible:ring-offset-slate-950 ${
        VARIANT_CLASSES[variant] || VARIANT_CLASSES.primary
      } ${SIZE_CLASSES[size] || SIZE_CLASSES.md} ${className}`}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  );
}

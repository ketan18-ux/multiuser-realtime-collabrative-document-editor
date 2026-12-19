const VARIANT_CLASSES = {
  primary:
    'bg-[#2F2118] text-[#FFFBF5] shadow-[0_1px_0_rgba(255,255,255,0.12)_inset,0_2px_6px_-1px_rgba(47,33,24,0.35)] hover:bg-[#1F150F] active:translate-y-[0.5px] focus-visible:ring-[#2F2118] disabled:bg-[#7A6B61] dark:bg-blue-500 dark:text-white dark:shadow-none dark:hover:bg-blue-600 dark:active:translate-y-0 dark:focus-visible:ring-blue-500 dark:disabled:bg-blue-400',
  secondary:
    'border border-[#CFC7BB] bg-[#FAF8F4] text-[#2F2118] shadow-[0_1px_2px_rgba(47,33,24,0.06)] hover:bg-[#EAE3D7] hover:border-[#BEB4A6] focus-visible:ring-[#896A55] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:shadow-none dark:hover:bg-slate-700 dark:hover:border-slate-600 dark:focus-visible:ring-slate-400',
  danger:
    'bg-[#9E362B] text-[#FFFBF5] shadow-[0_1px_0_rgba(255,255,255,0.12)_inset,0_2px_5px_-1px_rgba(158,54,43,0.3)] hover:bg-[#822B22] focus-visible:ring-[#9E362B] disabled:bg-[#C67B73] dark:bg-red-600 dark:text-white dark:shadow-none dark:hover:bg-red-700 dark:focus-visible:ring-red-500 dark:disabled:bg-red-400',
  ghost:
    'text-[#5C4637] hover:bg-[#E2DBD0] hover:text-[#2F2118] focus-visible:ring-[#896A55] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white dark:focus-visible:ring-slate-400',
};

const SIZE_CLASSES = {
  sm: 'h-9 px-3.5 text-xs',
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
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-all duration-200 ease-out hover:-translate-y-0.5 hover:scale-[1.02] active:translate-y-0 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-60 dark:focus-visible:ring-offset-slate-950 ${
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

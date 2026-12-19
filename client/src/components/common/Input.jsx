import { forwardRef, useId } from 'react';

export const Input = forwardRef(function Input(
  { label, error, hint, id, className = '', rightElement = null, ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id || generatedId;

  return (
    <div className="space-y-1.5">
      {label && (
        <label
          htmlFor={inputId}
          className="block text-sm font-medium text-[#FFF7EB] dark:text-slate-200"
        >
          {label}
        </label>
      )}
      <div className="relative">
        <input
          ref={ref}
          id={inputId}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined}
          className={`block w-full rounded-lg border bg-[#FAF3E6] px-3.5 py-2.5 text-sm text-[#2F1F14] placeholder:text-[#8A6D54] transition-all duration-200 focus:outline-none focus:ring-2 focus:shadow-[0_4px_12px_-4px_rgba(47,33,24,0.16)] disabled:cursor-not-allowed disabled:bg-[#E7D8BE] disabled:text-[#6B503B] dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:shadow-none dark:disabled:bg-slate-800 ${
            error
              ? 'border-red-400 focus:border-red-400 focus:ring-red-400/25'
              : 'border-[#C9B18B] focus:border-[#D9A760] focus:ring-[#D9A760]/30 dark:border-slate-700 dark:focus:border-blue-400 dark:focus:ring-blue-500/20'
          } ${rightElement ? 'pr-11' : ''} ${className}`}
          {...props}
        />
        {rightElement && (
          <div className="absolute inset-y-0 right-0 flex items-center pr-2.5">{rightElement}</div>
        )}
      </div>
      {error && (
        <p
          id={`${inputId}-error`}
          className="animate-fade-down text-xs font-medium text-[#FFC2BC] dark:text-red-400"
        >
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={`${inputId}-hint`} className="text-xs text-[#EADAC3] dark:text-slate-400">
          {hint}
        </p>
      )}
    </div>
  );
});

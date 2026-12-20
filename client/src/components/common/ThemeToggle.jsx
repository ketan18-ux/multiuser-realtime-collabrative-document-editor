import { usePreferences } from '../../context/PreferencesContext.jsx';

export function ThemeToggle({ className = '' }) {
  const { resolvedTheme, setTheme } = usePreferences();
  const isDark = resolvedTheme === 'dark';

  function toggleTheme() {
    setTheme(isDark ? 'light' : 'dark');
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className={`group inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D4CBBF] bg-[#FAF8F4] text-[#5C4637] shadow-[0_1px_2px_rgba(47,33,24,0.05)] transition-all duration-200 hover:-translate-y-0.5 hover:scale-105 hover:bg-[#E4DDD2] hover:text-[#2F2118] active:scale-90 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:shadow-none dark:hover:bg-slate-700 dark:hover:text-white ${className}`}
    >
      {isDark ? (
        <svg
          className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          viewBox="0 0 24 24"
        >
          <circle cx="12" cy="12" r="4" />
          <path
            strokeLinecap="round"
            d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
          />
        </svg>
      ) : (
        <svg
          className="h-4 w-4 transition-transform duration-300 group-hover:-rotate-12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"
          />
        </svg>
      )}
    </button>
  );
}

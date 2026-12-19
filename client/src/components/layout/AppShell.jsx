import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { Logo } from '../common/Logo.jsx';
import { Button } from '../common/Button.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { getInitials } from '../../utils/formatters.js';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Documents' },
  { to: '/profile', label: 'Profile' },
  { to: '/settings', label: 'Settings' },
];

export function AppShell({ children, actions = null }) {
  const { user, logout } = useAuth();
  const { resolvedTheme, setTheme } = usePreferences();
  const toast = useToast();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  function toggleTheme() {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
      toast.info('Signed out.');
      navigate('/login', { replace: true });
    } catch {
      toast.error('Failed to sign out. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#EFEBE4] text-[#2F231B] dark:bg-slate-950 dark:text-slate-100">
      <header className="animate-fade-down sticky top-0 z-30 border-b border-[#DDD5C8] bg-[#EFEBE4]/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link to="/dashboard" className="focus:outline-none">
              <Logo />
            </Link>
            <nav aria-label="Primary" className="hidden items-center gap-1 sm:flex">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `rounded-lg px-3 py-2 text-sm font-medium transition-all duration-200 hover:-translate-y-0.5 active:scale-95 ${
                      isActive
                        ? 'bg-[#DFD7CA] text-[#2F2118] font-semibold dark:bg-blue-950/60 dark:text-blue-300'
                        : 'text-[#655244] hover:bg-[#E5DEC9]/70 hover:text-[#2F2118] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {actions}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
              }
              title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="group inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D4CBBF] bg-[#FAF8F4] text-[#5C4637] shadow-[0_1px_2px_rgba(47,33,24,0.05)] transition-all duration-200 hover:-translate-y-0.5 hover:scale-105 hover:bg-[#E4DDD2] hover:text-[#2F2118] active:scale-90 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:shadow-none dark:hover:bg-slate-700 dark:hover:text-white"
            >
              {resolvedTheme === 'dark' ? (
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
            <div className="hidden items-center gap-3 sm:flex">
              <Link
                to="/profile"
                className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-[#3B281A] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#E2DBD0] active:scale-95 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#2F2118] text-xs font-semibold text-[#FFFBF5] transition-transform duration-200 group-hover:scale-110 dark:bg-blue-600 dark:text-white">
                  {getInitials(user?.name)}
                </span>
                <span className="max-w-[140px] truncate font-medium">{user?.name}</span>
              </Link>
              <Button variant="ghost" size="sm" onClick={handleLogout} loading={loggingOut}>
                Logout
              </Button>
            </div>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle navigation menu"
              className="rounded-lg p-2 text-[#5A3F2B] transition-all duration-150 hover:bg-[#E4D1B0] active:scale-90 sm:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <svg
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                viewBox="0 0 24 24"
              >
                {mobileMenuOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="animate-fade-down border-t border-[#DDD5C8] bg-[#EFEBE4] px-4 py-3 sm:hidden dark:border-slate-800 dark:bg-slate-900">
            <nav className="flex flex-col gap-1">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    `rounded-lg px-3 py-2 text-sm font-medium ${
                      isActive
                        ? 'bg-[#DFD7CA] text-[#2F2118] font-semibold dark:bg-blue-950/60 dark:text-blue-300'
                        : 'text-[#3D2E23] hover:bg-[#E5DEC9]/70 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
            <div className="mt-3 flex items-center justify-between border-t border-[#DDD5C8] pt-3 dark:border-slate-800">
              <span className="truncate text-sm font-medium text-[#3D2E23] dark:text-slate-200">
                {user?.name}
              </span>
              <Button variant="secondary" size="sm" onClick={handleLogout} loading={loggingOut}>
                Logout
              </Button>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}

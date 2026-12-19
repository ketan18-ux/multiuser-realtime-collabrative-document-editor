import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AppShell } from '../../components/layout/AppShell.jsx';
import { Button } from '../../components/common/Button.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';

export function SettingsPage() {
  const { preferences, setTheme, updateEditorPreferences, resetPreferences } = usePreferences();
  const { user, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
      toast.info('Signed out.');
      navigate('/login', { replace: true });
    } catch {
      toast.error('Failed to sign out.');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="animate-fade-up flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#2F1F14] dark:text-white">
              Settings
            </h1>
            <p className="mt-1 text-sm text-[#6B503B] dark:text-slate-400">
              Customize appearance, CodeMirror editor behavior, and account options.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              resetPreferences();
              toast.info('Preferences reset to defaults.');
            }}
          >
            Reset defaults
          </Button>
        </div>

        {/* Theme preference */}
        <section
          className="animate-fade-up rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-shadow duration-300 hover:shadow-[0_1px_0_rgba(255,248,240,0.28)_inset,0_14px_30px_-8px_rgba(58,39,26,0.42),0_4px_10px_-2px_rgba(58,39,26,0.24)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs"
          style={{ animationDelay: '60ms' }}
        >
          <h2 className="text-base font-semibold text-[#FFF7EB] dark:text-white">Appearance</h2>
          <p className="mt-1 text-sm text-[#EADAC3] dark:text-slate-400">
            Choose how CollabDocs looks across the dashboard and editor.
          </p>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'system', label: 'System' },
            ].map((option) => {
              const active = preferences.theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setTheme(option.value)}
                  aria-pressed={active}
                  className={`rounded-lg border px-4 py-2.5 text-sm font-medium transition-all duration-200 hover:-translate-y-0.5 hover:scale-[1.02] active:translate-y-0 active:scale-[0.97] ${
                    active
                      ? 'border-[#FFFBF5] bg-[#F7F3EC] text-[#2F2118] font-semibold shadow-xs dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300 dark:shadow-none'
                      : 'border-white/20 bg-white/10 text-[#FFFBF5] hover:bg-white/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Editor preferences */}
        <section
          className="animate-fade-up rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-shadow duration-300 hover:shadow-[0_1px_0_rgba(255,248,240,0.28)_inset,0_14px_30px_-8px_rgba(58,39,26,0.42),0_4px_10px_-2px_rgba(58,39,26,0.24)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs"
          style={{ animationDelay: '120ms' }}
        >
          <h2 className="text-base font-semibold text-[#FFF7EB] dark:text-white">
            Editor preferences
          </h2>
          <p className="mt-1 text-sm text-[#EADAC3] dark:text-slate-400">
            Preferences are stored locally in IndexedDB and apply immediately.
          </p>

          <div className="mt-5 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label
                  htmlFor="font-size-select"
                  className="text-sm font-medium text-[#FFF7EB] dark:text-slate-200"
                >
                  Font size
                </label>
                <p className="text-xs text-[#EADAC3] dark:text-slate-400">
                  Text size inside the CodeMirror editor.
                </p>
              </div>
              <select
                id="font-size-select"
                value={preferences.editor.fontSize}
                onChange={(e) => updateEditorPreferences({ fontSize: Number(e.target.value) })}
                className="rounded-lg border border-[#C9B18B] bg-[#FAF3E6] px-3 py-1.5 text-sm text-[#2F1F14] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                {[13, 14, 15, 16, 18].map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <label
                  htmlFor="autosave-delay-select"
                  className="text-sm font-medium text-[#FFF7EB] dark:text-slate-200"
                >
                  Autosave debounce
                </label>
                <p className="text-xs text-[#EADAC3] dark:text-slate-400">
                  Wait time after typing stops before saving automatically.
                </p>
              </div>
              <select
                id="autosave-delay-select"
                value={preferences.editor.autosaveDelayMs}
                onChange={(e) =>
                  updateEditorPreferences({ autosaveDelayMs: Number(e.target.value) })
                }
                className="rounded-lg border border-[#C9B18B] bg-[#FAF3E6] px-3 py-1.5 text-sm text-[#2F1F14] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value={800}>Fast (0.8s)</option>
                <option value={1200}>Balanced (1.2s)</option>
                <option value={2500}>Relaxed (2.5s)</option>
              </select>
            </div>

            <label className="flex items-center justify-between gap-4">
              <div>
                <span className="text-sm font-medium text-[#FFF7EB] dark:text-slate-200">
                  Show line numbers
                </span>
                <p className="text-xs text-[#EADAC3] dark:text-slate-400">
                  Display line numbers in the left gutter.
                </p>
              </div>
              <input
                type="checkbox"
                checked={preferences.editor.lineNumbers}
                onChange={(e) => updateEditorPreferences({ lineNumbers: e.target.checked })}
                className="h-4 w-4 rounded border-[#C9B18B] accent-[#D9A760] focus:ring-[#D9A760] dark:border-slate-300 dark:accent-blue-600 dark:focus:ring-blue-500"
              />
            </label>

            <label className="flex items-center justify-between gap-4">
              <div>
                <span className="text-sm font-medium text-[#FFF7EB] dark:text-slate-200">
                  Word wrap
                </span>
                <p className="text-xs text-[#EADAC3] dark:text-slate-400">
                  Wrap long lines instead of scrolling horizontally.
                </p>
              </div>
              <input
                type="checkbox"
                checked={preferences.editor.wordWrap}
                onChange={(e) => updateEditorPreferences({ wordWrap: e.target.checked })}
                className="h-4 w-4 rounded border-[#C9B18B] accent-[#D9A760] focus:ring-[#D9A760] dark:border-slate-300 dark:accent-blue-600 dark:focus:ring-blue-500"
              />
            </label>
          </div>
        </section>

        {/* Account settings */}
        <section
          className="animate-fade-up rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-shadow duration-300 hover:shadow-[0_1px_0_rgba(255,248,240,0.28)_inset,0_14px_30px_-8px_rgba(58,39,26,0.42),0_4px_10px_-2px_rgba(58,39,26,0.24)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs"
          style={{ animationDelay: '180ms' }}
        >
          <h2 className="text-base font-semibold text-[#FFF7EB] dark:text-white">Account</h2>
          <p className="mt-1 text-sm text-[#EADAC3] dark:text-slate-400">
            Signed in as <span className="font-medium text-[#FFF7EB] dark:text-slate-200">{user?.email}</span>
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <Link to="/profile">
              <Button variant="secondary" size="sm">
                Manage profile
              </Button>
            </Link>
            <Button variant="danger" size="sm" onClick={handleLogout} loading={loggingOut}>
              Logout
            </Button>
          </div>
        </section>
      </div>
    </AppShell>
  );
}

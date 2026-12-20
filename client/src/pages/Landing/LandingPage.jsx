import { Link } from 'react-router';
import { APP_NAME, APP_TAGLINE } from '@collab-editor/shared/constants';
import { Logo } from '../../components/common/Logo.jsx';
import { Button } from '../../components/common/Button.jsx';
import { ThemeToggle } from '../../components/common/ThemeToggle.jsx';
import { useAuth } from '../../context/AuthContext.jsx';

const FEATURES = [
  {
    title: 'Real-time workspace foundation',
    description:
      'Clean document management with CodeMirror 6 editing, instant word and character metrics, and role-based access control.',
  },
  {
    title: 'Offline editing',
    description:
      'Documents are cached locally in IndexedDB so your workspace stays responsive and ready for full offline queuing in upcoming phases.',
  },
  {
    title: 'Adaptive synchronization',
    description:
      'Architected from day one for network-aware adaptive sync, delta conflict resolution, and WebSocket collaboration.',
  },
];

export function LandingPage() {
  const { isAuthenticated } = useAuth();

  return (
    <div className="flex min-h-screen flex-col bg-[#EFEBE4] text-[#2F231B] dark:bg-slate-950 dark:text-slate-100">
      <header className="animate-fade-down border-b border-[#D8D0C5] bg-[#E7E1D7]/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="focus:outline-none">
            <Logo />
          </Link>
          <nav aria-label="Landing navigation" className="flex items-center gap-3">
            <ThemeToggle />
            {isAuthenticated ? (
              <Link to="/dashboard">
                <Button>Go to Dashboard</Button>
              </Link>
            ) : (
              <>
                <Link to="/login">
                  <Button variant="ghost">Login</Button>
                </Link>
                <Link to="/register">
                  <Button>Register</Button>
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
          <div className="mx-auto max-w-3xl text-center">
            <span className="animate-float inline-flex items-center rounded-full border border-[#C9B18B] bg-[#EFE2C8] px-3 py-1 text-xs font-semibold text-[#6E4B32] dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300">
              Phase 1 · Collaborative Document Workspace
            </span>
            <h1 className="animate-fade-up mt-6 text-4xl font-bold tracking-tight text-[#2F1F14] sm:text-5xl dark:text-white">
              Collaborative document editing built for speed and reliability
            </h1>
            <p
              className="animate-fade-up mt-5 text-lg leading-relaxed text-[#6B503B] dark:text-slate-300"
              style={{ animationDelay: '80ms' }}
            >
              {APP_TAGLINE}. Create, organize, and edit team documents in a distraction-free editor
              backed by SQLite, PostgreSQL, and browser-side IndexedDB caching.
            </p>
            <div
              className="animate-fade-up mt-8 flex flex-wrap items-center justify-center gap-3"
              style={{ animationDelay: '150ms' }}
            >
              {isAuthenticated ? (
                <Link to="/dashboard">
                  <Button size="lg">Open Dashboard</Button>
                </Link>
              ) : (
                <>
                  <Link to="/register">
                    <Button size="lg">Create free account</Button>
                  </Link>
                  <Link to="/login">
                    <Button variant="secondary" size="lg">
                      Sign in
                    </Button>
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>

        <section
          aria-labelledby="features-heading"
          className="border-t border-[#D8D0C5] bg-[#E7E1D7] py-16 dark:border-slate-800 dark:bg-slate-900/50"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="max-w-2xl">
              <h2
                id="features-heading"
                className="text-2xl font-bold tracking-tight text-[#2F1F14] sm:text-3xl dark:text-white"
              >
                Designed for modern collaborative teams
              </h2>
              <p className="mt-2 text-sm text-[#6B503B] dark:text-slate-400">
                Everything needed to draft, store, and prepare documents for real-time multi-user
                synchronization.
              </p>
            </div>

            <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature, idx) => (
                <div
                  key={feature.title}
                  style={{ animationDelay: `${idx * 80 + 100}ms` }}
                  className="animate-fade-up rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-all duration-300 ease-out hover:-translate-y-1.5 hover:scale-[1.015] hover:shadow-[0_1px_0_rgba(255,248,240,0.30)_inset,0_18px_36px_-8px_rgba(58,39,26,0.46),0_6px_14px_-3px_rgba(58,39,26,0.26)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs dark:hover:-translate-y-1.5 dark:hover:scale-[1.015]"
                >
                  <h3 className="text-base font-semibold text-[#FFF7EB] dark:text-white">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#EADAC3] dark:text-slate-300">
                    {feature.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#D8D0C5] bg-[#E7E1D7] py-8 dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm text-[#6B503B] sm:flex-row sm:px-6 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <Logo size="sm" />
            <span>· Collaborative Multi-User Document Editor</span>
          </div>
          <p>
            © {new Date().getFullYear()} {APP_NAME}. All rights reserved.
          </p>
        </div>
      </footer>
    </div>
  );
}

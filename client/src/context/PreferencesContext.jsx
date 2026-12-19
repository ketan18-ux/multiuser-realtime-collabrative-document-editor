import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getPreference, setPreference } from '../storage/indexedDB.js';

const PreferencesContext = createContext(null);

const DEFAULT_PREFERENCES = Object.freeze({
  theme: 'system', // 'light' | 'dark' | 'system'
  editor: {
    fontSize: 15, // px
    lineNumbers: true,
    wordWrap: true,
    autosaveDelayMs: 1200,
    tabSize: 2,
  },
});

const STORAGE_KEY = 'collabdocs_preferences';

function loadInitialPreferences() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      editor: { ...DEFAULT_PREFERENCES.editor, ...(parsed.editor || {}) },
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function PreferencesProvider({ children }) {
  const [preferences, setPreferences] = useState(loadInitialPreferences);

  // Sync from IndexedDB on mount
  useEffect(() => {
    let active = true;
    getPreference('app_preferences', null).then((stored) => {
      if (!active || !stored) return;
      setPreferences((prev) => ({
        ...prev,
        ...stored,
        editor: { ...prev.editor, ...(stored.editor || {}) },
      }));
    });
    return () => {
      active = false;
    };
  }, []);

  const resolvedTheme = useMemo(() => {
    if (preferences.theme === 'dark' || preferences.theme === 'light') {
      return preferences.theme;
    }
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'light';
  }, [preferences.theme]);

  useEffect(() => {
    const root = document.documentElement;
    if (resolvedTheme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [resolvedTheme]);

  // Listen to OS theme changes when theme === 'system'
  useEffect(() => {
    if (preferences.theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (event) => {
      document.documentElement.classList.toggle('dark', event.matches);
    };
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, [preferences.theme]);

  const persist = useCallback((next) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
    setPreference('app_preferences', next).catch(() => {});
  }, []);

  const setTheme = useCallback(
    (theme) => {
      setPreferences((prev) => {
        const next = { ...prev, theme };
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const updateEditorPreferences = useCallback(
    (patch) => {
      setPreferences((prev) => {
        const next = { ...prev, editor: { ...prev.editor, ...patch } };
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const resetPreferences = useCallback(() => {
    setPreferences(DEFAULT_PREFERENCES);
    persist(DEFAULT_PREFERENCES);
  }, [persist]);

  const value = useMemo(
    () => ({
      preferences,
      resolvedTheme,
      setTheme,
      updateEditorPreferences,
      resetPreferences,
    }),
    [preferences, resolvedTheme, setTheme, updateEditorPreferences, resetPreferences],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences() {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error('usePreferences must be used within a PreferencesProvider');
  }
  return ctx;
}

import { create } from 'zustand';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'pubsub-ui-theme';

/** The OS flag matters only on System; a stored value that is not one of the three counts as System. */
export function resolveTheme(preference: unknown, systemDark: boolean): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return systemDark ? 'dark' : 'light';
}

function isPreference(v: unknown): v is ThemePreference {
  return v === 'system' || v === 'light' || v === 'dark';
}

function readStored(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return isPreference(v) ? v : 'system';
  } catch {
    // Storage can be blocked.
    return 'system';
  }
}

function osPrefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Puts the resolved theme on the html element. The inline script in index.html does the same before first paint. */
export function applyTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  const resolved = resolveTheme(preference, systemDark);
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  return resolved;
}

type ThemeState = { preference: ThemePreference; systemDark: boolean };

const useThemeStore = create<ThemeState>(() => ({ preference: 'system', systemDark: false }));

/** Reads the stored choice, applies it, and follows OS changes while on System. Call once. */
export function initTheme(): () => void {
  const media = matchMedia('(prefers-color-scheme: dark)');
  useThemeStore.setState({ preference: readStored(), systemDark: media.matches });
  const sync = () => {
    const { preference, systemDark } = useThemeStore.getState();
    applyTheme(preference, systemDark);
  };
  const onChange = (e: MediaQueryListEvent) => {
    useThemeStore.setState({ systemDark: e.matches });
    sync();
  };
  media.addEventListener('change', onChange);
  sync();
  return () => media.removeEventListener('change', onChange);
}

export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (p: ThemePreference) => void;
} {
  const preference = useThemeStore((s) => s.preference);
  const systemDark = useThemeStore((s) => s.systemDark);
  return {
    preference,
    resolved: resolveTheme(preference, systemDark),
    setPreference(next) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // The choice still applies for this page.
      }
      useThemeStore.setState({ preference: next, systemDark: osPrefersDark() });
      applyTheme(next, osPrefersDark());
    },
  };
}

import { ref } from "vue";

export const THEME_STORAGE_KEY = "verqua-theme";

const themeDark = ref(false);
let mediaBound = false;

function readStoredTheme(): "light" | "dark" | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

function applyTheme(dark: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", dark);
  themeDark.value = dark;
}

function bindSystemPreferenceListener(): void {
  if (mediaBound || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = (event: MediaQueryListEvent) => {
    if (readStoredTheme() === null) {
      applyTheme(event.matches);
    }
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
  }
  mediaBound = true;
}

export function useTheme() {
  function syncTheme(): void {
    if (typeof document === "undefined") return;
    bindSystemPreferenceListener();
    const stored = readStoredTheme();
    if (stored !== null) {
      applyTheme(stored === "dark");
    } else if (document.documentElement.classList.contains("dark")) {
      themeDark.value = true;
    } else {
      applyTheme(systemPrefersDark());
    }
  }

  function toggleTheme(): void {
    if (typeof document === "undefined") return;
    const nextDark = !document.documentElement.classList.contains("dark");
    applyTheme(nextDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextDark ? "dark" : "light");
    } catch {
      // storage unavailable
    }
  }

  return {
    themeDark,
    syncTheme,
    toggleTheme,
  };
}

import { ref } from "vue";

export const THEME_STORAGE_KEY = "verqua-theme";

const themeDark = ref(false);

export function useTheme() {
  function syncTheme(): void {
    themeDark.value =
      typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  }

  function toggleTheme(): void {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const nextDark = !root.classList.contains("dark");
    root.classList.toggle("dark", nextDark);
    themeDark.value = nextDark;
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

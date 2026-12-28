(() => {
  let stored = null;
  try {
    stored = localStorage.getItem("verqua-theme");
  } catch {
    /* storage unavailable */
  }
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = stored === "dark" || (stored !== "light" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
})();

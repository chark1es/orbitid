// Applies the stored theme before first paint, resolving it exactly as initTheme() in
// packages/ui/src/theme-provider.tsx does (including the "system" fallback when storage is blocked).
(() => {
  let stored = null;
  try {
    stored = localStorage.getItem("orbitid-theme");
  } catch {
    /* Storage can be blocked; fall back to "system", as initTheme() does. */
  }
  const theme = stored === "light" || stored === "dark" ? stored : "system";
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true);
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  for (const icon of document.querySelectorAll('link[rel="icon"][data-scheme]')) {
    icon.media = icon.dataset.scheme === (dark ? "dark" : "light") ? "all" : "not all";
  }
})();

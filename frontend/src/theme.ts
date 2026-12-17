/** The theme a person picks. "system" follows the device. */
export type Theme = "system" | "light" | "dark";

const KEY = "ace.theme";

/** The saved choice. Storage can be blocked, so a failed read means "system". */
export function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {}
  return "system";
}

/** Apply the choice to the page and save it. The CSS reads data-theme on <html>. */
export function setTheme(theme: Theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {}
}

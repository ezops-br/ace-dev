const BACK_KEY = "ace.github.back";

/** Keeps the page to come back to, then the browser goes to GitHub in this tab. */
export function goToGitHub(url: string, back: string) {
  try {
    sessionStorage.setItem(BACK_KEY, back);
  } catch {
    // The browser refuses sessionStorage: the page after GitHub goes to its default.
  }
  location.assign(url);
}

/** The page kept before the trip to GitHub, or null. */
export function keptBack() {
  try {
    return sessionStorage.getItem(BACK_KEY);
  } catch {
    return null;
  }
}

/** A bordered row with a radio button. `off`: it can not be picked. */
export const choiceRow = (chosen: boolean, off = false) =>
  `flex min-h-12 items-center gap-3 rounded-lg border px-4 py-2 text-[15px] ${
    chosen ? "border-primary bg-brand/40" : off ? "text-muted-foreground" : "cursor-pointer hover:border-border-strong"
  }`;

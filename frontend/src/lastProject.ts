// The project a person works in, for each workspace. Home's project field and the project links of the
// side bar both read it, so changing it in one place changes it everywhere.
import { useSyncExternalStore } from "react";

const key = (workspaceId: number) => `ace.project.${workspaceId}`;

/** Kept here too, so the choice lasts until the next load when the browser refuses localStorage. */
const kept = new Map<number, number>();
const listeners = new Set<() => void>();

/** The project id used last in this workspace, or null. The caller checks that the project still exists. */
export function lastProject(workspaceId: number): number | null {
  try {
    const saved = Number(localStorage.getItem(key(workspaceId)));
    if (Number.isSafeInteger(saved) && saved > 0) return saved;
  } catch {
    // The browser refuses localStorage.
  }
  return kept.get(workspaceId) ?? null;
}

export function rememberProject(workspaceId: number, projectId: number) {
  if (lastProject(workspaceId) === projectId) return;
  kept.set(workspaceId, projectId);
  try {
    localStorage.setItem(key(workspaceId), String(projectId));
  } catch {
    // The browser refuses localStorage: the choice lasts until the page is loaded again.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab changed it.
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
}

/** The project used last, kept current: a page that calls `rememberProject` updates every page that reads this. */
export function useLastProject(workspaceId: number): number | null {
  return useSyncExternalStore(subscribe, () => lastProject(workspaceId), () => null);
}

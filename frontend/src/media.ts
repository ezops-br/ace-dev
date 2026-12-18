import { useSyncExternalStore } from "react";

/** True while the screen matches a CSS media query, like "(min-width: 1280px)". */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (change) => {
      addEventListener("resize", change);
      return () => removeEventListener("resize", change);
    },
    () => matchMedia(query).matches,
  );
}

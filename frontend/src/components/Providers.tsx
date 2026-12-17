import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api";
import { type CardFacts, textLink } from "./AuthCard";
import { keepRoom } from "./signInRoom";

// Google's script. Only what the page uses of it.
type Gsi = {
  initialize: (options: {
    client_id: string;
    nonce: string;
    auto_select: boolean;
    callback: (response: { credential: string }) => void;
  }) => void;
  renderButton: (parent: HTMLElement, options: Record<string, string | number>) => void;
};
const gsi = () => (window as unknown as { google?: { accounts?: { id?: Gsi } } }).google?.accounts?.id;

/** Loads Google's script once. It fails on a network error, a blocker, or no `google.accounts.id` after it loads. */
function loadScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (gsi()) return resolve();
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client?hl=en";
    script.async = true;
    // Removed on failure, so a new try loads it again.
    script.onload = () => (gsi() ? resolve() : (script.remove(), reject(new Error("Google's script did not set up."))));
    script.onerror = () => (script.remove(), reject(new Error("Google's script did not load.")));
    document.head.append(script);
  });
}

/**
 * What the provider buttons of /login and /sign-up do: Google's popup gives an ID token, GitHub
 * takes the browser away. A refusal shows under the list.
 * `destination`: where a signed in person goes; /login gives the same one as the password sign-in.
 * `roomToKeep`: the room to keep over the trip to GitHub, or null (see signInRoom.ts).
 * `working`: one of them runs, so the other buttons and the main button wait.
 */
export function useProviders(destination: () => string = () => "/", roomToKeep: () => string | null = () => null) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const google = useMutation({
    mutationFn: api.googleSignIn,
    onSuccess: () => {
      queryClient.clear();
      navigate(destination(), { replace: true });
    },
    // After any refusal the nonce may be old: ask again. The page keeps what it shows, and Google's button is drawn again if the nonce changed.
    onError: () => void queryClient.refetchQueries({ queryKey: ["sign-in"] }),
  });
  const github = useMutation({
    // The room is kept only after the start answered, for the trip that its address starts.
    mutationFn: async () => {
      const answer = await api.githubSignIn();
      await keepRoom(answer.url, roomToKeep());
      return answer;
    },
    onSuccess: ({ url }) => window.location.assign(url),
  });
  // Back from GitHub with the browser's Back button: the page never stays on "Opening GitHub...".
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => event.persisted && github.reset();
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [github.reset]);

  return {
    /** GitHub is opening until the browser leaves: its mutation is done, the page is not gone yet. */
    openingGitHub: github.isPending || github.isSuccess,
    signingInWithGoogle: google.isPending,
    working: google.isPending || github.isPending || github.isSuccess,
    error: (google.error ?? github.error)?.message ?? null,
    /** A new try of the form removes the error of the last try. */
    clear: () => {
      google.reset();
      github.reset();
    },
    startGoogle: (credential: string) => {
      github.reset();
      google.mutate(credential);
    },
    startGitHub: () => {
      google.reset();
      github.mutate();
    },
  };
}

/** The theme in use now: the person's pick, else the device. Google's button is drawn once, so it reads this when it is drawn. */
const darkNow = () => {
  const picked = document.documentElement.dataset.theme;
  return picked ? picked === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
};

/**
 * Google's own button, drawn by Google's script, at a fixed size so nothing moves when it arrives.
 * `color-scheme: normal`: Google's iframe says light, and a dark page would give it an opaque box.
 */
function GooglePlace(props: {
  google: { clientId: string; nonce: string };
  busy: boolean;
  onCredential: (credential: string) => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">(gsi() ? "ready" : "loading");
  const box = useRef<HTMLDivElement>(null);
  const onCredential = useRef(props.onCredential);
  useEffect(() => {
    onCredential.current = props.onCredential;
  });
  const load = () => {
    setState("loading");
    loadScript().then(
      () => setState("ready"),
      () => setState("failed"),
    );
  };
  useEffect(() => {
    if (state === "loading") load();
  }, []);
  // Set up once per nonce: a new nonce draws the button again in the same place.
  useEffect(() => {
    const google = gsi();
    if (state !== "ready" || !box.current || !google) return;
    google.initialize({
      client_id: props.google.clientId,
      nonce: props.google.nonce,
      auto_select: false,
      callback: (response) => onCredential.current(response.credential),
    });
    google.renderButton(box.current, {
      type: "standard",
      // The new look is light by default: a quiet outline pill. In dark, Google's dark pill.
      theme: darkNow() ? "filled_black" : "outline",
      size: "large",
      shape: "pill",
      text: "continue_with",
      locale: "en",
      width: 240,
    });
  }, [state, props.google.clientId, props.google.nonce]);

  return (
    <div
      role="group"
      aria-label="Google sign-in"
      aria-disabled={props.busy}
      inert={props.busy}
      className={`flex h-11 w-[260px] items-center justify-center [color-scheme:normal] ${props.busy ? "opacity-60" : ""}`}
    >
      {state === "ready" && <div ref={box} />}
      {state === "loading" && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading Google sign-in.
        </p>
      )}
      {state === "failed" && (
        <p className="text-sm text-muted-foreground">
          Google sign-in could not load.{" "}
          <button type="button" className={`${textLink} rounded-sm`} onClick={load}>
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * The divider and the buttons of the providers that are on, with the status and the refusal under
 * them. Nothing when none is on. `busy`: the form is sending. `onTry`: removes the error of the form.
 */
export function Providers(props: { facts: CardFacts; providers: ReturnType<typeof useProviders>; busy: boolean; onTry: () => void }) {
  const { providers, facts } = props;
  if (!facts || (!facts.google && !facts.github)) return null;
  const busy = props.busy || providers.working;

  return (
    <>
      <div aria-hidden className="mt-6 flex items-center gap-3 text-sm text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      <div className="mt-4 flex flex-col items-center">
        {facts.google && (
          <GooglePlace
            google={facts.google}
            busy={busy}
            onCredential={(credential) => {
              props.onTry();
              providers.startGoogle(credential);
            }}
          />
        )}
        {/* A quiet round button, the width of Google's pill: the main button is the one loud thing. */}
        {facts.github && (
          <button
            type="button"
            className={`btn-quiet w-60 ${facts.google ? "mt-2.5" : ""}`}
            disabled={busy}
            onClick={() => {
              props.onTry();
              providers.startGitHub();
            }}
          >
            {providers.openingGitHub ? "Opening GitHub..." : "Continue with GitHub"}
          </button>
        )}
      </div>
      {providers.signingInWithGoogle && (
        <p role="status" className="mt-3 text-center text-sm text-muted-foreground">
          Signing in with Google...
        </p>
      )}
      {providers.error && (
        <p role="alert" className="error-text mt-3 text-center">
          {providers.error}
        </p>
      )}
    </>
  );
}

import { useMutation, useQuery } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "../api";
import { LOG_COMMAND, checkEmailWords } from "./check-email";
import { CodeBlock } from "./CodeBlock";

/** Archivo 700, 26px: the size of the empty-board card title, the card these pages follow. */
export const cardTitle = "font-display text-[26px] leading-[1.2] font-bold text-balance";
/** The muted line under the title. */
export const cardLine = "mt-1 text-sm text-muted-foreground";
/** A link, or a button that reads as one, inside a sentence. */
export const textLink = "font-medium text-primary hover:underline";

/**
 * What the card pages need from the server, or null when it did not answer. The web keeps no
 * number of its own. `life`: how long a password link works, like "1 hour". `wait`: the time
 * before the server sends a human a new link, in words ("a minute") and in milliseconds. Each is
 * null when the answer has no good number for it; the pages then leave out what needs it.
 * `localEdition`: the server writes the password link to its log, not to an email.
 */
export type CardFacts = {
  signUp: boolean;
  life: string | null;
  wait: { words: string; ms: number } | null;
  /** Null when Google is off. Else what Google's script needs to draw its button. */
  google: { clientId: string; nonce: string } | null;
  github: boolean;
  localEdition: boolean;
} | null;

/** The number, when it is a finite number above 0. */
const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/** "1 hour", "2 hours", "30 minutes". */
const minutesInWords = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;

/** "a minute", "2 minutes", "30 seconds". */
const secondsInWords = (seconds: number) =>
  seconds % 60 !== 0 ? `${seconds} seconds` : seconds === 60 ? "a minute" : `${seconds / 60} minutes`;

/**
 * The frame of the pages for a visitor with no session: one card in the middle of the screen.
 * It shows the card only once the server said what sign in allows,
 * so nothing moves while the person types. The answer is kept for the visit.
 */
export function AuthCard(props: { children: (facts: CardFacts) => ReactNode }) {
  const signIn = useQuery({ queryKey: ["sign-in"], queryFn: api.signIn, staleTime: Infinity });
  const minutes = positive(signIn.data?.passwordLinkMinutes);
  const seconds = positive(signIn.data?.passwordLinkWaitSeconds);
  const facts: CardFacts = signIn.data
    ? {
        signUp: signIn.data.signUp === true,
        life: minutes === null ? null : minutesInWords(minutes),
        wait: seconds === null ? null : { words: secondsInWords(seconds), ms: seconds * 1000 },
        google: signIn.data.google ?? null,
        github: signIn.data.github === true,
        localEdition: signIn.data.localEdition === true,
      }
    : null;

  return (
    // min-h-full, not h-full: a tall card on a short screen scrolls and keeps its top.
    <div className="flex min-h-full items-center justify-center p-6">
      {signIn.isPending ? (
        <p className="text-muted-foreground">Loading.</p>
      ) : (
        <div className="w-full max-w-sm rounded-2xl bg-card p-6 shadow-lg md:p-9">
          {props.children(facts)}
        </div>
      )}
    </div>
  );
}

/** A password field with its eye, to check a typo before sending. The eye never sends the form. */
export function PasswordField(props: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  autoFocus?: boolean;
  describedBy?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        id={props.id}
        type={shown ? "text" : "password"}
        autoComplete={props.autoComplete}
        autoFocus={props.autoFocus}
        aria-describedby={props.describedBy}
        className="field pr-10 [&::-ms-reveal]:hidden"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <button
        type="button"
        aria-label={shown ? "Hide password" : "Show password"}
        aria-controls={props.id}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground hover:text-foreground"
        onClick={() => setShown(!shown)}
      >
        {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
      </button>
    </div>
  );
}

/** The title of a view that takes the place of a form. Focus goes to it, so a screen reader reads the new view. */
export function ViewTitle(props: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <h1 ref={ref} tabIndex={-1} className={`${cardTitle} outline-none`}>
      {props.children}
    </h1>
  );
}

/**
 * "Check your email", in place of the form that asked for the link. `signUp`: after a sign up,
 * which always sends a link. Otherwise the email may have no account, so the words say "if".
 * Inside the server's wait a new request sends nothing, so `send it again` shows only after it.
 * In the local edition it says how to find the link in the app's log instead.
 */
export function CheckEmail(props: { email: string; signUp: boolean; facts: CardFacts }) {
  const wait = props.facts?.wait ?? null;
  const waitMs = wait?.ms ?? null;
  // "wait": inside the wait after the first send. "again": inside the wait after a new send. "ready": a new send is offered.
  const [line, setLine] = useState<"wait" | "again" | "ready">("wait");
  const resend = useMutation({
    mutationFn: () => api.passwordLink(props.email),
    onSuccess: () => setLine("again"),
  });
  useEffect(() => {
    if (line === "ready" || waitMs === null) return;
    const timer = setTimeout(() => setLine("ready"), waitMs);
    return () => clearTimeout(timer);
  }, [line, waitMs]);

  const email = <span className="font-medium text-foreground">{props.email}</span>;
  const life = props.facts?.life && ` It works for ${props.facts.life}.`;
  const words = checkEmailWords(props.facts?.localEdition === true, props.facts?.life ?? null, wait?.words ?? null);

  return (
    <>
      <ViewTitle>{words.title}</ViewTitle>
      {words.before !== null ? (
        <>
          <p className={cardLine}>{words.before}</p>
          <div className="mt-3">
            <CodeBlock code={LOG_COMMAND} copyLabel="Copy command" />
          </div>
          <p className="mt-3 text-sm text-muted-foreground">{words.after}</p>
        </>
      ) : (
        <p className={cardLine}>
          {props.signUp ? (
            <>
              We sent a link to {email}. Open it to choose your password.{life}
            </>
          ) : (
            <>
              If {email} has an ACE account, we sent it a link to choose a new password.{life}
            </>
          )}
        </p>
      )}
      <p className="mt-4 text-sm text-muted-foreground">
        {line === "wait" && words.waiting}
        {line === "again" && words.again}
        {line === "ready" && (
          <>
            {words.ready !== null && <>{words.ready} </>}
            {/* rounded-sm: the focus ring is rounded like the others. */}
            <button
              type="button"
              className={`${textLink} rounded-sm disabled:opacity-60`}
              disabled={resend.isPending}
              onClick={() => resend.mutate()}
            >
              {resend.isPending ? words.sending : words.resend}
            </button>
            {words.ready !== null && "."}
          </>
        )}
      </p>
      {resend.error && <p role="alert" className="error-text mt-2">{resend.error.message}</p>}
      <div className="mt-6 flex justify-end">
        <Link className="btn-quiet" to="/login">
          Back to sign in
        </Link>
      </div>
    </>
  );
}

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ApiError, api } from "../api";
import { AuthCard, PasswordField, type CardFacts, CheckEmail, ViewTitle, cardLine, cardTitle, textLink } from "../components/AuthCard";

/** "/forgot-password": asks for the email that gets a link to choose a new password. It works with sign up closed. */
export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const send = useMutation({ mutationFn: (to: string) => api.passwordLink(to) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate(email);
  };

  return (
    <AuthCard>
      {(facts) =>
        // The email that was sent, not the field: it can change while the request runs.
        send.isSuccess ? (
          <CheckEmail email={send.variables} signUp={false} facts={facts} />
        ) : (
          <>
            <h1 className={cardTitle}>Forgot your password?</h1>
            <p className={cardLine}>
              Remembered it?{" "}
              <Link className={textLink} to="/login">
                Sign in
              </Link>
            </p>
            <form onSubmit={submit} noValidate className="mt-6">
              <label className="label" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                autoFocus
                className="field"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              {send.error && <p role="alert" className="error-text mt-3">{send.error.message}</p>}
              <button type="submit" className="btn-primary mt-6 w-full" disabled={send.isPending}>
                {facts?.localEdition
                  ? send.isPending ? "Requesting…" : "Request a reset link"
                  : send.isPending ? "Sending..." : "Send me a link"}
              </button>
            </form>
          </>
        )
      }
    </AuthCard>
  );
}

/** The answers of the server that mean the link can not be used. */
type Refusal = "link_expired" | "link_invalid" | "link_used";
const isRefusal = (code: string | undefined): code is Refusal =>
  code === "link_expired" || code === "link_invalid" || code === "link_used";

/** In place of the form, when the link can not be used. Each way out leads to a new link or to sign in. */
function BadLink(props: { refusal: Refusal; email: string; facts: CardFacts }) {
  const navigate = useNavigate();
  const send = useMutation({ mutationFn: () => api.passwordLink(props.email) });
  // The local edition writes the link to the log, so its buttons request a link, not send one.
  const local = props.facts?.localEdition === true;

  if (send.isSuccess) return <CheckEmail email={props.email} signUp={false} facts={props.facts} />;
  // The link set the password, so the next step is to sign in. /login has "Forgot password?".
  if (props.refusal === "link_used") {
    return (
      <>
        <ViewTitle>This link was already used</ViewTitle>
        <p className={cardLine}>Your password is set. Sign in with it.</p>
        <div className="mt-6 flex justify-end gap-2">
          {local && (
            <Link className="btn-text" to="/forgot-password">
              Request a new link
            </Link>
          )}
          <Link className="btn-primary" to="/login">
            Sign in
          </Link>
        </div>
      </>
    );
  }
  const expired = props.refusal === "link_expired";
  return (
    <>
      <ViewTitle>{expired ? "This link has expired" : "This link does not work"}</ViewTitle>
      {expired
        ? props.facts?.life && <p className={cardLine}>A link works for {props.facts.life}.</p>
        : <p className={cardLine}>It may be cut short, or a newer link replaced it.</p>}
      {send.error && <p role="alert" className="error-text mt-3">{send.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <Link className="btn-text" to="/login">
          Back to sign in
        </Link>
        {/* A link with no email can not say where to send: the person types it on /forgot-password. */}
        <button
          type="button"
          className="btn-primary"
          disabled={send.isPending}
          onClick={() => (props.email ? send.mutate() : navigate("/forgot-password"))}
        >
          {local ? (send.isPending ? "Requesting…" : "Request a new link") : send.isPending ? "Sending..." : "Send a new link"}
        </button>
      </div>
    </>
  );
}

/**
 * "/set-password#secret=...&email=...": the page of the link in the password email, for a new
 * account and for a forgotten password. Opening it sends nothing: the secret goes to the server
 * only when the person presses the button, so a mail scanner that opens the link does not use it.
 * The email is only shown, for the person and their password manager: the secret alone decides
 * the account.
 */
export function SetPasswordPage() {
  const { hash } = useLocation();
  const link = new URLSearchParams(hash.slice(1));
  // A new link in the same tab starts the page again: nothing typed for, or refused to, the old link stays.
  return <SetPassword key={hash} secret={link.get("secret") ?? ""} email={link.get("email") ?? ""} />;
}

function SetPassword({ secret, email }: { secret: string; email: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const save = useMutation({
    mutationFn: () => api.choosePassword(secret, password),
    onSuccess: () => {
      queryClient.clear();
      // replace: Back does not open the used link again.
      navigate("/", { replace: true });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  const code = save.error instanceof ApiError ? save.error.code : undefined;
  const refusal = !secret ? "link_invalid" : isRefusal(code) ? code : null;

  return (
    <AuthCard>
      {(facts) =>
        refusal ? (
          <BadLink refusal={refusal} email={email} facts={facts} />
        ) : (
          <>
            <h1 className={cardTitle}>Choose your password</h1>
            <form onSubmit={submit} noValidate className="mt-6">
              <label className="label" htmlFor="email">
                Email
              </label>
              {/* readOnly, not disabled: a disabled field is skipped by screen readers and password managers. */}
              <input
                id="email"
                type="email"
                readOnly
                autoComplete="username"
                className="field bg-muted text-muted-foreground"
                value={email}
              />
              <label className="label mt-4" htmlFor="password">
                Password
              </label>
              <PasswordField
                id="password"
                autoComplete="new-password"
                autoFocus
                describedBy="password-hint"
                value={password}
                onChange={setPassword}
              />
              <p id="password-hint" className="mt-1.5 text-sm text-muted-foreground">
                At least 8 characters.
              </p>
              {save.error && <p role="alert" className="error-text mt-3">{save.error.message}</p>}
              <button type="submit" className="btn-primary mt-6 w-full" disabled={save.isPending}>
                {save.isPending ? "Saving..." : "Save and sign in"}
              </button>
            </form>
          </>
        )
      }
    </AuthCard>
  );
}

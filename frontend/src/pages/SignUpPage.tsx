import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { api } from "../api";
import { AuthCard, CheckEmail, ViewTitle, cardLine, cardTitle, textLink } from "../components/AuthCard";
import { Providers, useProviders } from "../components/Providers";

/**
 * "/sign-up": a person with no account gives a name and an email, and gets an email with a link
 * to choose a password. The server answers the same for every email, so the page never says
 * whether the email has an account.
 */
export function SignUpPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const providers = useProviders();
  const signUp = useMutation({
    mutationFn: (input: { name: string; email: string }) => api.signUp(input.name, input.email),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    providers.clear();
    signUp.mutate({ name, email });
  };

  return (
    <AuthCard>
      {(facts) => {
        // The email that was sent, not the field: it can change while the request runs.
        if (signUp.isSuccess) return <CheckEmail email={signUp.variables.email} signUp facts={facts} />;
        // With no answer the page does not know whether sign up is open, so it does not say "closed".
        if (!facts) {
          return (
            <>
              <ViewTitle>ACE did not answer</ViewTitle>
              <p className={cardLine}>Reload the page to try again.</p>
              <div className="mt-6 flex justify-end">
                <Link className="btn-quiet" to="/login">
                  Back to sign in
                </Link>
              </div>
            </>
          );
        }
        // A view, not a jump to /login: a person who followed a link here learns why there is no form.
        if (!facts.signUp) {
          return (
            <>
              <ViewTitle>Sign up is closed</ViewTitle>
              <p className={cardLine}>
                This ACE server does not take new accounts. Ask an owner of your team's workspace to add you.
              </p>
              <div className="mt-6 flex justify-end">
                <Link className="btn-quiet" to="/login">
                  Back to sign in
                </Link>
              </div>
            </>
          );
        }
        return (
          <>
            <h1 className={cardTitle}>Create your ACE account</h1>
            <p className={cardLine}>
              Already have an account?{" "}
              <Link className={textLink} to="/login">
                Sign in
              </Link>
            </p>
            <p className="mt-3 text-sm text-muted-foreground">You get a new workspace, named after you.</p>

            <form onSubmit={submit} noValidate className="mt-6">
              <label className="label" htmlFor="name">
                Name
              </label>
              <input
                id="name"
                type="text"
                autoComplete="name"
                autoFocus
                className="field"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <label className="label mt-4" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                aria-describedby="email-hint"
                className="field"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              {/* A sign-up form with no password is not what most people expect: this says where it comes from. */}
              <p id="email-hint" className="mt-1.5 text-sm text-muted-foreground">
                We send a link here to choose your password.
              </p>

              {signUp.error && <p role="alert" className="error-text mt-3">{signUp.error.message}</p>}
              <button type="submit" className="btn-primary mt-6 w-full" disabled={signUp.isPending || providers.working}>
                {signUp.isPending ? "Creating account..." : "Create account"}
              </button>
            </form>
            <Providers facts={facts} providers={providers} busy={signUp.isPending} onTry={signUp.reset} />
          </>
        );
      }}
    </AuthCard>
  );
}

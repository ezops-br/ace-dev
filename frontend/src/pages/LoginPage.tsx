import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api";
import { AuthCard, PasswordField, cardLine, cardTitle, textLink } from "../components/AuthCard";
import { Providers, useProviders } from "../components/Providers";
import { requestedProductLink } from "../product-links";

/** Only a canonical local room can be resumed after sign-in. */
export function requestedPlanRoom(path: string): string | null {
  return /^\/w\/[1-9]\d*\/p\/[1-9]\d*\/planning\/[1-9]\d*\/?$/.test(path) ? path : null;
}

export function requestedSignInPath(path: string): string | null {
  return /^\/w\/[1-9]\d*\/cards\/[1-9]\d*\?comment=[1-9]\d*$/.test(path)
    ? path : requestedPlanRoom(path) ?? requestedProductLink(path);
}

export function LoginPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // The same destination as the password sign-in, so a person who came for a room lands in it either way.
  const providers = useProviders(
    () => requestedSignInPath(window.location.hash.slice(1)) ?? "/",
    () => requestedSignInPath(window.location.hash.slice(1)),
  );
  const login = useMutation({
    mutationFn: () => api.login(email, password),
    onSuccess: () => {
      queryClient.clear();
      navigate(requestedSignInPath(window.location.hash.slice(1)) ?? "/", { replace: true });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    providers.clear();
    login.mutate();
  };

  return (
    <AuthCard>
      {(facts) => (
        <>
          <h1 className={cardTitle}>Sign in to ACE</h1>
          {/* Every visitor with no session lands here, also one who has no account. */}
          <p className={cardLine}>
            {facts?.signUp ? (
              <>
                New to ACE?{" "}
                <Link className={textLink} to="/sign-up">
                  Create an account
                </Link>
              </>
            ) : (
              "No account? Ask an owner of your team's workspace to add you."
            )}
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
            <label className="label mt-4" htmlFor="password">
              Password
            </label>
            <PasswordField
              id="password"
              autoComplete="current-password"
              value={password}
              onChange={setPassword}
            />
            <div className="mt-2 flex justify-end">
              <Link className={`text-sm ${textLink}`} to="/forgot-password">
                Forgot password?
              </Link>
            </div>

            {login.error && <p role="alert" className="error-text mt-3">{login.error.message}</p>}
            <button type="submit" className="btn-primary mt-6 w-full" disabled={login.isPending || providers.working}>
              {login.isPending ? "Signing in..." : "Sign in"}
            </button>
          </form>
          <Providers facts={facts} providers={providers} busy={login.isPending} onTry={login.reset} />
        </>
      )}
    </AuthCard>
  );
}

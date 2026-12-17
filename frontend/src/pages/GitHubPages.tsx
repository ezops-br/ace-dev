import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { type GitHubSignIn, api } from "../api";
import { cardTitle } from "../components/AuthCard";
import { takeRoom } from "../components/signInRoom";
import { choiceRow, keptBack } from "../github";
import { requestedSignInPath } from "./LoginPage";

const sentence = "text-[15px] text-muted-foreground";

/**
 * The frame of the login page, a little wider for the list. The pages GitHub sends the human
 * back to: they have no workspace in the address, so they have no side bar.
 */
function Frame(props: { children: ReactNode }) {
  return (
    // min-h-full, not h-full: a long list on a short screen scrolls and keeps its top.
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-[480px] rounded-2xl bg-card p-6 shadow-lg md:p-9">{props.children}</div>
    </div>
  );
}

function Done(props: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-[15px] font-medium">
      <Check size={16} className="shrink-0 text-primary" /> {props.children}
    </p>
  );
}

function BackToAce(props: { to: string; primary?: boolean }) {
  const navigate = useNavigate();
  return (
    <div className="mt-6 flex justify-end">
      <button type="button" className={props.primary ? "btn-primary" : "btn-quiet"} onClick={() => navigate(props.to)}>
        Back to ACE
      </button>
    </div>
  );
}

/** The owner picks which installation of the App GitHub showed them to connect to the workspace. */
function PickAccount(props: {
  workspaceId: number;
  workspaceName: string | undefined;
  installUrl: string | null | undefined;
  answer: Extract<GitHubSignIn, { purpose: "connect" }>;
}) {
  const navigate = useNavigate();
  const { choices, pick } = props.answer;
  const free = choices.filter((one) => !one.here);
  // When exactly one account can be picked, it is chosen at the start.
  const [chosen, setChosen] = useState(free.length === 1 ? free[0]!.id : null);
  const integrations = `/w/${props.workspaceId}/integrations`;
  const connect = useMutation({
    mutationFn: (id: number) => api.connectGitHub(props.workspaceId, id, pick),
    // Linked, or already here: the new row on the page is the proof.
    onSuccess: () => navigate(integrations, { replace: true }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen !== null) connect.mutate(chosen);
  };
  const cancel = (
    <button type="button" className="btn-text" onClick={() => navigate(integrations)}>
      Cancel
    </button>
  );

  if (choices.length === 0) {
    return (
      <>
        <h1 className={cardTitle}>Connect GitHub</h1>
        <p className={`mt-1 ${sentence}`}>ACE's GitHub App is not installed on any GitHub account you can see.</p>
        <div className="mt-6 flex justify-end gap-2">
          {cancel}
          {props.installUrl && (
            <a className="btn-primary" href={props.installUrl}>
              Install the App on GitHub
            </a>
          )}
        </div>
      </>
    );
  }
  return (
    <form onSubmit={submit}>
      <h1 className={cardTitle}>Connect GitHub</h1>
      <p className={`mt-1 ${sentence}`}>
        ACE's GitHub App is installed on these accounts. Pick the one to connect to {props.workspaceName}.
      </p>
      <div role="radiogroup" aria-label="GitHub account" className="mt-5 flex flex-col gap-2">
        {choices.map((one) => (
          <label key={one.id} className={choiceRow(chosen === one.id, one.here)}>
            <input
              type="radio"
              name="account"
              className="size-4 shrink-0 accent-primary"
              disabled={one.here}
              checked={chosen === one.id}
              onChange={() => setChosen(one.id)}
            />
            <span className="min-w-0 flex-1 truncate">{one.account}</span>
            {one.here && <span className="shrink-0 text-sm text-muted-foreground">Connected here</span>}
          </label>
        ))}
      </div>
      {/* The same tab: a second tab would leave this pick open, and it ends after 10 minutes. */}
      {props.installUrl && (
        <a className="mt-4 block w-fit rounded-sm text-sm font-medium text-primary hover:underline" href={props.installUrl}>
          Install the App on another GitHub account
        </a>
      )}
      {connect.error && <p role="alert" className="error-text mt-3">{connect.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        {cancel}
        <button type="submit" className="btn-primary" disabled={chosen === null || connect.isPending}>
          {connect.isPending ? "Connecting..." : "Connect"}
        </button>
      </div>
    </form>
  );
}

/** "/github/callback" for a state of a workspace: GitHub sends the signed in human back here after its page. */
function WorkspaceCallbackPage() {
  const [params] = useSearchParams();
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";
  const cancelled = params.get("error") === "access_denied";
  // The state starts with the id of the workspace and a dot. It is the one thing the web reads in it.
  const digits = /^(\d+)\./.exec(state)?.[1];
  const workspaceId = digits === undefined ? null : Number(digits);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const github = useQuery({
    queryKey: ["github", workspaceId],
    queryFn: () => api.github(workspaceId!),
    enabled: workspaceId !== null,
  });
  // With no code or no workspace, the web can not ask the server.
  const complete = !cancelled && code !== "" && workspaceId !== null;
  const signIn = useMutation({ mutationFn: (w: number) => api.githubCallback(w, code, state) });
  // Once: GitHub's code works only once.
  useEffect(() => {
    if (complete) signIn.mutate(workspaceId);
  }, []);
  const back = keptBack() ?? (workspaceId === null ? "/" : `/w/${workspaceId}`);

  if (!complete || signIn.error) {
    return (
      <Frame>
        <h1 className={cardTitle}>GitHub sign-in did not finish</h1>
        <p role="alert" className="error-text mt-2">
          {cancelled
            ? "You cancelled on GitHub. Nothing changed."
            : (signIn.error?.message ?? "This GitHub sign-in is not complete. Start again.")}
        </p>
        <BackToAce to={back} />
      </Frame>
    );
  }
  const answer = signIn.data;
  if (!answer) {
    return (
      <Frame>
        <div role="status" className="flex items-center gap-3 text-[15px] text-muted-foreground">
          <LoaderCircle size={20} className="shrink-0 animate-spin text-primary" /> Finishing the GitHub sign-in.
        </div>
      </Frame>
    );
  }
  if (answer.purpose === "link") {
    return (
      <Frame>
        <Done>Linked as @{answer.me.login}.</Done>
        <p className={`mt-2 ${sentence}`}>Your GitHub account is linked.</p>
        <BackToAce to={back} />
      </Frame>
    );
  }
  return (
    <Frame>
      <PickAccount
        workspaceId={workspaceId}
        workspaceName={me.data?.workspaces.find((one) => one.id === workspaceId)?.name}
        installUrl={github.data?.installUrl}
        answer={answer}
      />
    </Frame>
  );
}

/**
 * "/github/setup": GitHub opens it after an install of the App, or a change of one. It calls no
 * server route, because anyone can open this address with any parameters.
 */
export function GitHubSetupPage() {
  const update = useSearchParams()[0].get("setup_action") === "update";
  return (
    <Frame>
      <Done>{update ? "Saved on GitHub." : "Installed on GitHub."}</Done>
      <p className={`mt-2 ${sentence}`}>
        {update ? "ACE uses the updated access when it reads project results." : "Press Connect GitHub in ACE to finish."}
      </p>
      <BackToAce to={keptBack() ?? "/"} primary />
    </Frame>
  );
}

/**
 * "/github/callback" with a sign-in state (it starts with `sign-in.`): the person has no session.
 * It sends the code and the state once, signs the person in or says why not. It reads nothing else
 * from the server.
 */
function SignInCallbackPage() {
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";
  const error = params.get("error");
  const complete = error === null && code !== "" && state !== "";
  // The room kept for this trip, if any. Read once at the start: its entry goes on any outcome of this trip.
  const [room] = useState(() => takeRoom(state));
  const signIn = useMutation({
    mutationFn: () => api.githubSignInCallback(code, state),
    onSuccess: async () => {
      queryClient.clear();
      // Checked again here: the stored text is not trusted. A document load, not the router: the next page starts fresh.
      const kept = await room;
      window.location.replace((kept && requestedSignInPath(kept)) || "/");
    },
  });
  // Once: GitHub's code works only once.
  useEffect(() => {
    if (complete) signIn.mutate();
  }, []);

  if (!complete || signIn.error) {
    const words =
      error === "access_denied"
        ? "You cancelled on GitHub. Nothing changed."
        : error !== null
          ? "GitHub did not finish the sign-in. Start again."
          : (signIn.error?.message ?? "This sign-in is not complete. Start again.");
    return (
      <Frame>
        <h1 className={cardTitle}>GitHub sign-in did not finish</h1>
        <p role="alert" className="error-text mt-2">
          {words}
        </p>
        <div className="mt-6 flex justify-end">
          <Link className="btn-quiet" to="/login">
            Back to sign in
          </Link>
        </div>
      </Frame>
    );
  }
  return (
    <Frame>
      <div role="status" className="flex items-center gap-3 text-[15px] text-muted-foreground">
        <LoaderCircle size={20} className="shrink-0 animate-spin text-primary" /> Finishing the GitHub sign-in.
      </div>
    </Frame>
  );
}

/** "/github/callback": a sign-in state and a state of a workspace go to different pages before any request is made. */
export function GitHubCallbackPage() {
  const state = useSearchParams()[0].get("state") ?? "";
  return state.startsWith("sign-in.") ? <SignInCallbackPage /> : <WorkspaceCallbackPage />;
}

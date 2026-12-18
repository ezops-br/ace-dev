import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Shell } from "../components/Shell";
import { PullConflict } from "../components/PullRequests";
import { NewTicketDialog } from "../components/NewTicketDialog";
import { api, type ProjectResult } from "../api";

const stamp = (date: string) => new Date(date).toLocaleString();
const kinds = { pull_request: "Pull request", deployment: "Deployment", aws_cost: "AWS cost" };
const heading = "font-display text-2xl font-bold";
const panel = "space-y-3 rounded-lg border bg-card p-4";

function Detail({ w, p, id }: { w: number; p: number; id: number }) {
  const client = useQueryClient(),
    navigate = useNavigate();
  const report = useQuery({ queryKey: ["result", w, p, id], queryFn: () => api.result(w, p, id) });
  const [draft, setDraft] = useState(false);
  const discussion = useMutation({
    mutationFn: () => api.discussResult(w, p, id),
    onSuccess: ({ id: chat }) => {
      void client.invalidateQueries({ queryKey: ["conversations", w] });
      navigate(`/w/${w}/p/${p}/chat/${chat}`);
    },
  });
  if (report.error)
    return (
      <p role="alert" className="error-text">
        {report.error.message}
      </p>
    );
  const row = report.data;
  if (!row) return <p role="status">Loading result…</p>;
  const openPull = row.kind === "pull_request" && (row.status === "open" || row.status === "draft");
  const facts = openPull ? { ...row.facts, Conflicts: row.facts.Conflicts ?? "" } : row.facts;
  return (
    <>
      <Link className="text-primary" to={`/w/${w}/p/${p}/results`}>
        Back to results
      </Link>
      <header>
        <h1 className={heading}>{row.title}</h1>
        <p>
          {kinds[row.kind]} · {row.source}
        </p>
      </header>
      <section className={panel}>
        <h2 className="font-semibold">{row.status}</h2>
        <dl className="grid gap-2">
          {Object.entries(facts).map(([name, value]) => (
            <div className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-4" key={name}>
              <dt className="text-muted-foreground">{row.kind === "pull_request" && name === "Conflicts" ? "Merge status" : name}</dt>
              <dd className="min-w-0 wrap-anywhere">
                {row.kind === "pull_request" && name === "Conflicts" ? (
                  <PullConflict state={value} base={row.facts["Base branch"]} />
                ) : name === "Deployment log" && URL.parse(value)?.protocol === "https:" ? (
                  <a className="text-primary underline" href={value} target="_blank" rel="noreferrer">
                    Open deployment log
                  </a>
                ) : (
                  value
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-muted-foreground">Observed {stamp(row.observedAt)}</p>
        {row.url && (
          <a className="text-primary underline" href={row.url} target="_blank" rel="noreferrer">
            View source
          </a>
        )}
      </section>
      <div className="flex flex-wrap gap-3">
        <button className="btn-quiet" disabled={discussion.isPending} onClick={() => discussion.mutate()}>
          Discuss privately
        </button>
        {row.cardDeleted ? (
          <p>Linked card #{row.cardId} was deleted.</p>
        ) : row.cardId ? (
          <Link className="btn-primary" to={`/w/${w}/cards/${row.cardId}`}>
            Open card #{row.cardId}
          </Link>
        ) : (
          <button className="btn-primary" onClick={() => setDraft(true)}>
            Create card
          </button>
        )}
      </div>
      {discussion.error && (
        <p role="alert" className="error-text">
          {discussion.error.message}
        </p>
      )}
      {draft && (
        <NewTicketDialog
          workspaceId={w}
          initialTitle={row.title}
          initialDescription={[
            row.source,
            row.status,
            ...Object.entries(row.facts).map(([k, v]) => k + ": " + v),
            row.url,
          ]
            .filter(Boolean)
            .join("\n")}
          onClose={() => setDraft(false)}
          create={async (input) => {
            const card = await api.createResultCard(w, p, id, input);
            client.setQueryData(["result", w, p, id], { ...row, cardId: card.id });
            void client.invalidateQueries({ queryKey: ["results", w, p] });
            return card;
          }}
        />
      )}
    </>
  );
}

function DeploymentForm({ w, p, opened }: { w: number; p: number; opened: (r: ProjectResult) => void }) {
  const projects = useQuery({ queryKey: ["projects", w], queryFn: () => api.projects(w) });
  const repos = projects.data?.find((project) => project.id === p)?.repos ?? [];
  const [choice, setChoice] = useState("");
  const repo = repos.includes(choice) ? choice : (repos[0] ?? "");
  const load = useMutation({
    mutationFn: () => api.readDeploymentResult(w, p, repo),
    onSuccess: (answer) => {
      if (answer.result) opened(answer.result);
    },
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        load.mutate();
      }}
    >
      <label className="label" htmlFor="deployment-repo">
        Project repository
      </label>
      <select
        id="deployment-repo"
        className="field"
        value={repo}
        onChange={(e) => {
          setChoice(e.target.value);
          load.reset();
        }}
      >
        {repos.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      {projects.isSuccess && !repo && <p>Link a repository in project settings to read deployments.</p>}
      <button className="btn-quiet" disabled={!repo || load.isPending}>
        Read latest deployment
      </button>
      {load.data?.result === null && <p role="status">GitHub has no deployments for {repo}.</p>}
      {(load.error || projects.error) && (
        <p role="alert" className="error-text">
          {(load.error ?? projects.error)?.message}
        </p>
      )}
    </form>
  );
}

function Collection({ w, p }: { w: number; p: number }) {
  const [url, setUrl] = useState("");
  const [params, setParams] = useSearchParams();
  const source = params.get("source") === "deployment" ? "deployment" : "pull_request";
  const client = useQueryClient(),
    navigate = useNavigate();
  const list = useQuery({ queryKey: ["results", w, p], queryFn: () => api.results(w, p) });
  const opened = (row: ProjectResult) => {
    void client.invalidateQueries({ queryKey: ["results", w, p] });
    client.setQueryData(["result", w, p, row.id], row);
    navigate(`/w/${w}/p/${p}/results/${row.id}`);
  };
  const pull = useMutation({ mutationFn: () => api.readPullResult(w, p, url), onSuccess: opened });
  const parsed = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/i.exec(url.trim());
  return (
    <>
      <h1 className={heading}>Results</h1>
      <section className={panel}>
        <label htmlFor="result-source" className="label">
          Source
        </label>
        <select
          id="result-source"
          className="field"
          value={source}
          onChange={(e) => setParams({ source: e.target.value })}
        >
          <option value="pull_request">{kinds.pull_request}</option>
          <option value="deployment">{kinds.deployment}</option>
        </select>
        {source === "deployment" ? (
          <DeploymentForm w={w} p={p} opened={opened} />
        ) : (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              pull.mutate();
            }}
          >
            <label htmlFor="pr-source" className="label">
              GitHub pull request URL
            </label>
            <input
              id="pr-source"
              className="field"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            {parsed && (
              <p>
                {parsed[1]} #{parsed[2]}
              </p>
            )}
            <button className="btn-quiet" disabled={pull.isPending}>
              Read pull request
            </button>
            {pull.error && (
              <p role="alert" className="error-text">
                {pull.error.message}
              </p>
            )}
          </form>
        )}
      </section>
      <section className={panel}>
        <h2 className="font-semibold">Result history</h2>
        {list.error && (
          <p role="alert" className="error-text">
            {list.error.message}
          </p>
        )}
        {list.isPending && <p role="status">Loading results…</p>}
        {list.data?.length === 0 && <p>No results yet.</p>}
        {list.data?.map((row) => (
          <div className="border-t pt-3" key={row.id}>
            <Link className="font-semibold text-primary" to={`/w/${w}/p/${p}/results/${row.id}`}>
              {row.title}
            </Link>
            <p className="text-sm text-muted-foreground">
              {kinds[row.kind]} · {row.source} · {row.status} · {stamp(row.observedAt)}
            </p>
          </div>
        ))}
      </section>
    </>
  );
}

export function ResultsPage() {
  const { w, p, resultId } = useParams(),
    workspace = Number(w),
    project = Number(p);
  return (
    <Shell workspaceId={workspace} projectId={project} results>
      <main key={w + "/" + p + "/" + resultId} className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 md:px-8">
        {resultId ? (
          <Detail w={workspace} p={project} id={Number(resultId)} />
        ) : (
          <Collection w={workspace} p={project} />
        )}
      </main>
    </Shell>
  );
}

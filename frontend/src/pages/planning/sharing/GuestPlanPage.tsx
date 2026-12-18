import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation } from "react-router";
import { api, ApiError } from "../../../api";
import { Dialog } from "../../../components/Dialog";
import { DependencyBoard } from "../DependencyBoard";
import { RevisionFact } from "../PlanningControls";
import { ScopeMarkdown } from "../ScopeMarkdown";

export function GuestPlanPage() {
  const token = useLocation().hash.slice(1);
  const [selectedKey, select] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["guest-plan", token], queryFn: ({ signal }) => api.guestPlan(token, signal), gcTime: 0,
    refetchInterval: (result) => result.state.error ? false : 30_000,
  });
  const scope = query.data;
  const selected = scope?.tasks.find((task) => task.key === selectedKey);
  if (query.error || !scope) {
    const unavailable = query.error instanceof ApiError && query.error.status === 404;
    return <main className="mx-auto max-w-3xl p-6 md:p-12">
      <h1 className="font-display text-2xl font-bold">{unavailable ? "Guest link unavailable" : "Shared plan"}</h1>
      {query.error && !unavailable ? <button className="btn-quiet mt-3" onClick={() => void query.refetch()}>Try again</button> :
        <p className="mt-3 text-muted-foreground" role="status">{unavailable ? "Ask the person who shared the plan for a new link." : "Loading plan…"}</p>}
    </main>;
  }
  return <main className="mx-auto max-w-5xl space-y-7 px-4 py-8 md:px-8 md:py-12">
    <header>
      <div className="flex items-center gap-3 text-sm text-muted-foreground">Shared plan <RevisionFact revision={scope.revision} /></div>
      <h1 className="font-display mt-3 text-3xl font-bold wrap-anywhere">{scope.title}</h1>
    </header>
    <section aria-label="Brief"><h2 className="mb-2 font-display text-xl font-semibold">Brief</h2><ScopeMarkdown text={scope.brief} /></section>
    {scope.overview && scope.overview !== scope.brief && <section aria-label="Overview">
      <h2 className="mb-2 font-display text-xl font-semibold">Overview</h2><ScopeMarkdown text={scope.overview} />
    </section>}
    {scope.assumptions.length > 0 && <section><h2 className="mb-2 font-display text-xl font-semibold">Assumptions</h2>
      <ul className="list-disc space-y-1 pl-5">{scope.assumptions.map((line, i) => <li key={i} className="wrap-anywhere">{line}</li>)}</ul>
    </section>}
    <section aria-label="Tasks"><h2 className="mb-3 font-display text-xl font-semibold">Tasks ({scope.tasks.length})</h2>
      {scope.tasks.length ? <DependencyBoard draft={scope} showLines onOpen={(task) => select(task.key)} /> : <p>No tasks in this revision.</p>}
    </section>
    {selected && <Dialog title={selected.title} form onClose={() => select(null)}>
      <ScopeMarkdown text={selected.description || "No description."} />
      {!!selected.dependsOn?.length && <p className="mt-4 text-sm">Depends on {scope.tasks.filter(
        (task) => selected.dependsOn?.includes(task.key),
      ).map((task) => task.title).join(", ")}.</p>}
    </Dialog>}
  </main>;
}

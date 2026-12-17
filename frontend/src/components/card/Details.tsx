import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { GitPullRequest, Plus, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { type Card, type ListedMember, type Member, PR_STATE_WORDS, api, prLabel } from "../../api";
import { memberLabel } from "../../member";

/**
 * The card's pull requests: links that open in a new tab, the state of each when it is known, a
 * cross on each that removes it, and a way to add one. `onAdded`: a PR was added, so its state can be read.
 */
export function LinkedPrs(props: { workspaceId: number; card: Card; onAdded: () => void }) {
  const { workspaceId, card } = props;
  const queryClient = useQueryClient();
  // The address being typed. Null means: the form is closed.
  const [draft, setDraft] = useState<string | null>(null);
  const show = (saved: Card) => queryClient.setQueryData(["card", workspaceId, card.id], saved);
  const add = useMutation({
    mutationFn: (url: string) => api.addPr(workspaceId, card.id, url),
    onSuccess: (saved) => {
      show(saved);
      setDraft(null);
      props.onAdded();
    },
  });
  const remove = useMutation({
    mutationFn: (prId: number) => api.removePr(workspaceId, card.id, prId),
    onSuccess: show,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate((draft ?? "").trim());
  };
  const cancel = () => {
    add.reset();
    setDraft(null);
  };
  const below = card.prs.length > 0 ? "mt-2" : "";

  return (
    <section className="border-t py-5">
      <h2 className="mb-3 text-sm font-semibold">Linked</h2>
      {card.prs.length > 0 && (
        <ul className="flex flex-col gap-2">
          {card.prs.map((pr) => {
            const label = prLabel(pr.url);
            return (
              <li key={pr.id} className="flex min-h-8 items-center gap-1 text-sm">
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  title={pr.url}
                  className="flex min-w-0 flex-1 items-center gap-2.5 hover:underline"
                >
                  <GitPullRequest size={16} className="shrink-0 text-muted-foreground" />
                  <span className="truncate font-mono text-[13px] font-medium text-primary">{label}</span>
                </a>
                {pr.state && (
                  <span className="shrink-0 pl-2 text-sm text-muted-foreground">{PR_STATE_WORDS[pr.state]}</span>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  title="Remove"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
                  disabled={remove.isPending && remove.variables === pr.id}
                  onClick={() => remove.mutate(pr.id)}
                >
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {draft === null ? (
        <button
          type="button"
          className={`-ml-2.5 inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold text-primary hover:bg-muted ${below}`}
          onClick={() => setDraft("")}
        >
          <Plus size={13} /> Add pull request
        </button>
      ) : (
        <form className={below} onSubmit={submit}>
          <input
            aria-label="Pull request address"
            className={`field bg-muted ${add.error ? "border-destructive" : ""}`}
            placeholder="https://github.com/org/repo/pull/1"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") cancel();
            }}
          />
          {add.error && (
            <p role="alert" className="error-text mt-2">
              {add.error.message}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button type="submit" className="btn-primary" disabled={add.isPending}>
              {add.isPending ? "Adding..." : "Add"}
            </button>
            <button type="button" className="btn-text" onClick={cancel}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {remove.error && (
        <p role="alert" className="error-text mt-2">
          {remove.error.message}
        </p>
      )}
    </section>
  );
}

/** The rows of Details that give the card to a member, or to nobody. A pick saves at once. */
export function Assignee(props: {
  members: UseQueryResult<ListedMember[]>;
  assignee: Member | null;
  value: number | null | undefined;
  /** The workspace's ACE agent. Null or missing when there is none. */
  managedAgentId?: number | null;
  pendingLabel?: string;
  saving: boolean;
  saveError: Error | null;
  onSave: (assigneeId: number | null) => void;
}) {
  const { members, assignee } = props;
  const myId = useQuery({ queryKey: ["me"], queryFn: api.me }).data?.user.id;
  const isManaged = (member: Member) => member.id === props.managedAgentId || member.managed === true;
  // ACE, my agents, people, then the other agents by owner and name.
  const group = (member: Member) => isManaged(member) ? 0 : member.kind === "human" ? 2 : member.ownerId === myId ? 1 : 3;
  const ownerNameOf = (member: Member | ListedMember) => ("ownerName" in member ? (member.ownerName ?? "") : "");
  const options: (Member | ListedMember)[] = (members.data ?? (assignee ? [assignee] : [])).toSorted(
    (a, b) =>
      group(a) - group(b) ||
      (group(a) === 3 ? ownerNameOf(a).localeCompare(ownerNameOf(b)) : 0) ||
      a.name.localeCompare(b.name) || a.id - b.id,
  );
  const waiting = props.value === undefined;
  const missing = typeof props.value === "number" && !options.some((member) => member.id === props.value);
  const error = members.error ?? props.saveError;

  return (
    <>
      <dt>
        <label className="text-muted-foreground" htmlFor="assignee">
          Assignee
        </label>
      </dt>
      <dd className="min-w-0">
        <select
          id="assignee"
          className={`field bg-muted disabled:opacity-60 ${props.value ? "" : "text-muted-foreground"}`}
          disabled={!members.data || props.saving}
          value={waiting ? "pending" : props.value ?? ""}
          onChange={(event) => props.onSave(event.target.value === "" ? null : Number(event.target.value))}
        >
          {options.map((member) => (
            <option key={member.id} value={member.id}>
              {isManaged(member) ? member.name : memberLabel(member, myId)}
            </option>
          ))}
          <option value="">No assignee</option>
          {waiting && <option value="pending" disabled>{props.pendingLabel}</option>}
          {missing && <option value={props.value ?? ""} disabled>{members.data ? "Unavailable assignee" : "Loading…"}</option>}
        </select>
      </dd>
      {error && (
        <p role="alert" className="error-text col-span-2">
          {error.message}
        </p>
      )}
    </>
  );
}

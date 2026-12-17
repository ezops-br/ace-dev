import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, REFRESH_MS, STATUSES, type Status } from "../api";
import { defaultAgentQuery } from "../default-agent";
import { waitsForDefault } from "./agents/agents";
import { Assignee } from "./card/Details";
import { Dialog } from "./Dialog";

/**
 * The "New ticket" dialog. `create` makes the card and answers it, so the dialog can open it.
 * `initialTitle` and `initialDescription` fill it in, as a failed workflow does; the human can
 * change them. The board and the "New card to fix it" action both use this one dialog.
 */
export function NewTicketDialog(props: {
  workspaceId: number;
  initialTitle?: string;
  initialDescription?: string;
  boardTicket?: boolean;
  create: (input: { title: string; description: string; status?: Status; assigneeId?: number | null }) => Promise<{ id: number }>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState(props.initialTitle ?? "");
  const [description, setDescription] = useState(props.initialDescription ?? "");
  const [status, setStatus] = useState<Status>("todo");
  // Undefined follows the workspace preference. Null is an explicit choice for this ticket.
  const [override, setOverride] = useState<number | null>();
  const preferenceQuery = defaultAgentQuery(props.workspaceId);
  const isSavingPreference = useIsMutating({ mutationKey: preferenceQuery.queryKey }) > 0;
  const preference = useQuery({ ...preferenceQuery, enabled: props.boardTicket === true, refetchInterval: REFRESH_MS });
  const defaultId = preference.isFetchedAfterMount && !preference.isError && !isSavingPreference
    ? preference.data?.defaultAgentId : undefined;
  const assigneeId = override === undefined ? defaultId : override;
  const members = useQuery({
    queryKey: ["members", props.workspaceId],
    queryFn: () => api.members(props.workspaceId),
    enabled: props.boardTicket === true,
    // Another session can choose a newly added agent before this dialog has seen it.
    refetchInterval: ({ state }) => waitsForDefault(defaultId, state.data) ? REFRESH_MS : false,
  });
  const titleField = useRef<HTMLInputElement>(null);
  const create = useMutation({
    mutationFn: () => props.create({
      title,
      description,
      ...(props.boardTicket && { status, ...(override !== undefined && { assigneeId: override }) }),
    }),
    onSuccess: async (card) => {
      await queryClient.invalidateQueries({ queryKey: ["cards"] });
      // The workflow can close its dialog as part of creating the card.
      if (!props.boardTicket) navigate(`/w/${props.workspaceId}/cards/${card.id}`);
    },
  });
  const canSubmit = !create.isPending && (!props.boardTicket || assigneeId === null ||
    members.data?.some((member) => member.id === assigneeId));
  // The dialog's own effect opens it first, so this one can put the cursor at the end of the prefill.
  useEffect(() => {
    const field = titleField.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    create.mutate(undefined, {
      onSuccess: (card) => {
        // If the board was left while the request ran, keep the destination the user chose.
        if (props.boardTicket) navigate(`/w/${props.workspaceId}/cards/${card.id}`);
      },
    });
  };

  return (
    <Dialog title="New ticket" wide form onClose={props.onClose}>
      <form onSubmit={submit}>
        <input
          ref={titleField}
          aria-label="Title"
          placeholder="Title"
          className="font-display -mx-2 w-[calc(100%+1rem)] rounded-md border border-transparent px-2 py-1 text-[22px] leading-[1.3] font-bold placeholder:text-muted-foreground hover:border-input focus:border-input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <textarea
          aria-label="Description"
          placeholder="Describe the feature or the bug in your own words."
          className="field mt-4 h-auto resize-y py-2.5"
          rows={8}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        {props.boardTicket && (
          <dl className="mt-4 grid grid-cols-[84px_1fr] items-center gap-y-2 text-sm">
            <dt><label className="text-muted-foreground" htmlFor="initial-status">Status</label></dt>
            <dd><select id="initial-status" className="field bg-muted" value={status}
              onChange={event => setStatus(event.target.value as Status)}>
              {STATUSES.map(one => <option key={one.value} value={one.value}>{one.label}</option>)}
            </select></dd>
            <Assignee members={members} assignee={null} value={assigneeId}
              managedAgentId={preference.data?.managedAgentId}
              pendingLabel={preference.isError ? "Choose an assignee" : "Loading default…"}
              saving={create.isPending} saveError={null} onSave={setOverride} />
            {preference.error && override === undefined && (
              <div className="col-span-2 flex items-center gap-2">
                <p role="alert" className="error-text">Couldn’t load your default agent.</p>
                <button type="button" className="btn-text" disabled={preference.isFetching} onClick={() => void preference.refetch()}>Try again</button>
              </div>
            )}
          </dl>
        )}
        {create.error && (
          <p role="alert" className="error-text mt-3">
            {create.error.message}
          </p>
        )}
        <div className="dialog-footer">
          <button type="button" className="btn-text" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            {create.isPending ? "Creating..." : "Create ticket"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

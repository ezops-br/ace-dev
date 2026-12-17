import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, type Card, type CardText, api } from "../../api";

/** Capture the text the editor opened with, even while the page keeps reading updates. */
export function useCardTextEdit(workspaceId: number, cardId: number, field: keyof CardText) {
  const client = useQueryClient();
  const key = ["card", workspaceId, cardId];
  const [draft, setDraft] = useState<{ value: string; expected: string } | null>(null);
  const mutation = useMutation({
    mutationFn: ({ value, expected }: NonNullable<typeof draft>) =>
      api.updateCard(workspaceId, cardId, { [field]: value, expected: { [field]: expected } }),
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    onSuccess: (card) => {
      client.setQueryData<Card>(key, (read) => read ? { ...read, [field]: card[field], updatedAt: card.updatedAt } : card);
      setDraft(null);
    },
    onSettled: () => void client.invalidateQueries({ queryKey: key, exact: true }),
  });
  const conflict = mutation.error instanceof ApiError && mutation.error.code === "CARD_TEXT_CONFLICT"
    ? mutation.error.current?.[field]
    : undefined;
  const discard = () => {
    setDraft(null);
    mutation.reset();
  };
  return {
    draft,
    conflict,
    discard,
    error: mutation.error,
    pending: mutation.isPending,
    begin: (text: string) => setDraft((open) => open ?? { value: text, expected: text }),
    change: (value: string) => setDraft((open) => open && { ...open, value }),
    save() {
      if (!draft || mutation.isPending || conflict !== undefined) return;
      if (draft.value === draft.expected) discard();
      else mutation.mutate(draft);
    },
    saveDraft() {
      if (draft && conflict !== undefined && !mutation.isPending) {
        const resolved = { value: draft.value, expected: conflict };
        setDraft(resolved);
        mutation.mutate(resolved);
      }
    },
  };
}

export function CardTextFeedback({ edit, field }: {
  edit: ReturnType<typeof useCardTextEdit>;
  field: keyof CardText;
}) {
  if (!edit.error) return null;
  if (edit.conflict === undefined) return <p role="alert" className="error-text mt-2">{edit.error.message}</p>;
  return (
    <div className="mt-3 rounded-lg border bg-muted p-3 text-sm">
      <p role="alert" className="font-semibold">Someone changed the {field}. Your draft is still in the editor.</p>
      <p className="mt-2 text-muted-foreground">Current {field}</p>
      <p className="mt-1 wrap-break-word whitespace-pre-wrap">{edit.conflict || "No description."}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn-quiet" onClick={edit.discard}>Use current</button>
        <button type="button" className="btn-primary" onClick={edit.saveDraft}>Save my draft</button>
      </div>
    </div>
  );
}

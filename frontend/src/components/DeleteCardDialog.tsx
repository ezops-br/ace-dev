import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type Card, api } from "../api";
import { Dialog } from "./Dialog";

export function DeleteCardDialog(props: {
  workspaceId: number;
  card: Card;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.deleteCard(props.workspaceId, props.card.id),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["card", props.workspaceId, props.card.id] });
      await queryClient.invalidateQueries({ queryKey: ["cards"] });
      props.onDeleted();
    },
  });

  return (
    <Dialog title={`Delete #${props.card.id}?`} onClose={props.onClose}>
      {/* The dialog title keeps 20px under it for a form; here the card title sits 8px under it. */}
      <p className="-mt-3 text-[15px] font-medium wrap-break-word">{props.card.title}</p>
      <p className="mt-2 text-[15px] text-muted-foreground">
        The card and its comments are removed for everyone on this project.
        {props.card.run && ` The work of ${props.card.assignee?.name} on this card stops.`} This cannot be undone.
      </p>
      {remove.error && (
        <p role="alert" className="error-text mt-3">
          {remove.error.message}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep it
        </button>
        <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {remove.isPending ? "Deleting..." : "Delete card"}
        </button>
      </div>
    </Dialog>
  );
}

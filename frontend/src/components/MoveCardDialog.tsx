import { useMutation } from "@tanstack/react-query";
import { type Card, STATUSES, type Status, api } from "../api";
import { Dialog } from "./Dialog";

/**
 * The question before a move that stops work (`stopsWork` in card.ts). The same one for a drop,
 * a "Move to" row and the Status field. It sends the move itself, so a refusal shows here.
 */
export function MoveCardDialog(props: {
  workspaceId: number;
  card: Card;
  to: Status;
  onClose: () => void;
  onMoved: (saved: Card) => void | Promise<void>;
}) {
  const { card } = props;
  const move = useMutation({
    mutationFn: () => api.updateCard(props.workspaceId, card.id, { status: props.to }),
    onSuccess: props.onMoved,
  });
  const column = STATUSES.find((status) => status.value === props.to)?.label;

  return (
    <Dialog title={`Move #${card.id} to ${column}?`} onClose={props.onClose}>
      {/* The dialog title keeps 20px under it for a form; here the card title sits 8px under it. */}
      <p className="-mt-3 text-[15px] font-medium wrap-break-word">{card.title}</p>
      <p className="mt-2 text-[15px] text-muted-foreground">The work of {card.assignee?.name} on this card stops.</p>
      {move.error && (
        <p role="alert" className="error-text mt-3">
          {move.error.message}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep it
        </button>
        <button type="button" className="btn-danger" disabled={move.isPending} onClick={() => move.mutate()}>
          {move.isPending ? "Moving..." : "Move and stop work"}
        </button>
      </div>
    </Dialog>
  );
}

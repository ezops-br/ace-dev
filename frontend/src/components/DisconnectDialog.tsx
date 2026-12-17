import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Dialog } from "./Dialog";

/**
 * The confirm before a disconnect on the Integrations page. `disconnect` makes the call and
 * refreshes what changed; the dialog closes when it is done, and stays open with the server's
 * sentence when it is refused.
 */
export function DisconnectDialog(props: {
  name: string;
  sentence: ReactNode;
  disconnect: () => Promise<unknown>;
  onClose: () => void;
}) {
  const disconnect = useMutation({ mutationFn: props.disconnect, onSuccess: props.onClose });

  return (
    <Dialog title={`Disconnect ${props.name}?`} onClose={props.onClose}>
      <p className="-mt-3 text-[15px] text-muted-foreground">{props.sentence}</p>
      {disconnect.error && <p role="alert" className="error-text mt-3">{disconnect.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep it
        </button>
        <button type="button" className="btn-danger" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
          {disconnect.isPending ? "Disconnecting..." : "Disconnect"}
        </button>
      </div>
    </Dialog>
  );
}

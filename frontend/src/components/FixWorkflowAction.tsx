import { Plus } from "lucide-react";
import { useState } from "react";
import { type Workflow, api } from "../api";
import { NewTicketDialog } from "./NewTicketDialog";

/** The words the pipeline answer holds for a failed run. */
export type FixPrefill = { title: string; description: string };

/** One workflow run as the pipeline answer shows it: a failed run carries the dialog's words. */
export type FixRun = Workflow & { fix?: FixPrefill };

/**
 * The action on a failed workflow row. The words come in the pipeline answer, so pressing the
 * button opens the New ticket dialog directly, with no other read. Its state lives here, so the
 * card page and the Pull requests panel do not pass it around.
 */
export function FixWorkflowAction({ workspaceId, cardId, workflowId, fix }: { workspaceId: number; cardId: number; workflowId: number; fix: FixPrefill }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      {/* Under 768px the button goes to its own line, at the left edge under the name. */}
      <button
        type="button"
        className="-my-1 inline-flex h-8 shrink-0 basis-full items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold text-primary hover:bg-muted md:ml-auto md:basis-auto"
        onClick={() => setOpen(true)}
      >
        <Plus size={13} /> New card to fix it
      </button>
      {open && (
        <NewTicketDialog
          workspaceId={workspaceId}
          initialTitle={fix.title}
          initialDescription={fix.description}
          create={async (input) => {
            const made = await api.fixCard(workspaceId, cardId, { workflowId, ...input });
            // The page opens the new card; close this dialog first so it does not stay open.
            setOpen(false);
            return made;
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, type Plan } from "../../api";
import { Dialog } from "../../components/Dialog";

export function PublishPlanDialog(props: {
  workspaceId: number;
  projectName: string;
  plan: Plan;
  onReload: () => void;
  onPublished: (plan: Plan) => void;
  onClose: () => void;
}) {
  const { plan, workspaceId } = props;
  // An open confirmation must continue to name the exact scope the person saw.
  const [reviewed] = useState(plan);
  const publish = useMutation({
    mutationFn: () => api.publishPlan(workspaceId, reviewed.projectId, reviewed.id, reviewed.revision),
  });
  const conflict = publish.error instanceof ApiError && publish.error.status === 409;
  const stale = plan.revision !== reviewed.revision || conflict;
  const published = plan.status === "published";
  return (
    <Dialog title={`Move revision ${reviewed.revision} to Development?`} dismissible={!publish.isPending} onClose={props.onClose}>
      <p className="-mt-3 text-[15px] font-medium wrap-anywhere">{reviewed.title}</p>
      <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
        This adds {reviewed.tasks.length} {reviewed.tasks.length === 1 ? "card" : "cards"} to <strong className="font-semibold text-foreground">To do</strong> in{" "}
        <strong className="font-semibold wrap-anywhere text-foreground">{props.projectName}</strong>. People with access to this project board can see the cards. Starting execution is a separate action.
      </p>
      {published ? <p role="status" className="mt-4 text-[15px] font-medium">Revision {plan.revision} is published.</p> : stale ? (
        <p role="alert" className="error-text mt-4">
          {plan.revision !== reviewed.revision ? `Revision ${plan.revision} is now saved. Review the latest scope before publishing.`
            : "The saved scope changed. Reload the latest revision before publishing."}
        </p>
      ) : publish.error && <p role="alert" className="error-text mt-4">{publish.error.message}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        {published ? <button type="button" className="btn-primary" disabled={publish.isPending} onClick={props.onClose}>View published plan</button> : stale ? (
          <button type="button" className="btn-quiet" onClick={() => { props.onReload(); props.onClose(); }}>Review latest scope</button>
        ) : (
          <>
            <button type="button" className="btn-text" disabled={publish.isPending} onClick={props.onClose}>Cancel</button>
            <button type="button" className="btn-primary" disabled={publish.isPending} onClick={() => publish.mutate(undefined, {
              onSuccess: props.onPublished,
              onError: (error) => { if (error instanceof ApiError && error.status === 409) props.onReload(); },
            })}>
              {publish.isPending ? "Moving..." : "Move to Development"}
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type GuestPlanLink } from "../../../api";
import { Dialog } from "../../../components/Dialog";

export function GuestLinkDialog({ workspaceId, projectId, planId, revision, onClose }: {
  workspaceId: number; projectId: number; planId: number; revision: number; onClose: () => void;
}) {
  const [notice, setNotice] = useState("");
  const client = useQueryClient();
  const key = ["plan-guest-link", workspaceId, projectId, planId];
  const query = useQuery({ queryKey: key, queryFn: () => api.planGuestLink(workspaceId, projectId, planId) });
  const change = useMutation({
    mutationFn: async (revoke: GuestPlanLink | null) => {
      if (!revoke) return api.createPlanGuestLink(workspaceId, projectId, planId, revision);
      await api.revokePlanGuestLink(workspaceId, projectId, planId, revoke.token);
      return api.planGuestLink(workspaceId, projectId, planId);
    },
    onSuccess: (link, revoked) => {
      client.setQueryData(key, link);
      setNotice(revoked ? "Guest link revoked." : "Guest link created.");
    },
    onError: () => { void query.refetch(); },
  });
  const link = query.data;
  const url = link ? new URL("/guest/plan#" + link.token, location.origin).href : "";
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Guest link copied.");
    } catch {
      setNotice("Select the guest link and copy it by hand.");
    }
  }
  return <Dialog title="Guest link" form dismissible={!change.isPending} onClose={onClose}>
    {query.isPending ? <p role="status">Loading guest link…</p> : query.error ? (
      <p role="alert" className="error-text">{query.error.message}</p>
    ) : link ? <>
      <p className="text-sm">Anyone with this link can read revision {link.revision} until{" "}
        <time dateTime={link.expiresAt}>{new Date(link.expiresAt).toLocaleString()}</time>.</p>
      <label className="label mt-4">Guest link
        <input className="field mt-1 w-full font-mono text-sm" readOnly value={url} onFocus={(event) => event.target.select()} />
      </label>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className="btn-quiet text-destructive-text" disabled={change.isPending} onClick={() => change.mutate(link)}>Revoke link</button>
        <button className="btn-primary" disabled={change.isPending} onClick={() => void copy()}>Copy link</button>
      </div>
    </> : <>
      <p className="text-sm">Anyone with the link can read revision {revision} and its tasks for seven days.
        Later edits stay in the project.</p>
      <div className="mt-5 flex justify-end">
        <button className="btn-primary" disabled={change.isPending} onClick={() => change.mutate(null)}>Create guest link</button>
      </div>
    </>}
    {change.error && <p role="alert" className="error-text mt-3">{change.error.message}</p>}
    <p role="status" className="mt-2 text-sm text-muted-foreground empty:hidden">{notice}</p>
  </Dialog>;
}

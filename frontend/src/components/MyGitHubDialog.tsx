import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type GitHubMe, api } from "../api";
import { goToGitHub } from "../github";
import { Dialog } from "./Dialog";

const sentence = "text-[15px] text-muted-foreground";

/** The human’s linked GitHub account applies across workspaces. */
export function MyGitHubDialog(props: { workspaceId: number; me: GitHubMe | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["github", props.workspaceId] });
  const link = useMutation({
    mutationFn: () => api.githubAuthorize(props.workspaceId, "link"),
    onSuccess: ({ url }) => goToGitHub(url, location.pathname),
  });
  // Done: the menu row and this dialog show "not linked", from the same answer.
  const unlink = useMutation({ mutationFn: () => api.unlinkGitHub(props.workspaceId), onSuccess: refresh });
  return (
    <Dialog title="My GitHub" onClose={props.onClose}>
      {props.me === null ? (
        <div className="-mt-3">
          <p className={sentence}>
            Link your GitHub account to ACE.
          </p>
          <p className={`mt-2 ${sentence}`}>ACE keeps only who you are on GitHub, never a password or a token.</p>
          {link.error && <p role="alert" className="error-text mt-3">{link.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" onClick={props.onClose}>
              Cancel
            </button>
            {/* It stays busy until the browser has left for GitHub. */}
            <button
              type="button"
              className="btn-primary"
              disabled={link.isPending || link.isSuccess}
              onClick={() => link.mutate()}
            >
              {link.isPending || link.isSuccess ? "Opening GitHub..." : "Link my GitHub"}
            </button>
          </div>
        </div>
      ) : (
        <div className="-mt-3">
          <div className="flex items-center gap-2 text-[15px]">
            <Check size={16} className="shrink-0 text-primary" />
            <span className="min-w-0 truncate">
              Linked as <span className="font-medium">@{props.me.login}</span>
            </span>
            <button
              type="button"
              className="ml-auto h-8 shrink-0 rounded-full px-3 text-sm font-semibold hover:bg-muted disabled:opacity-60"
              disabled={unlink.isPending}
              onClick={() => unlink.mutate()}
            >
              {unlink.isPending ? "Unlinking..." : "Unlink"}
            </button>
          </div>

          {unlink.error && <p role="alert" className="error-text mt-3">{unlink.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" onClick={props.onClose}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

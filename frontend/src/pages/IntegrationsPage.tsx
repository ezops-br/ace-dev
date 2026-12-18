import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";
import { type GitHub, api } from "../api";
import { DisconnectDialog } from "../components/DisconnectDialog";
import { Shell } from "../components/Shell";
import { goToGitHub } from "../github";

type Installation = GitHub["installations"][number];

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium" });

/** "/w/:w/integrations": the outside services of the workspace, one panel per provider the server has. */
export function IntegrationsPage() {
  const workspaceId = Number(useParams().w);
  const queryClient = useQueryClient();
  const [disconnecting, setDisconnecting] = useState<Installation | null>(null);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const github = useQuery({ queryKey: ["github", workspaceId], queryFn: () => api.github(workspaceId) });
  const connect = useMutation({
    mutationFn: () => api.githubAuthorize(workspaceId, "connect"),
    onSuccess: ({ url }) => goToGitHub(url, `/w/${workspaceId}/integrations`),
  });
  const owner = me.data?.workspaces.find((one) => one.id === workspaceId)?.role === "owner";
  // The panels show at once when every answer is in, so the page does not jump.
  const failed = github.error;
  const loaded = github.data;
  const list = github.data?.installations.toSorted((a, b) => a.account.localeCompare(b.account));

  return (
    <Shell workspaceId={workspaceId} place="Integrations">
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        <div className="mb-5">
          <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">Integrations</h1>
          <p className="mt-1 text-[15px] text-muted-foreground">The outside services this workspace is connected to.</p>
        </div>

        {failed && <p role="alert" className="error-text">{failed.message}</p>}
        {!loaded && !failed && <p className="text-muted-foreground">Loading.</p>}
        {loaded && !failed && !github.data.available && (
          <p className="text-[15px] text-muted-foreground">
            No integrations are configured for this workspace.
          </p>
        )}
        {loaded && !failed && (
          <div className="space-y-4">
            {github.data.available && list && (
              <div className="max-w-[1010px] rounded-xl border bg-card">
                {/* Under 768px the head stacks: the sentence, then the button, left aligned. */}
                <div className="px-4 py-4 md:flex md:items-start md:justify-between md:gap-6 md:px-6 md:py-5">
                  <div>
                    <h2 className="text-base font-semibold">GitHub</h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Connect GitHub to read pull requests and deployment results for your projects.
                    </p>
                    {!owner && (
                      <p className="mt-1 text-sm text-muted-foreground">
                        Only an owner of the workspace can connect or disconnect an account.
                      </p>
                    )}
                    {connect.error && <p role="alert" className="error-text mt-2">{connect.error.message}</p>}
                  </div>
                  {owner && (
                    <button
                      type="button"
                      className="btn-quiet mt-4 shrink-0 md:mt-0"
                      disabled={connect.isPending || connect.isSuccess}
                      onClick={() => connect.mutate()}
                    >
                      {connect.isPending || connect.isSuccess ? "Opening GitHub..." : "Connect GitHub"}
                    </button>
                  )}
                </div>
                {list.length === 0 ? (
                  <p className="border-t px-4 py-4 text-sm text-muted-foreground md:px-6">
                    No GitHub account connected yet.
                  </p>
                ) : (
                  <ul>
                    {list.map((installation) => (
                      <li key={installation.id} className="flex items-center gap-3 border-t px-4 py-4 md:px-6">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[15px] font-medium">{installation.account}</p>
                          <p className="mt-0.5 text-sm text-muted-foreground">
                            Connected {day(installation.connectedAt)}
                          </p>
                        </div>
                        {owner && (
                          <button
                            type="button"
                            aria-label={`Disconnect ${installation.account}`}
                            className="-my-1 h-8 shrink-0 rounded-full px-3 text-sm font-semibold text-destructive-text hover:bg-muted"
                            onClick={() => setDisconnecting(installation)}
                          >
                            Disconnect
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {owner && list.length > 0 && github.data.installUrl && (
                  <div className="border-t px-4 py-3 text-sm md:px-6">
                    <a
                      href={github.data.installUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-sm font-medium text-primary hover:underline"
                    >
                      Manage the App on GitHub <ExternalLink size={14} />
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {disconnecting && (
        <DisconnectDialog
          name={disconnecting.account}
          sentence={`This workspace will lose access to GitHub results from ${disconnecting.account}. The App stays installed on GitHub.`}
          disconnect={async () => {
            await api.disconnectGitHub(workspaceId, disconnecting.id);
            await queryClient.invalidateQueries({ queryKey: ["github", workspaceId] });
          }}
          onClose={() => setDisconnecting(null)}
        />
      )}
    </Shell>
  );
}

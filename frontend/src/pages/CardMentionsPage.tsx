import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { REFRESH_MS, api } from "../api";
import { Shell } from "../components/Shell";

export function CardMentionsPage() {
  const workspaceId = Number(useParams().w);
  const mentions = useQuery({
    queryKey: ["card-mentions", workspaceId],
    queryFn: () => api.cardMentions(workspaceId),
    refetchInterval: REFRESH_MS,
  });
  return (
    <Shell workspaceId={workspaceId} place="Mentions">
      <div className="max-w-3xl px-4 py-5 md:px-8 md:py-8">
        <h1 className="font-display text-2xl font-bold">Mentions</h1>
        {mentions.error ? (
          <p role="alert" className="error-text mt-4">{mentions.error.message}</p>
        ) : !mentions.data ? (
          <p className="mt-4 text-sm text-muted-foreground">Loading.</p>
        ) : mentions.data.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">No mentions yet.</p>
        ) : (
          <ul className="mt-4 divide-y rounded-xl border bg-card">
            {mentions.data.map(({ cardId, commentId, authorName }) => (
              <li key={commentId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <p><span className="font-semibold">{authorName}</span> mentioned you on card #{cardId}.</p>
                <Link
                  className="font-semibold text-primary hover:underline"
                  to={`/w/${workspaceId}/cards/${cardId}?comment=${commentId}`}
                  aria-label={`Open comment ${commentId} on card #${cardId}`}
                >
                  Open comment
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Shell>
  );
}

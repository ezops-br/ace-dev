import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router";
import { ApiError, api, type Me, SESSION_CHANGE, sessionVersion } from "./api";
import { AgentsPage } from "./pages/AgentsPage";
import { ProductLinkPage } from "./pages/ProductLinkPage";
import { ResultsPage } from "./pages/ResultsPage";
import { ProjectKnowledgePage } from "./pages/ProjectKnowledgePage";
import { CardMentionsPage } from "./pages/CardMentionsPage";
import { ComputersPage } from "./pages/ComputersPage";
import { GitHubCallbackPage, GitHubSetupPage } from "./pages/GitHubPages";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { LoginPage, requestedSignInPath } from "./pages/LoginPage";
import { ForgotPasswordPage, SetPasswordPage } from "./pages/PasswordPages";
import { PeoplePage } from "./pages/PeoplePage";
import { RepositoriesPage } from "./pages/RepositoriesPage";
import { SchedulesPage } from "./pages/SchedulesPage";
import { SignUpPage } from "./pages/SignUpPage";
import { ChatPage, ProjectChatEntry } from "./pages/chat/ChatPage";
import { PlanRoomPage } from "./pages/planning/PlanRoomPage";
import { PlansPage } from "./pages/planning/PlansPage";
import { GuestPlanPage } from "./pages/planning/sharing/GuestPlanPage";
import { workspacePath } from "./product-links";
import "./styles.css";

/** A response can outlive a page or sign-out. Keep its cache and 401 handling in the visit that made it. */
function SessionQueries({ signedIn = false }: { signedIn?: boolean }) {
  const active = useRef(true);
  const [version] = useState(sessionVersion);
  const [client] = useState(() => {
    let userId: number | undefined;
    const onError = (error: Error) => {
      if (active.current && signedIn && version === sessionVersion() && error instanceof ApiError && error.status === 401) {
        active.current = false;
        const path = requestedSignInPath(location.pathname + location.search + location.hash)
          ?? requestedSignInPath(location.pathname + location.search) ?? requestedSignInPath(location.pathname);
        location.replace(path ? `/login#${path}` : "/login");
      }
    };
    return new QueryClient({
      queryCache: new QueryCache({
        onError,
        onSuccess(data, query) {
          if (!active.current || !signedIn || query.queryKey[0] !== "me") return;
          const next = (data as Me).user.id;
          if (userId !== undefined && userId !== next) {
            active.current = false;
            location.reload();
          }
          userId = next;
        },
      }),
      mutationCache: new MutationCache({ onError }),
      defaultOptions: { queries: { retry: false } },
    });
  });

  useLayoutEffect(() => {
    active.current = true;
    const checkSession = () => {
      if (active.current && signedIn && version !== sessionVersion()) {
        active.current = false;
        location.reload();
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_CHANGE || event.key === null) checkSession();
    };
    addEventListener("storage", onStorage);
    // A suspended tab can miss the storage event.
    addEventListener("pageshow", checkSession);
    addEventListener("focus", checkSession);
    checkSession();
    return () => {
      active.current = false;
      removeEventListener("storage", onStorage);
      removeEventListener("pageshow", checkSession);
      removeEventListener("focus", checkSession);
      client.clear();
    };
  }, [client, signedIn, version]);
  return <QueryClientProvider client={client}><Outlet /></QueryClientProvider>;
}

/** "/" opens the signed-in person's first workspace. */
function FirstWorkspace() {
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  if (me.error) return <p role="alert" className="error-text p-8">{me.error.message}</p>;
  if (!me.data) return null;
  const first = me.data.workspaces[0];
  if (!first) return <p className="p-8 text-muted-foreground">You are in no workspace yet.</p>;
  return <Navigate to={workspacePath(first.id, first.slug)} replace />;
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Routes>
      <Route element={<SessionQueries key="public" />}>
        <Route path="/guest/plan" element={<GuestPlanPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/sign-up" element={<SignUpPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/set-password" element={<SetPasswordPage />} />
      </Route>
      <Route element={<SessionQueries key="signed-in" signedIn />}>
        <Route path="/" element={<FirstWorkspace />} />
        <Route path="/workspaces/:workspaceSlug" element={<ProductLinkPage kind="workspace" />} />
        <Route path="/workspaces/:workspaceSlug/projects/:projectKey" element={<ProductLinkPage kind="board" />} />
        <Route path="/workspaces/:workspaceSlug/projects/:projectKey/cards/:cardRef" element={<ProductLinkPage kind="card" />} />
        <Route path="/w/:w" element={<ProductLinkPage kind="workspace" />} />
        <Route path="/w/:w/chat/:id" element={<ChatPage />} />
        <Route path="/w/:w/p/:p" element={<ProductLinkPage kind="board" />} />
        <Route path="/w/:w/p/:p/results/:resultId?" element={<ResultsPage />} />
        <Route path="/w/:w/p/:p/knowledge" element={<ProjectKnowledgePage />} />
        <Route path="/w/:w/p/:p/chat" element={<ProjectChatEntry />} />
        <Route path="/w/:w/p/:p/chat/new" element={<ChatPage />} />
        <Route path="/w/:w/p/:p/chat/:id" element={<ChatPage />} />
        <Route path="/w/:w/p/:p/planning" element={<PlansPage />} />
        <Route path="/w/:w/p/:p/planning/:id" element={<PlanRoomPage />} />
        <Route path="/w/:w/p/:p/schedules" element={<SchedulesPage />} />
        <Route path="/w/:w/p/:p/repositories" element={<RepositoriesPage />} />
        <Route path="/w/:w/cards/:id" element={<ProductLinkPage kind="card" />} />
        <Route path="/w/:w/mentions" element={<CardMentionsPage />} />
        <Route path="/w/:w/computers" element={<ComputersPage />} />
        <Route path="/w/:w/people" element={<PeoplePage />} />
        <Route path="/w/:w/agents" element={<AgentsPage />} />
        <Route path="/w/:w/integrations" element={<IntegrationsPage />} />
        <Route path="/github/callback" element={<GitHubCallbackPage />} />
        <Route path="/github/setup" element={<GitHubSetupPage />} />
      </Route>
    </Routes>
  </BrowserRouter>,
);

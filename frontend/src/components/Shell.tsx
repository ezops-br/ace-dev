import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AtSign,
  Bot,
  CalendarClock,
  FileText,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  FolderGit2,
  House,
  Kanban,
  KeyRound,
  LinkIcon,
  ListTree,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  Plug,
  Plus,
  Settings,
  Sun,
  SunMoon,
  Users,
} from "lucide-react";
import { type FormEvent, Fragment, type ReactNode, useEffect, useState } from "react";
import { Link, useMatch, useNavigate } from "react-router";
import { MAX_PROJECT_DESCRIPTION, api, type Project } from "../api";
import { useMedia } from "../media";
import { initials } from "../member";
import { boardPath, workspacePath } from "../product-links";
import { type Theme, readTheme, setTheme } from "../theme";
import { Dialog } from "./Dialog";
import { Menu, MenuItem } from "./Menu";
import { rememberProject, useLastProject } from "../lastProject";
import { MyGitHubDialog } from "./MyGitHubDialog";

const reposPath = (w: number, p: number) => `/w/${w}/p/${p}/repositories`;
const planningPath = (w: number, p: number) => `/w/${w}/p/${p}/planning`;
const resultsPath = (w:number,p:number) => `/w/${w}/p/${p}/results`;
const knowledgePath = (w: number, p: number) => `/w/${w}/p/${p}/knowledge`;
const chatPath = (w: number, p: number) => `/w/${w}/p/${p}/chat`;
const schedulesPath = (w: number, p: number) => `/w/${w}/p/${p}/schedules`;

/** `onCreated`: what to do with the new project. Default: open its board. */
export function NewProjectDialog(props: {
  workspaceId: number;
  onClose: () => void;
  onCreated?: (project: Project) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () => api.createProject(props.workspaceId, name, description),
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: ["projects", props.workspaceId] });
      props.onClose();
      if (props.onCreated) props.onCreated(project);
      else navigate(boardPath(props.workspaceId, project.id, me.data?.workspaces.find((one) => one.id === props.workspaceId)?.slug, project.key));
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate();
  };

  return (
    <Dialog form title="New project" onClose={props.onClose}>
      <form onSubmit={submit}>
        <label className="label" htmlFor="project-name">
          Name
        </label>
        <input
          id="project-name"
          className="field bg-muted"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <label className="label mt-4" htmlFor="project-description">
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="project-description"
          className="field h-auto min-h-24 resize-y bg-muted py-2.5"
          rows={3}
          maxLength={MAX_PROJECT_DESCRIPTION}
          placeholder="What this project is for. It shows on the board."
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        {create.error && <p role="alert" className="error-text mt-3">{create.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={create.isPending}>
            {create.isPending ? "Creating..." : "Create project"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function ChangePasswordDialog(props: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({ mutationFn: () => api.changePassword(current, next) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change.mutate();
  };

  return (
    <Dialog form title="Change password" onClose={props.onClose}>
      {change.isSuccess ? (
        <div className="-mt-3">
          <p className="flex items-center gap-2 text-[15px] font-medium">
            <Check size={16} className="text-primary" /> Password changed.
          </p>
          <p className="mt-2 text-[15px] text-muted-foreground">Your other sessions were signed out.</p>
          <div className="dialog-footer">
            <button type="button" className="btn-quiet" onClick={props.onClose}>
              Close
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="-mt-3">
          <p className="text-[15px] text-muted-foreground">
            Your other sessions will be signed out. This one stays.
          </p>
          <label className="label mt-5" htmlFor="current-password">
            Current password
          </label>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            className="field bg-muted"
            autoFocus
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
          <label className="label mt-4" htmlFor="new-password">
            New password
          </label>
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            className="field bg-muted"
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">At least 8 characters.</p>
          {change.error && <p role="alert" className="error-text mt-3">{change.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" onClick={props.onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={change.isPending}>
              {change.isPending ? "Changing..." : "Change password"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

const THEMES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: SunMoon },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** A small caps name over a group of links or menu rows. */
const eyebrow = "text-[11px] leading-none font-semibold tracking-[0.14em] text-muted-foreground uppercase";
const crumb =
  "flex max-w-[38vw] items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground md:max-w-[220px]";
/** Under 768px a picker's list hangs from the header, from edge to edge. From 768px, from its button. */
const pickerAnchor = "min-w-0 md:relative";
const pickerPlace = "top-full right-4 left-4 mt-1 md:right-auto md:left-0";
/** The open link is a brand chip with a teal icon. A closed link hovers to muted. */
const linkOpen = "bg-brand font-semibold text-brand-foreground";
const linkClosed = "text-muted-foreground hover:bg-muted hover:text-foreground";
const railIcon = "flex size-11 items-center justify-center rounded-lg";
const wideRow = "flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium";
const avatar = "flex shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-brand-foreground";
const slash = <span className="text-border-strong">/</span>;
/** The line between two groups of the rail. */
const railLine = <span aria-hidden className="h-px w-6 self-center bg-border" />;

const SIDEBAR_KEY = "ace.sidebar";
/** The side bar choice of this browser: wide when nothing is saved. */
function savedWide() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "narrow";
  } catch {
    return true;
  }
}
/** Kept here too, so the choice lasts until the next load when the browser refuses localStorage. */
let sidebarWide = savedWide();

/** The side bar and the top bar with the breadcrumb. The page goes inside. */
export function Shell(props: {
  workspaceId: number;
  projectId?: number;
  cardId?: number;
  /** The page that is open, when it belongs to no project, like "People". */
  place?: "Home" | "Chat" | "My computers" | "People" | "Integrations" | "My agents" | "Mentions";
  /** One of the pages of the project is open, not its board. */
  repositories?: boolean;
  planning?: boolean;
  knowledge?: boolean;
  results?: boolean;
  schedules?: boolean;
  chat?: boolean;
  children: ReactNode;
}) {
  const { workspaceId, projectId, cardId, place, repositories = false, planning = false, knowledge = false, results = false, schedules = false, chat = false } = props;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const inPlanRoom = useMatch("/w/:w/p/:p/planning/:id");
  const [newProject, setNewProject] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [myGitHub, setMyGitHub] = useState(false);
  const [theme, setChosenTheme] = useState(readTheme);
  const [chosenWide, setChosenWide] = useState(sidebarWide);
  // Under 1280px the side bar is always narrow: the board needs the room.
  const wide = useMedia("(min-width: 1280px)") && chosenWide;
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const github = useQuery({ queryKey: ["github", workspaceId], queryFn: () => api.github(workspaceId) });
  const hasGitHub = github.data?.available === true;
  const gitHubMe = github.data?.me ?? null;
  const projects = useQuery({
    queryKey: ["projects", workspaceId],
    queryFn: () => api.projects(workspaceId),
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      queryClient.clear();
      navigate("/login");
    },
  });

  // Home starts its project field from the project used last.
  useEffect(() => {
    if (projectId !== undefined) rememberProject(workspaceId, projectId);
  }, [workspaceId, projectId]);

  const workspace = me.data?.workspaces.find((one) => one.id === workspaceId);
  const project = projects.data?.find((one) => one.id === projectId);
  const myInitials = initials(me.data?.user.name ?? "");
  // The links of the project group use the open project, or the first one when the page has none
  // (Home, People...). With no project at all the group is left out.
  const homeTo = workspacePath(workspaceId, workspace?.slug);
  const lastUsed = useLastProject(workspaceId);
  const browseProject = projectId ?? projects.data?.find((one) => one.id === lastUsed)?.id ?? projects.data?.[0]?.id;
  const chosenBoardPath = (id: number) => boardPath(workspaceId, id, workspace?.slug, projects.data?.find((one) => one.id === id)?.key);
  const boardTo = browseProject === undefined ? homeTo : chosenBoardPath(browseProject);
  const projectPath = results ? resultsPath : knowledge ? knowledgePath : chat ? chatPath : planning ? planningPath : schedules ? schedulesPath : repositories ? reposPath : undefined;
  /** The links by scope: Home, the project, the workspace, then what is the signed in human's own. `bar`: it is in the bottom bar of a phone. */
  const groups = [
    { name: "", links: [{ label: "Home", to: homeTo, icon: House, bar: true, open: place === "Home" || place === "Chat" }] },
    {
      name: "Project",
      links:
        browseProject === undefined
          ? []
          : [
              { label: "Chat", to: chatPath(workspaceId, browseProject), icon: MessageSquare, bar: true, open: chat },
              { label: "Board", to: boardTo, icon: Kanban, bar: true, open: projectId !== undefined && !repositories && !planning && !knowledge && !results && !schedules && !chat },
              { label: "Planning", to: planningPath(workspaceId, browseProject), icon: ListTree, bar: true, open: planning },
              { label: "Results", to: resultsPath(workspaceId,browseProject), icon: FileText, bar:false, open:results },
              { label: "Schedules", to: schedulesPath(workspaceId, browseProject), icon: CalendarClock, bar: false, open: schedules },
              { label: "Repositories", to: reposPath(workspaceId, browseProject), icon: FolderGit2, bar: false, open: repositories },
            ],
    },
    {
      name: "Workspace",
      links: [
        { label: "People", to: `/w/${workspaceId}/people`, icon: Users, bar: false, open: place === "People" },
        { label: "Mentions", to: `/w/${workspaceId}/mentions`, icon: AtSign, bar: false, open: place === "Mentions" },
        ...(hasGitHub
          ? [{ label: "Integrations", to: `/w/${workspaceId}/integrations`, icon: Plug, bar: false, open: place === "Integrations" }]
          : []),
      ],
    },
    {
      name: "My tools",
      links: [
        { label: "My computers", to: `/w/${workspaceId}/computers`, icon: Monitor, bar: false, open: place === "My computers" },
        { label: "My agents", to: `/w/${workspaceId}/agents`, icon: Bot, bar: false, open: place === "My agents" },
      ],
    },
  ].filter((group) => group.links.length > 0);
  // Under 768px the bar holds Home, Chat, Board and Planning. "More" holds the rest, by group.
  const barLinks = groups.flatMap((group) => group.links).filter((link) => link.bar);
  const moreGroups = groups
    .map((group) => ({ ...group, links: group.links.filter((link) => !link.bar) }))
    .filter((group) => group.links.length > 0);
  const moreOpen = moreGroups.some((group) => group.links.some((link) => link.open));
  const barPlace = (open: boolean) =>
    `flex min-w-0 flex-col items-center justify-center gap-1 px-1 text-center text-xs leading-tight font-medium ${open ? "text-primary" : "text-muted-foreground"}`;
  const toggleWide = () => {
    sidebarWide = !chosenWide;
    setChosenWide(sidebarWide);
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarWide ? "wide" : "narrow");
    } catch {
      // The browser refuses localStorage: the choice lasts until the page is loaded again.
    }
  };
  const currentTheme = THEMES.find((one) => one.value === theme) ?? THEMES[0]!;
  const pickTheme = (next: Theme) => {
    setTheme(next);
    setChosenTheme(next);
  };
  const accountRows = (
    <>
      <div className="px-2.5 py-1.5">
        <p className="text-sm font-medium">{me.data?.user.name}</p>
        <p className="text-xs text-muted-foreground">{me.data?.user.email}</p>
      </div>
      {/* A human who signed in with Google or GitHub may have no password. */}
      {me.data?.user.hasPassword && (
        <MenuItem onClick={() => setChangingPassword(true)}>
          <KeyRound size={16} /> Change password
        </MenuItem>
      )}
      {hasGitHub && (
        <MenuItem onClick={() => setMyGitHub(true)}>
          <LinkIcon size={16} />
          {gitHubMe ? (
            <>
              My GitHub <span className="ml-auto min-w-0 pl-4 whitespace-normal text-muted-foreground wrap-anywhere">@{gitHubMe.login}</span>
            </>
          ) : (
            "Link my GitHub"
          )}
        </MenuItem>
      )}
      <div className="mt-1 border-t pt-1">
        <MenuItem onClick={() => logout.mutate()}>
          <LogOut size={16} /> Sign out
        </MenuItem>
      </div>
    </>
  );

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* From 768px: the narrow rail, or from 1280px the wide side bar with the names. */}
      <nav
        className={`hidden shrink-0 flex-col border-r bg-sidebar py-4 md:flex ${wide ? "w-[220px] px-3" : "w-[72px] items-center gap-4"}`}
      >
        <div className={`flex items-center gap-3 ${wide ? "px-1.5" : ""}`}>
          <span
            title={wide ? undefined : workspace?.name}
            className="flex size-9 shrink-0 items-center justify-center rounded-md bg-brand text-sm font-semibold text-brand-foreground"
          >
            {workspace?.name[0]?.toUpperCase()}
          </span>
          {wide && <span className="min-w-0 truncate text-sm font-semibold">{workspace?.name}</span>}
        </div>
        {/* The groups scroll when the window is low. */}
        <div className={`min-h-0 overflow-y-auto ${wide ? "-mx-1 px-1" : "flex w-full flex-col items-center gap-4"}`}>
          {groups.map((group, index) => (
            <Fragment key={group.name}>
              {!wide && index > 0 && railLine}
              <div
                role={group.name ? "group" : undefined}
                aria-label={group.name || undefined}
                className={`flex flex-col ${wide ? "mt-5 gap-1" : "gap-4"}`}
              >
                {wide && group.name && (
                  <p aria-hidden className={`${eyebrow} px-3 pt-2 pb-1`}>
                    {group.name}
                  </p>
                )}
                {group.links.map((link) => (
                  <Link
                    key={link.label}
                    to={link.to}
                    aria-label={link.label}
                    aria-current={link.open ? "page" : undefined}
                    title={wide ? undefined : link.label}
                    className={`${wide ? wideRow : railIcon} ${link.open ? linkOpen : linkClosed}`}
                  >
                    <link.icon size={18} className={`shrink-0 ${link.open ? "text-primary" : ""}`} />
                    {wide && link.label}
                  </Link>
                ))}
              </div>
            </Fragment>
          ))}
        </div>
        <div className={`mt-auto flex flex-col gap-1 ${wide ? "" : "items-center"}`}>
          <Menu
            label="Account"
            trigger={
              <>
                <span className={`${avatar} size-9`}>{myInitials}</span>
                {wide && <span className="min-w-0 truncate text-sm font-medium">{me.data?.user.name}</span>}
              </>
            }
            triggerClass={
              wide ? "flex h-11 w-full items-center gap-3 rounded-lg px-1.5 text-left hover:bg-muted" : "rounded-full"
            }
            place={wide ? "bottom-full left-0 mb-2" : "bottom-0 left-full ml-2"}
          >
            {accountRows}
          </Menu>
          {/* Only from 1280px: under it the side bar is always narrow. */}
          <button
            type="button"
            aria-label={wide ? "Make the side bar narrow" : "Make the side bar wide"}
            aria-expanded={wide}
            title={wide ? undefined : "Make the side bar wide"}
            className={wide ? `${wideRow} ${linkClosed}` : `${railIcon} ${linkClosed} hidden xl:flex`}
            onClick={toggleWide}
          >
            {wide ? <ChevronsLeft size={18} className="shrink-0" /> : <ChevronsRight size={18} />}
            {wide && "Collapse"}
          </button>
        </div>
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="relative flex h-14 shrink-0 items-center gap-1.5 border-b bg-sidebar px-4 md:h-[58px] md:px-6">
          {/* Under 768px the card page shows a back button and the card number, no pickers. */}
          <div className={cardId === undefined ? "contents" : "hidden md:contents"}>
            <Menu
              label="Workspace"
              triggerClass={`${crumb} w-full`}
              anchor={pickerAnchor}
              place={pickerPlace}
              trigger={
                <>
                  <span className="truncate">{workspace?.name}</span>
                  <ChevronDown size={14} className="shrink-0" />
                </>
              }
            >
              <div className="max-h-80 overflow-y-auto">
                {me.data?.workspaces.map((one) => (
                  <MenuItem
                    key={one.id}
                    current={one.id === workspaceId}
                    // A pick of the one that is open changes nothing.
                    onClick={() => one.id !== workspaceId && navigate(workspacePath(one.id, one.slug))}
                  >
                    <span className="truncate">{one.name}</span>
                  </MenuItem>
                ))}
              </div>
            </Menu>
            {place === "Chat" ? (
              <>
                {slash}
                <Link to={homeTo} className={crumb}>
                  Home
                </Link>
                {slash}
                <span className="px-1.5 text-sm font-semibold">Chat</span>
              </>
            ) : place ? (
              // Under 768px the page title says it.
              <div className="hidden md:contents">
                {slash}
                <span className="px-1.5 text-sm font-semibold">{place}</span>
              </div>
            ) : (
              <>
                {slash}
                <Menu
                  label="Project"
                  triggerClass={`${crumb} w-full`}
                  anchor={pickerAnchor}
                  place={pickerPlace}
                  trigger={
                    <>
                      <span className="truncate">{project?.name ?? "No project"}</span>
                      <ChevronDown size={14} className="shrink-0" />
                    </>
                  }
                >
                  <div className="max-h-80 overflow-y-auto">
                    {projects.data?.map((one) => (
                      <MenuItem
                        key={one.id}
                        current={one.id === projectId}
                        // A pick keeps the same page of the project: Planning stays Planning.
                        onClick={() => one.id !== projectId && navigate(projectPath?.(workspaceId, one.id) ?? chosenBoardPath(one.id))}
                      >
                        <span className="truncate">{one.name}</span>
                      </MenuItem>
                    ))}
                  </div>
                  <div className="mt-1 border-t pt-1">
                    <MenuItem onClick={() => setNewProject(true)}>
                      <Plus size={16} /> New project
                    </MenuItem>
                  </div>
                </Menu>
              </>
            )}
          </div>
          {projectId !== undefined && cardId === undefined && (
            <div className="hidden md:contents">
              {slash}
              {inPlanRoom ? (
                <Link to={planningPath(workspaceId, projectId)} className={crumb}>
                  Planning
                </Link>
              ) : (
                <span className="px-1.5 text-sm font-semibold">
                  {results ? "Results" : knowledge ? "Knowledge" : chat ? "Chat" : planning ? "Planning" : schedules ? "Schedules" : repositories ? "Repositories" : "Board"}
                </span>
              )}
            </div>
          )}
          {cardId !== undefined && (
            <>
              <Link
                to={boardTo}
                aria-label="Back to the board"
                className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
              >
                <ChevronLeft size={18} />
              </Link>
              {projectId !== undefined && (
                <div className="hidden md:contents">
                  {slash}
                  <Link to={boardTo} className={crumb}>
                    Board
                  </Link>
                  {slash}
                </div>
              )}
              <span className={`px-1.5 font-mono text-sm font-semibold ${projectId === undefined ? "md:hidden" : ""}`}>
                #{cardId}
              </span>
            </>
          )}
          {/* The theme is in the right corner on every screen. Under 768px there is no side bar, so the account is beside it. */}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Menu
              label={`Theme: ${currentTheme.label}`}
              trigger={<currentTheme.icon size={18} aria-hidden="true" />}
              triggerClass="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              place="top-full right-0 mt-1"
            >
              {THEMES.map((one) => (
                <MenuItem key={one.value} current={theme === one.value} onClick={() => pickTheme(one.value)}>
                  <one.icon size={16} /> {one.label}
                </MenuItem>
              ))}
            </Menu>
            <div className="md:hidden">
              <Menu
                label="Account"
                trigger={myInitials}
                triggerClass={`${avatar} size-8`}
                place="top-full right-0 mt-1 w-max max-w-[calc(100vw-2rem)] wrap-anywhere"
              >
                {accountRows}
              </Menu>
            </div>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-auto">{props.children}</main>
      </div>

      {/* Under 768px: Home, Board, Planning, Schedules and More in a bar at the bottom. The page scrolls above it. */}
      <nav className="grid h-16 shrink-0 auto-cols-fr grid-flow-col border-t bg-sidebar md:hidden">
        {barLinks.map((link) => (
          <Link
            key={link.label}
            to={link.to}
            aria-current={link.open ? "page" : undefined}
            // A word that does not fit takes a second line; it is never cut.
            className={barPlace(link.open)}
          >
            <link.icon size={20} />
            {link.label}
          </Link>
        ))}
        {moreGroups.length > 0 && (
          <Menu
            label="More"
            triggerClass={`${barPlace(moreOpen)} h-full w-full`}
            place="bottom-full right-4 mb-2"
            trigger={
              <>
                <Settings size={20} />
                More
              </>
            }
          >
            {moreGroups.map((group, index) => (
              <div key={group.name} role="group" aria-label={group.name} className={index ? "mt-1 border-t pt-1" : ""}>
                <p aria-hidden className={`${eyebrow} px-2.5 pt-2 pb-1.5`}>
                  {group.name}
                </p>
                {group.links.map((link) => (
                  <MenuItem key={link.label} current={link.open} onClick={() => navigate(link.to)}>
                    <link.icon size={16} /> {link.label}
                  </MenuItem>
                ))}
              </div>
            ))}
          </Menu>
        )}
      </nav>

      {newProject && (
        <NewProjectDialog workspaceId={workspaceId} onClose={() => setNewProject(false)} />
      )}
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      {myGitHub && <MyGitHubDialog workspaceId={workspaceId} me={gitHubMe} onClose={() => setMyGitHub(false)} />}
    </div>
  );
}

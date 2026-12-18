import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link, useParams } from "react-router";
import { type Agent, type Member, REFRESH_MS, STATUSES, type Schedule, api } from "../api";
import { Dialog } from "../components/Dialog";
import { Menu, MenuItem } from "../components/Menu";
import { StatusLine, WAITING_DOT } from "../components/RunLine";
import { Shell } from "../components/Shell";
import { memberLabel } from "../member";
import { DAYS, WEEKDAYS, daysLabel, stateLine } from "./schedules";

const hint = "mt-1.5 text-sm text-muted-foreground";
const link = "font-medium text-primary hover:underline";

/** How an agent starts, for the option of the agent select. */
const startsWords = (agent: Agent) =>
  agent.start === "cloud" ? "in the cloud" : agent.start === "hand" ? "by hand" : "by a computer";

/** One form for New schedule and Edit schedule. */
function ScheduleDialog(props: {
  w: number;
  p: number;
  agents: Agent[];
  schedule?: Schedule;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const { w, p, agents, schedule } = props;
  const [title, setTitle] = useState(schedule?.title ?? "");
  const [brief, setBrief] = useState(schedule?.brief ?? "");
  const [agentId, setAgentId] = useState(schedule?.agentId ?? agents[0]!.id);
  const [days, setDays] = useState(schedule?.days ?? WEEKDAYS);
  const [at, setAt] = useState(schedule?.at ?? "08:00");
  const [timeZone, setTimeZone] = useState(() => schedule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [zones] = useState(() => [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])].sort());
  const selected = agents.find((agent) => agent.id === agentId);
  const save = useMutation({
    mutationFn: () => {
      const input = { title, brief, agentId, days, at, timeZone };
      return schedule ? api.changeSchedule(w, schedule.id, input) : api.createSchedule(w, p, input);
    },
    onSuccess: props.saved,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <Dialog form wide title={schedule ? "Edit schedule" : "New schedule"} onClose={props.close}>
      <form onSubmit={submit}>
        <label className="label" htmlFor="schedule-title">
          Title
        </label>
        <input
          id="schedule-title"
          className="field bg-muted"
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <p className={hint}>Each card gets this title and the date.</p>

        <label className="label mt-4" htmlFor="schedule-brief">
          Instructions for the agent
        </label>
        <textarea
          id="schedule-brief"
          className="field h-auto resize-y py-2.5"
          rows={5}
          placeholder="What to check, and how to report it."
          value={brief}
          onChange={(event) => setBrief(event.target.value)}
        />
        <p className={hint}>Each card gets these as its description.</p>

        <label className="label mt-4" htmlFor="schedule-agent">
          Agent
        </label>
        <select
          id="schedule-agent"
          className="field bg-muted"
          value={agentId}
          onChange={(event) => setAgentId(Number(event.target.value))}
        >
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name} ({startsWords(agent)})
            </option>
          ))}
        </select>
        <p className={hint}>
          {selected?.start === "cloud" ? (
            "This server cannot start a cloud agent."
          ) : selected?.start === "hand" ? (
            "Choose an agent that starts on a computer."
          ) : (
            "Its cards start when a computer of yours is connected."
          )}
        </p>

        <p className="label mt-4" id="schedule-days">
          Days
        </p>
        {/* Round, because a day is pressed. The chosen ones take the brand fill, as a chosen tag. */}
        <div role="group" aria-labelledby="schedule-days" className="flex gap-1.5">
          {DAYS.map((name, i) => {
            const day = i + 1;
            const chosen = days.includes(day);
            return (
              <button
                key={name}
                type="button"
                aria-label={name}
                title={name}
                aria-pressed={chosen}
                className={`h-10 min-w-0 flex-1 rounded-full border px-0 text-[13px] font-semibold ${chosen ? "border-primary bg-brand text-brand-foreground" : "border-border-strong bg-card text-muted-foreground hover:bg-muted"}`}
                onClick={() => setDays(chosen ? days.filter((d) => d !== day) : [...days, day].sort())}
              >
                {name.slice(0, 3)}
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex flex-col gap-4 md:flex-row">
          <div className="md:w-40 md:shrink-0">
            <label className="label" htmlFor="schedule-at">
              Time
            </label>
            <input
              id="schedule-at"
              type="time"
              step={60}
              className="field bg-muted"
              value={at}
              onChange={(event) => setAt(event.target.value)}
            />
          </div>
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor="schedule-zone">
              Time zone
            </label>
            <select
              id="schedule-zone"
              className="field bg-muted"
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
            >
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </div>
        </div>

        {save.error && <p role="alert" className="error-text mt-3">{save.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" onClick={props.close}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={save.isPending}>
            {schedule ? (save.isPending ? "Saving..." : "Save") : save.isPending ? "Creating..." : "Create schedule"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The confirm of Delete: the same frame as the other confirms. */
function DeleteScheduleDialog(props: { w: number; schedule: Schedule; close: () => void; done: () => Promise<void> }) {
  const remove = useMutation({
    mutationFn: () => api.deleteSchedule(props.w, props.schedule.id),
    onSuccess: props.done,
  });
  return (
    <Dialog title="Delete this schedule?" onClose={props.close}>
      <p className="-mt-3 text-[15px] font-medium wrap-break-word">{props.schedule.title}</p>
      <p className="mt-2 text-[15px] text-muted-foreground">It makes no more cards. The cards it made stay on the board.</p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.close}>
          Keep it
        </button>
        <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {remove.isPending ? "Deleting..." : "Delete schedule"}
        </button>
      </div>
    </Dialog>
  );
}

/** A row is a sentence: the title, when and who, one state line, and the last card. */
function ScheduleRow(props: {
  w: number;
  schedule: Schedule;
  agent?: Member;
  userId?: number;
  edit: () => void;
  remove: () => void;
  refresh: () => Promise<void>;
}) {
  const { w, schedule: s, agent, userId } = props;
  const owner = !!agent && userId !== undefined && agent.ownerId === userId;
  const column = STATUSES.find((one) => one.value === s.lastCard?.status);
  const action = useMutation({
    mutationFn: async (command: "fire" | "toggle") => {
      if (command === "fire") await api.fireSchedule(w, s.id);
      else await api.changeSchedule(w, s.id, { enabled: !s.enabled });
    },
    onSettled: props.refresh,
  });
  const firing = action.isPending && action.variables === "fire";

  return (
    <li className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:gap-4 md:px-6">
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold wrap-break-word">{s.title}</h2>
        <p className="mt-1 text-sm wrap-break-word text-muted-foreground">
          {daysLabel(s.days)} at {s.at} · {s.timeZone.replaceAll("_", " ")}
          {agent && ` · ${memberLabel(agent, userId)}`}
        </p>
        {/* Orange when a person is needed (a skip, a refused start, a pause). Never red. */}
        <StatusLine dot={s.problem ? WAITING_DOT : "bg-border-strong"} words={stateLine(s)} className="mt-2" />
        {s.lastCard && column && (
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            Last card{" "}
            <Link className="font-mono text-[13px] font-medium text-primary hover:underline" to={`/w/${w}/cards/${s.lastCard.id}`}>
              #{s.lastCard.id}
            </Link>{" "}
            · <span aria-hidden className={`size-2 rounded-full ${column.dot}`} />
            {column.label}
          </p>
        )}
        {action.error && <p role="alert" className="error-text mt-2">{action.error.message}</p>}
      </div>
      {owner && (
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong bg-card px-3.5 text-[13px] font-semibold whitespace-nowrap hover:bg-muted disabled:opacity-60"
            disabled={action.isPending}
            onClick={() => action.mutate("fire")}
          >
            {!firing && <Play size={13} aria-hidden />}
            {firing ? "Starting..." : "Run now"}
          </button>
          <Menu
            label={`Actions for ${s.title}`}
            trigger={<Ellipsis size={16} aria-hidden />}
            place="top-full right-0 mt-1"
            triggerClass="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <MenuItem
              onClick={() => {
                action.reset();
                props.edit();
              }}
            >
              <Pencil size={14} aria-hidden />
              Edit
            </MenuItem>
            <MenuItem onClick={() => action.mutate("toggle")}>
              {s.enabled ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
              {s.enabled ? "Pause" : "Resume"}
            </MenuItem>
            <MenuItem
              danger
              onClick={() => {
                action.reset();
                props.remove();
              }}
            >
              <Trash2 size={14} aria-hidden />
              Delete
            </MenuItem>
          </Menu>
        </div>
      )}
    </li>
  );
}

/** "/w/:w/p/:p/schedules": the standing orders of the agents' owners, and the way to make one. */
export function SchedulesPage() {
  const { w, p } = useParams();
  return <ProjectSchedules key={`${w}/${p}`} w={Number(w)} p={Number(p)} />;
}

function ProjectSchedules(props: { w: number; p: number }) {
  const { w, p } = props;
  const client = useQueryClient();
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const queryKey = ["schedules", w, p];
  const list = useQuery({ queryKey, queryFn: () => api.schedules(w, p), refetchInterval: REFRESH_MS });
  const mine = useQuery({ queryKey: ["agents", w], queryFn: () => api.agents(w), refetchInterval: REFRESH_MS });
  const members = useQuery({ queryKey: ["members", w], queryFn: () => api.members(w), refetchInterval: REFRESH_MS });
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const eligible = mine.data?.filter((agent) => agent.start === "computer").toSorted((a, b) => a.name.localeCompare(b.name));
  const error = list.error ?? mine.error ?? members.error ?? me.error;
  const refresh = () => client.invalidateQueries({ queryKey });

  return (
    <Shell workspaceId={w} projectId={p} schedules>
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        {/* Under 768px the head stacks: the title, the sentence, then the button. */}
        <div className="mb-5 md:flex md:items-end md:justify-between md:gap-4">
          <div>
            <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">Schedules</h1>
            <p className="mt-1 text-[15px] text-muted-foreground">
              A schedule makes a card at set times and starts its agent on it. Only the owner of the agent can change it.
              {eligible?.length === 0 && (
                <>
                  {" "}
                  To make one, you need an agent of yours that starts on a computer.{" "}
                  <Link className={link} to={`/w/${w}/agents`}>
                    My agents
                  </Link>
                </>
              )}
            </p>
          </div>
          {!!eligible?.length && (
            <button type="button" className="btn-primary mt-4 shrink-0 md:mt-0" onClick={() => setAdding(true)}>
              <Plus size={16} aria-hidden /> New schedule
            </button>
          )}
        </div>

        {error && <p role="alert" className="error-text">{error.message}</p>}
        {!list.data && !error && <p className="text-[15px] text-muted-foreground">Loading.</p>}
        {list.data && (
          <div className="max-w-[1010px] rounded-xl border bg-card">
            {list.data.length === 0 && <p className="px-4 py-5 text-sm text-muted-foreground md:px-6">No schedule yet.</p>}
            <ul className="divide-y">
              {list.data
                .toSorted((a, b) => a.title.localeCompare(b.title))
                .map((s) => (
                  <ScheduleRow
                    key={s.id}
                    w={w}
                    schedule={s}
                    agent={members.data?.find((member) => member.id === s.agentId)}
                    userId={me.data?.user.id}
                    edit={() => setEditing(s)}
                    remove={() => setDeleting(s)}
                    refresh={refresh}
                  />
                ))}
            </ul>
          </div>
        )}
      </div>

      {(adding || editing) && mine.data && (
        <ScheduleDialog
          w={w}
          p={p}
          schedule={editing ?? undefined}
          agents={mine.data
            .filter((agent) => agent.start === "computer" || agent.id === editing?.agentId)
            .toSorted((a, b) => a.name.localeCompare(b.name))}
          close={() => {
            setAdding(false);
            setEditing(null);
          }}
          saved={async () => {
            await refresh();
            setAdding(false);
            setEditing(null);
          }}
        />
      )}
      {deleting && (
        <DeleteScheduleDialog
          w={w}
          schedule={deleting}
          close={() => setDeleting(null)}
          done={async () => {
            await refresh();
            setDeleting(null);
          }}
        />
      )}
    </Shell>
  );
}

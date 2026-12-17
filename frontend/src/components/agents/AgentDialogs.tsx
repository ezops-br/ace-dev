import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { type Agent, type AgentToken, type Engine, type McpServer, type Start, api } from "../../api";
import { ENGINE_HELPER, ENGINE_NAMES, OFFERED_ENGINES } from "../../engines";
import { CodeBlock } from "../CodeBlock";
import { Dialog } from "../Dialog";
import { STARTS, TOOLS, sentence, startWords } from "./agents";

/** A bordered row with a radio, a title and a sentence. The chosen one has the brand fill. */
const choiceRow = (chosen: boolean) =>
  `flex items-start gap-3 rounded-lg border px-4 py-3 ${chosen ? "border-primary bg-brand/40" : "cursor-pointer hover:border-border-strong"}`;

/** A list under a dialog sentence: what a removal or a change does. */
const effects = "mt-2 list-disc space-y-1 pl-5 text-[15px] text-muted-foreground";

/** After a change, every list on the page asks the server again. */
function useDone(onClose: () => void) {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.invalidateQueries();
    onClose();
  };
}

/** The two buttons of a confirm: "Keep it" and the solid danger button. */
function ConfirmButtons(props: { label: string; pending: string; isPending: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <div className="mt-6 flex justify-end gap-2">
      <button type="button" className="btn-text" onClick={props.onClose}>
        Keep it
      </button>
      <button type="button" className="btn-danger" disabled={props.isPending} onClick={props.onYes}>
        {props.isPending ? props.pending : props.label}
      </button>
    </div>
  );
}

export function NewAgentDialog(props: { starts: Start[]; workspaceId: number; onClose: () => void }) {
  const [name, setName] = useState("");
  const [start, setStart] = useState<Start>("computer");
  const [engine, setEngine] = useState<Engine>(OFFERED_ENGINES[0]!);
  const create = useMutation({
    mutationFn: () => api.createAgent(props.workspaceId, { name, start, ...(start === "computer" && { engine }) }),
    onSuccess: useDone(props.onClose),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Dialog form title="Add personal agent" onClose={props.onClose}>
      <form onSubmit={submit}>
        <label className="label" htmlFor="agent-name">
          Name
        </label>
        <input
          id="agent-name"
          className="field bg-muted"
          placeholder="Claude Code"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset className="mt-4">
          <legend className="label">How it starts</legend>
          <div className="flex flex-col gap-2">
            {STARTS.filter(way => props.starts.includes(way.value)).map((way) => (
              <label key={way.value} className={choiceRow(start === way.value)}>
                <input
                  type="radio"
                  name="start"
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                  checked={start === way.value}
                  onChange={() => setStart(way.value)}
                />
                <span>
                  <span className="block text-[15px] font-medium">{way.label}</span>
                  <span className="block text-sm text-muted-foreground">{way.sentence}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {start === "computer" && OFFERED_ENGINES.length > 1 && (
          <>
            <label className="label mt-4" htmlFor="agent-engine">
              Engine
            </label>
            <select
              id="agent-engine"
              className="field bg-muted"
              value={engine}
              onChange={(event) => setEngine(event.target.value as Engine)}
            >
              {OFFERED_ENGINES.map((one) => (
                <option key={one} value={one}>
                  {ENGINE_NAMES[one]}
                </option>
              ))}
            </select>
          </>
        )}
        {create.error && <p role="alert" className="error-text mt-3">{create.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={create.isPending}>
            {create.isPending ? "Creating..." : "Create agent"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Shows a new token, this once, with the lines that connect each tool. */
export function NewTokenDialog(props: { token: string; mcpUrl: string; onClose: () => void }) {
  const [tool, setTool] = useState(TOOLS[0]!);

  return (
    <Dialog form title="New token" wide onClose={props.onClose}>
      <p className={`-mt-3 ${sentence}`}>
        This token is shown only once. If you lose it, make a new one and delete this one.
      </p>
      <h3 className="mt-5 mb-2 text-sm font-semibold">Token</h3>
      <CodeBlock code={props.token} />
      <h3 className="mt-5 mb-2 text-sm font-semibold">Connect your tool</h3>
      <div className="flex rounded-full border border-border-strong bg-surface-sunken p-0.5">
        {TOOLS.map((one) => (
          <button
            key={one.name}
            type="button"
            aria-pressed={one === tool}
            onClick={() => setTool(one)}
            className={`h-9 min-w-0 flex-1 truncate rounded-full px-3 text-sm ${one === tool ? "bg-card font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
          >
            {one.name}
          </button>
        ))}
      </div>
      <div className="mt-3">
        <CodeBlock code={tool.lines(props.mcpUrl, props.token)} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{tool.where}</p>
      <div className="dialog-footer">
        <button type="button" className="btn-quiet" onClick={props.onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

export function DeleteTokenDialog(props: { workspaceId: number; agent: Agent; token: AgentToken; onClose: () => void }) {
  const remove = useMutation({
    mutationFn: () => api.removeAgentToken(props.workspaceId, props.agent.id, props.token.id),
    onSuccess: useDone(props.onClose),
  });

  return (
    <Dialog title="Delete this token?" onClose={props.onClose}>
      <p className={`-mt-3 ${sentence}`}>The tool that uses it can no longer reach ACE. This cannot be undone.</p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <ConfirmButtons
        label="Delete token"
        pending="Deleting..."
        isPending={remove.isPending}
        onYes={() => remove.mutate()}
        onClose={props.onClose}
      />
    </Dialog>
  );
}

/** `servers`: how many MCP servers the agent has. The list says they are deleted only when there are some. */
export function RemoveAgentDialog(props: { workspaceId: number; agent: Agent; servers: number; onClose: () => void }) {
  const remove = useMutation({
    mutationFn: () => api.removeAgent(props.workspaceId, props.agent.id),
    onSuccess: useDone(props.onClose),
  });

  return (
    <Dialog title={`Remove ${props.agent.name}?`} onClose={props.onClose}>
      <p className={`-mt-3 wrap-break-word ${sentence}`}>{props.agent.name} leaves this workspace.</p>
      <ul className={effects}>
        <li>Its tokens are deleted.</li>
        {props.servers > 0 && <li>Its MCP servers are deleted.</li>}
        <li>Cards given to it become unassigned.</li>
        <li>Its running work stops.</li>
        <li>Its comments stay.</li>
      </ul>
      <p className={`mt-2 ${sentence}`}>This cannot be undone.</p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <ConfirmButtons
        label="Remove agent"
        pending="Removing..."
        isPending={remove.isPending}
        onYes={() => remove.mutate()}
        onClose={props.onClose}
      />
    </Dialog>
  );
}

/** The inline code of a hint. */
const inlineCode = "rounded bg-muted px-1.5 py-0.5 font-mono text-[13px] text-foreground";

/**
 * Adds an outside MCP server to an agent that ACE starts. The token goes in and is never shown
 * again: this form holds it only until the request is sent.
 */
export function AddMcpServerDialog(props: { workspaceId: number; agent: Agent; onClose: () => void }) {
  const { workspaceId, agent } = props;
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const add = useMutation({
    mutationFn: () => api.addMcpServer(workspaceId, agent.id, { name, url, token }),
    onSuccess: useDone(props.onClose),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate();
  };
  const text = { autoComplete: "off", autoCapitalize: "none", spellCheck: false } as const;

  return (
    <Dialog form title="Add an MCP server" onClose={props.onClose}>
      <form noValidate onSubmit={submit}>
        <p className={`-mt-3 ${sentence}`}>{agent.name} gets the tools of this server each time ACE starts it.</p>
        <label className="label mt-5" htmlFor="server-name">
          Name
        </label>
        <input
          id="server-name"
          className="field bg-muted"
          placeholder="docs"
          autoFocus
          {...text}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">
          Lowercase letters, digits, - and _, up to 32. Claude Code calls its tools{" "}
          <code className={inlineCode}>{"mcp__<name>__<tool>"}</code>.
        </p>
        <label className="label mt-4" htmlFor="server-url">
          Address
        </label>
        <input
          id="server-url"
          type="text"
          inputMode="url"
          className="field bg-muted font-mono"
          placeholder="https://mcp.example.com/mcp"
          {...text}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">
          {agent.start === "cloud"
            ? "A historical cloud agent requires an HTTPS server address."
            : "It starts with https://. http:// works only for localhost and 127.0.0.1."}
        </p>
        <label className="label mt-4" htmlFor="server-token">
          Token
        </label>
        <input
          id="server-token"
          type="password"
          autoComplete="off"
          className="field bg-muted font-mono"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
        <p className="mt-1.5 text-sm text-muted-foreground">
          Leave it empty if the server needs none. It is sent as a Bearer token, kept encrypted and never shown again.
        </p>
        {add.error && <p role="alert" className="error-text mt-3">{add.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={add.isPending}>
            {add.isPending ? "Adding..." : "Add server"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function RemoveMcpServerDialog(props: {
  workspaceId: number;
  agent: Agent;
  server: McpServer;
  onClose: () => void;
}) {
  const remove = useMutation({
    mutationFn: () => api.removeMcpServer(props.workspaceId, props.agent.id, props.server.id),
    onSuccess: useDone(props.onClose),
  });

  return (
    <Dialog title={`Remove the server ${props.server.name}?`} onClose={props.onClose}>
      <p className={`-mt-3 wrap-break-word ${sentence}`}>
        {props.agent.name} can not use its tools in new runs.{props.server.token && " Its token is deleted."} This cannot
        be undone.
      </p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <ConfirmButtons
        label="Remove server"
        pending="Removing..."
        isPending={remove.isPending}
        onYes={() => remove.mutate()}
        onClose={props.onClose}
      />
    </Dialog>
  );
}

/**
 */
export function ChangeStartDialog(props: { workspaceId: number; agent: Agent; to: Start; onClose: () => void }) {
  const change = useMutation({
    mutationFn: () => api.setAgentStart(props.workspaceId, props.agent.id, props.to),
    onSuccess: useDone(props.onClose),
  });

  return (
    <Dialog title={`Change how ${props.agent.name} starts?`} onClose={props.onClose}>
      <p className={`-mt-3 ${sentence}`}>It will start {startWords(props.to)}.</p>
      <ul className={effects}>
        <li>If it is working on a card now, that work stops.</li>
      </ul>
      {change.error && <p role="alert" className="error-text mt-3">{change.error.message}</p>}
      <ConfirmButtons
        label="Change start"
        pending="Changing..."
        isPending={change.isPending}
        onYes={() => change.mutate()}
        onClose={props.onClose}
      />
    </Dialog>
  );
}

/** Changes the engine of an agent started by a computer. Nothing running or queued changes. */
export function ChangeEngineDialog(props: { workspaceId: number; agent: Agent; to: Engine; onClose: () => void }) {
  const change = useMutation({
    mutationFn: () => api.setAgentEngine(props.workspaceId, props.agent.id, props.to),
    onSuccess: useDone(props.onClose),
  });

  return (
    <Dialog title={`Change the engine of ${props.agent.name}?`} onClose={props.onClose}>
      <p className={`-mt-3 ${sentence}`}>It will run with {ENGINE_NAMES[props.to]}.</p>
      <p className={`mt-2 ${sentence}`}>{ENGINE_HELPER}</p>
      {change.error && <p role="alert" className="error-text mt-3">{change.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep it
        </button>
        <button type="button" className="btn-primary" disabled={change.isPending} onClick={() => change.mutate()}>
          {change.isPending ? "Changing..." : "Change engine"}
        </button>
      </div>
    </Dialog>
  );
}

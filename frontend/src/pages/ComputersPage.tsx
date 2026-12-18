import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { type FormEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { type Computer, api } from "../api";
import { CodeBlock } from "../components/CodeBlock";
import { Dialog } from "../components/Dialog";
import { Shell } from "../components/Shell";
import { BackToSetupCard, useComputers } from "../components/EngineReadiness";
import { enginesLine } from "../engines";
import { type ComputerPlatform, daemonCommand, defaultComputerPlatform } from "./people-commands";
import { REMOVE_LINK, TITLE } from "./people-looks";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** A dot and a word: the state of a computer. */
function Mark(props: { connected: boolean; children: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${props.connected ? "bg-success" : "bg-border-strong"}`} />
      {props.children}
    </>
  );
}

function ConnectComputerDialog(props: {
  workspaceId: number;
  computers: Computer[] | undefined;
  statusUnavailable: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState(() => defaultComputerPlatform(navigator.userAgent));
  const [issued, setIssued] = useState<{ computer: Computer; shell: string; command: string }>();
  const { state } = useLocation();
  const submitted = useRef(false);
  const instructions = useRef<HTMLParagraphElement>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["computers", props.workspaceId] });
  };
  const add = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async ({ name, platform }: { name: string; platform: ComputerPlatform }) => {
      const { computer, aceUrl, token } = await api.addComputer(props.workspaceId, name);
      // The command belongs to this dialog. The mutation cache never gets the token.
      setIssued({
        computer,
        shell: platform === "windows" ? "PowerShell" : "Terminal",
        command: daemonCommand(platform, aceUrl, token),
      });
    },
    onSuccess: refresh,
    onError: () => { submitted.current = false; },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (submitted.current || add.isPending || !name.trim() || !platform) return;
    submitted.current = true;
    add.mutate({ name: name.trim(), platform });
  };
  useEffect(() => { instructions.current?.focus(); }, [issued]);
  const dismiss = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget.closest("dialog")?.close();

  const now = props.computers?.find((computer) => computer.id === issued?.computer.id);
  const connected = !props.statusUnavailable && now?.connected === true;

  return (
    <Dialog form title="Connect a computer" wide dismissible={!add.isPending} onClose={() => { refresh(); props.onClose(); }}>
      {!issued ? (
        <form onSubmit={submit} className="-mt-3">
          <p className="text-[15px] text-muted-foreground">
            Choose the operating system of the computer you want to connect.
          </p>
          <label className="label mt-5" htmlFor="computer-name">
            Computer name
          </label>
          <input
            id="computer-name"
            className="field bg-muted"
            placeholder="My laptop"
            autoFocus
            autoComplete="off"
            required
            maxLength={60}
            disabled={add.isPending}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <label className="label mt-4" htmlFor="computer-platform">
            Operating system
          </label>
          <select
            id="computer-platform"
            className="field bg-muted"
            required
            disabled={add.isPending}
            value={platform}
            onChange={(event) => setPlatform(event.target.value as ComputerPlatform | "")}
          >
            <option value="" disabled>Select an operating system</option>
            <option value="macos">macOS</option>
            <option value="linux">Linux</option>
            <option value="windows">Windows</option>
          </select>
          {platform === "windows" && <p className="mt-1.5 text-sm text-muted-foreground">Windows requires an x64 computer.</p>}
          {add.error && <p role="alert" className="error-text mt-3">{add.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" disabled={add.isPending} onClick={dismiss}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={add.isPending || !name.trim() || !platform}>
              {add.isPending ? "Creating command…" : "Show command"}
            </button>
          </div>
        </form>
      ) : (
        <div className="-mt-3">
          <p ref={instructions} tabIndex={-1} className="wrap-break-word text-[15px] text-muted-foreground">
            Copy and run this command in <strong>{issued.shell}</strong> on <strong>{issued.computer.name}</strong>.
            Keep {issued.shell} open to stay connected.
          </p>
          <div className="mt-4"><CodeBlock code={issued.command} copyLabel="Copy command" /></div>
          <p className="mt-2 text-sm text-muted-foreground">
            This command contains a private token. ACE only shows it here. If you lose it, remove this computer and connect it again.
          </p>
          <p className={`mt-5 flex items-baseline gap-2 text-sm ${connected ? "font-medium" : "text-muted-foreground"}`} role="status">
            <Mark connected={connected}>
              <span className="min-w-0 wrap-break-word">
                {props.statusUnavailable ? `Could not check whether ${issued.computer.name} is connected. Retrying…`
                  : connected ? `${issued.computer.name}: Connected`
                  : now?.lastSeenAt ? `${issued.computer.name}: Offline. Run the command again to reconnect.`
                  : `Waiting for ${issued.computer.name} to connect…`}
              </span>
            </Mark>
          </p>
          <div className="dialog-footer">
            {connected && <Link className="btn-primary" to={`/w/${props.workspaceId}/agents`} state={state}>My agents</Link>}
            <button type="button" className="btn-quiet" onClick={dismiss}>
              Close
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function RemoveComputerDialog(props: { workspaceId: number; computer: Computer; onClose: () => void }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.removeComputer(props.workspaceId, props.computer.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["computers", props.workspaceId] });
      props.onClose();
    },
  });

  return (
    <Dialog title={`Remove ${props.computer.name}?`} onClose={props.onClose}>
      <p className="-mt-3 text-[15px] text-muted-foreground">
        Its token stops working and it can no longer start your agents. Work that runs on it now stops. This
        cannot be undone.
      </p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep it
        </button>
        <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {remove.isPending ? "Removing..." : "Remove computer"}
        </button>
      </div>
    </Dialog>
  );
}

/** "/w/:w/computers": the computers of the signed in human, and the way to connect one. */
export function ComputersPage() {
  const workspaceId = Number(useParams().w);
  const [connecting, setConnecting] = useState(false);
  const [removing, setRemoving] = useState<Computer | null>(null);
  const computers = useComputers(workspaceId);
  // Connected first, then by name.
  const list = computers.data?.toSorted(
    (a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name),
  );

  return (
    <Shell workspaceId={workspaceId} place="My computers">
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        <BackToSetupCard workspaceId={workspaceId} />
        {/* Under 768px the head stacks: the title, the sentence, then the button. */}
        <div className="mb-5 md:flex md:items-end md:justify-between md:gap-4">
          <div>
            <h1 className={TITLE}>My computers</h1>
            <p className="mt-1 text-[15px] text-muted-foreground">
              A connected computer starts your agents for the cards you assign.
            </p>
          </div>
          <button type="button" className="btn-primary mt-4 md:mt-0" onClick={() => setConnecting(true)}>
            <Plus size={16} /> Connect a computer
          </button>
        </div>

        {computers.error && <p role="alert" className="error-text">{computers.error.message}</p>}
        {!list && !computers.error && <p className="text-[15px] text-muted-foreground">Loading.</p>}
        {list && (
          <div className="max-w-[1010px] rounded-xl border bg-card">
            {list.length === 0 && <p className="px-4 py-5 text-sm text-muted-foreground md:px-6">No computer yet.</p>}
            {list.map((computer, index) => {
              const mark = (
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Mark connected={computer.connected}>{computer.connected ? "Connected" : "Offline"}</Mark>
                </span>
              );
              const engines = enginesLine(computer, when);
              return (
                <div
                  key={computer.id}
                  className={`flex items-center gap-4 px-4 py-4 md:px-6 ${index > 0 ? "border-t" : ""}`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{computer.name}</p>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {computer.lastSeenAt ? `Last seen ${when(computer.lastSeenAt)}` : "Never seen"}
                    </p>
                    {engines && <p className="mt-0.5 text-sm text-muted-foreground">{engines}</p>}
                    {/* Under 768px the mark is a third line. From 768px it is a column. */}
                    <div className="mt-0.5 md:hidden">{mark}</div>
                  </div>
                  <div className="hidden md:block">{mark}</div>
                  <button type="button" className={REMOVE_LINK} onClick={() => setRemoving(computer)}>
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {connecting && (
        <ConnectComputerDialog
          key={workspaceId}
          workspaceId={workspaceId}
          computers={computers.data}
          statusUnavailable={computers.isError}
          onClose={() => setConnecting(false)}
        />
      )}
      {removing && (
        <RemoveComputerDialog workspaceId={workspaceId} computer={removing} onClose={() => setRemoving(null)} />
      )}
    </Shell>
  );
}

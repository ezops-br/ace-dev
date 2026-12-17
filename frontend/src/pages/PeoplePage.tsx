import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useParams } from "react-router";
import { type Person, api } from "../api";
import { CodeBlock } from "../components/CodeBlock";
import { Dialog } from "../components/Dialog";
import { Shell } from "../components/Shell";
import { initials } from "../member";
import { REMOVE_LINK, TITLE } from "./people-looks";

const sentence = "text-[15px] text-muted-foreground";

const roleOf = (person: Person) => (person.role === "owner" ? "Owner" : "Member");

function AddPersonDialog(props: { workspaceId: number; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const add = useMutation({ mutationFn: () => api.addPerson(props.workspaceId, { name, email, password }) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate();
  };
  const close = () => {
    void queryClient.invalidateQueries({ queryKey: ["people", props.workspaceId] });
    props.onClose();
  };

  const made = add.data;

  return (
    <Dialog form title="Add a person" onClose={close}>
      {made === undefined ? (
        <form onSubmit={submit} className="-mt-3">
          <p className={sentence}>They can sign in right away and see every board of this workspace.</p>
          <p className={`mt-2 ${sentence}`}>
            If this person already uses ACE, they join with the account they already have. The first password below
            is not used.
          </p>
          <label className="label mt-5" htmlFor="person-name">
            Name
          </label>
          <input
            id="person-name"
            className="field bg-muted"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <label className="label mt-4" htmlFor="person-email">
            Email
          </label>
          <input
            id="person-email"
            type="email"
            className="field bg-muted"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <label className="label mt-4" htmlFor="person-password">
            First password
          </label>
          {/* Plain text: the owner must read it and pass it on. */}
          <input
            id="person-password"
            type="text"
            autoComplete="off"
            className="field bg-muted font-mono"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            At least 8 characters. Give it to them yourself and ask them to change it after the first sign in.
          </p>
          {add.error && <p role="alert" className="error-text mt-3">{add.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={add.isPending}>
              {add.isPending ? "Adding..." : "Add person"}
            </button>
          </div>
        </form>
      ) : (
        <div className="-mt-3">
          <p className="flex items-center gap-2 text-[15px] font-medium">
            <Check size={16} className="shrink-0 text-primary" />
            {made.created ? `${made.person.name} was added.` : `${made.person.name} joined this workspace.`}
          </p>
          <p className={`mt-2 ${sentence}`}>
            {made.created
              ? "Give them this email and first password. Ask them to change the password after the first sign in."
              : "This email already had an ACE account. Its name and password were not changed, and the first password you typed was not used. They sign in with the password they already have."}
          </p>
          {made.created && (
            <div className="mt-4">
              <CodeBlock code={`${made.person.email}\n${password}`} />
            </div>
          )}
          <div className="dialog-footer">
            <button type="button" className="btn-quiet" onClick={close}>
              Close
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function RemovePersonDialog(props: { workspaceId: number; person: Person; onClose: () => void }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.removePerson(props.workspaceId, props.person.id),
    onSuccess: async () => {
      // Their cards lost their assignee, and they are no longer in the assignee list.
      await queryClient.invalidateQueries();
      props.onClose();
    },
  });

  return (
    <Dialog title={`Remove ${props.person.name}?`} onClose={props.onClose}>
      <p className={`-mt-3 ${sentence}`}>{props.person.name} and their agents leave this workspace.</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[15px] text-muted-foreground">
        <li>Their computers and tokens here are deleted.</li>
        <li>Cards given to them or their agents become unassigned.</li>
        <li>Running work of their agents stops.</li>
        <li>Their comments stay.</li>
      </ul>
      <p className={`mt-2 ${sentence}`}>This cannot be undone.</p>
      {remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn-text" onClick={props.onClose}>
          Keep them
        </button>
        <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {remove.isPending ? "Removing..." : "Remove person"}
        </button>
      </div>
    </Dialog>
  );
}

/** "/w/:w/people": the humans of the workspace. An owner adds and removes them. */
export function PeoplePage() {
  const workspaceId = Number(useParams().w);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Person | null>(null);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const people = useQuery({ queryKey: ["people", workspaceId], queryFn: () => api.people(workspaceId) });
  const owner = me.data?.workspaces.find((one) => one.id === workspaceId)?.role === "owner";
  // Owners first, then by name.
  const list = people.data?.toSorted(
    (a, b) => Number(b.role === "owner") - Number(a.role === "owner") || a.name.localeCompare(b.name),
  );

  return (
    <Shell workspaceId={workspaceId} place="People">
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        {/* Under 768px the head stacks: the title, the sentence, then the button. */}
        <div className="mb-5 md:flex md:items-end md:justify-between md:gap-4">
          <div>
            <h1 className={TITLE}>People</h1>
            <p className="mt-1 text-[15px] text-muted-foreground">
              Everyone here sees all the boards of this workspace.
            </p>
          </div>
          {owner && (
            <button type="button" className="btn-primary mt-4 md:mt-0" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add a person
            </button>
          )}
        </div>

        {people.error && <p role="alert" className="error-text">{people.error.message}</p>}
        {!list && !people.error && <p className="text-[15px] text-muted-foreground">Loading.</p>}
        {list && (
          <div className="max-w-[1010px] rounded-xl border bg-card">
            {list.map((person, index) => (
              <div
                key={person.id}
                className={`flex items-center gap-3 px-4 py-4 md:px-6 ${index > 0 ? "border-t" : ""}`}
              >
                <span
                  aria-hidden
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-brand-foreground"
                >
                  {initials(person.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">
                    {person.name}
                    {person.id === me.data?.user.id && (
                      <span className="font-normal text-muted-foreground"> (you)</span>
                    )}
                  </p>
                  <p className="mt-0.5 truncate text-sm text-muted-foreground">{person.email}</p>
                  {/* Under 768px the role is a third line. From 768px it is a column. */}
                  <p className="mt-0.5 text-sm text-muted-foreground md:hidden">{roleOf(person)}</p>
                </div>
                <span className="hidden w-20 text-sm text-muted-foreground md:block">{roleOf(person)}</span>
                {owner && (
                  // Your own row keeps the empty place, so the role words line up.
                  <div className="flex justify-end md:w-[84px]">
                    {person.id !== me.data?.user.id && (
                      <button type="button" className={REMOVE_LINK} onClick={() => setRemoving(person)}>
                        Remove
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {adding && <AddPersonDialog workspaceId={workspaceId} onClose={() => setAdding(false)} />}
      {removing && (
        <RemovePersonDialog workspaceId={workspaceId} person={removing} onClose={() => setRemoving(null)} />
      )}
    </Shell>
  );
}

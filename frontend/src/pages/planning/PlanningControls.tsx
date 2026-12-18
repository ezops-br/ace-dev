import { Check, CircleDashed, Clock } from "lucide-react";
import type { ReactNode } from "react";

/** The status first: Draft is quiet and dashed, Published is teal. */
export function StatusPill({ published }: { published: boolean }) {
  const Icon = published ? Check : CircleDashed;
  return (
    <span
      className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap ${published ? "border-transparent bg-brand font-semibold text-brand-foreground" : "border-border-strong font-medium text-muted-foreground"}`}
    >
      <Icon size={13} aria-hidden="true" />
      {published ? "Published" : "Draft"}
    </span>
  );
}

/** A small fact. The mono one is for a number, the plain one for a word. */
export function Fact({ plain, children }: { plain?: boolean; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-sm bg-muted px-2 py-0.5 text-muted-foreground ${plain ? "text-[12.5px]" : "font-mono text-xs"}`}
    >
      {children}
    </span>
  );
}

export function RevisionFact({ revision }: { revision: number }) {
  return (
    <Fact>
      <Clock size={12} aria-hidden="true" /> Revision {revision}
    </Fact>
  );
}

/** Two or three round choices, one pressed. */
export function ViewSwitch<T extends string>(props: {
  label: string;
  value: T;
  choices: { value: T; label: string; icon?: ReactNode; panel?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={props.label} className="inline-flex min-w-0 items-center gap-0.5 rounded-full border bg-surface-sunken p-[3px]">
      {props.choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          aria-pressed={props.value === choice.value}
          aria-controls={choice.panel}
          onClick={() => props.onChange(choice.value)}
          className={`inline-flex h-[30px] flex-1 items-center justify-center gap-1.5 rounded-full px-3.5 text-sm whitespace-nowrap ${props.value === choice.value ? "bg-card font-semibold text-foreground shadow-xs" : "font-medium text-muted-foreground hover:text-foreground"}`}
        >
          {choice.icon}
          {choice.label}
        </button>
      ))}
    </div>
  );
}

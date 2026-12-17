import { Check } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

/**
 * A button that opens a small list. Focus goes to the first row; the arrows, Home and End move
 * it. It closes on a pick, a click outside, Tab or Escape (focus then goes back to the button).
 */
export function Menu(props: {
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  /** Where the list opens from. Default: under the button, left edges aligned. */
  place?: string;
  /** The list hangs from this box. Default: the button's own box. */
  anchor?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    rows()[0]?.focus();
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    } else if (event.key === "Escape") {
      setOpen(false);
      button.current?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={root} className={props.anchor ?? "relative"} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={props.triggerClass}
        onClick={() => setOpen(!open)}
      >
        {props.trigger}
      </button>
      {open && (
        <div
          role="menu"
          onClick={() => setOpen(false)}
          className={`absolute z-20 min-w-[200px] rounded-lg border bg-card p-1 shadow-lg ${props.place ?? "top-full left-0 mt-1"}`}
        >
          {props.children}
        </div>
      )}
    </div>
  );
}

/** `current`: the row of what is open or chosen now. It gets a mark. */
export function MenuItem(props: { onClick: () => void; danger?: boolean; checked?: boolean; current?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      role={props.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={props.checked}
      aria-current={props.current ? "true" : undefined}
      onClick={event => {
        if (props.checked !== undefined) event.stopPropagation();
        props.onClick();
      }}
      className={`flex min-h-[34px] w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm whitespace-nowrap hover:bg-muted focus:bg-muted md:max-w-[320px] ${props.danger ? "text-destructive-text" : ""} ${props.current ? "font-medium" : ""}`}
    >
      {props.children}
      {(props.current || props.checked) && <Check size={14} className="ml-auto shrink-0 text-primary" />}
    </button>
  );
}

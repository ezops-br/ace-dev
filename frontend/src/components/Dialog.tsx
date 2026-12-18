import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

/**
 * A modal on the browser's own <dialog>: it gives the backdrop, the focus trap and Escape.
 * `form`: the dialog holds a form or its result, so it has a close cross. A confirm has none.
 * `dismissible: false` blocks Escape and the cross while a request runs.
 */
export function Dialog(props: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  form?: boolean;
  dismissible?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={props.onClose}
      onCancel={(event) => {
        if (props.dismissible === false) event.preventDefault();
      }}
      className={`m-auto max-h-[calc(100dvh-32px)] overflow-y-auto ${props.wide ? "w-[min(92vw,600px)]" : "w-[min(92vw,480px)]"} rounded-2xl bg-card p-5 text-foreground shadow-xl md:p-7`}
    >
      <h2
        id={titleId}
        className={`font-display mb-5 text-[22px] leading-[1.2] font-bold text-balance ${props.form ? "pr-10" : ""}`}
      >
        {props.title}
      </h2>
      {props.children}
      {/* Last in the dialog, so focus still starts in the first field. */}
      {props.form && (
        <button
          type="button"
          aria-label="Close"
          disabled={props.dismissible === false}
          className="absolute top-3.5 right-3.5 flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:top-5 md:right-5"
          onClick={() => ref.current?.close()}
        >
          <X size={18} />
        </button>
      )}
    </dialog>
  );
}

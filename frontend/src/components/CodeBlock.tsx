import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/**
 * Lines to copy, with a button that copies all of them. A long line wraps, so its end (often a
 * part to change) is never hidden; the copy gives the text with no added line break.
 */
export function CodeBlock(props: { code: string; copyLabel?: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const text = useRef<HTMLPreElement>(null);
  const label = props.copyLabel ?? "Copy";

  useEffect(() => {
    if (feedback !== "copied") return;
    const timer = setTimeout(() => setFeedback(null), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  const copy = async () => {
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(props.code);
    } catch {
      const selection = window.getSelection();
      if (props.copyLabel && text.current && selection) {
        const range = document.createRange();
        range.selectNodeContents(text.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setFeedback("failed");
      return;
    }
    setFeedback("copied");
  };

  return (
    <>
      <div className="relative rounded-lg border bg-muted">
        <pre ref={text} className="px-3 py-2.5 pr-11 font-mono text-[13px] leading-5 whitespace-pre-wrap wrap-break-word text-foreground">
          {props.code}
        </pre>
        <button
          type="button"
          aria-label={label}
          title={feedback === "copied" ? "Copied" : label}
          onClick={copy}
          className="absolute top-1 right-1 flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground"
        >
          {feedback === "copied" ? <Check size={14} className="text-primary" /> : <Copy size={14} />}
        </button>
      </div>
      <span role="status" className="sr-only">{feedback === "copied" ? "Copied to clipboard." : ""}</span>
      {feedback === "failed" && (
        <p role="alert" className="error-text mt-2">
          {props.copyLabel ? "Could not copy automatically. Copy the selected text with your keyboard or browser menu." : "Could not copy. Select the text and copy it by hand."}
        </p>
      )}
    </>
  );
}

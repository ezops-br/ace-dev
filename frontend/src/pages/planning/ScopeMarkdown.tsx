import { useEffect, useState } from "react";
import mermaidScript from "mermaid/dist/mermaid.min.js?url";
import frameScript from "./scopeDiagramFrame.js?raw";
import { canRender, scopeParts, type DiagramPart } from "./scopeParts";

type Diagram = { svg: string; width: number; height: number };
type Picture = Omit<Diagram, "svg"> & { url: string };


async function renderDiagram(code: string, signal: AbortSignal): Promise<Diagram | null> {
  if (!canRender(code) || signal.aborted || !mermaidScript) return null;
  const runtime = new URL(mermaidScript, document.baseURI);
  if (runtime.origin !== location.origin) return null;

  // The frame owns the renderer's global document and Image. Only the two trusted
  // scripts can load there. A diagram cannot access ACE or send remote requests.
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.tabIndex = -1;
  frame.title = "Process diagram renderer";
  frame.setAttribute("aria-hidden", "true");
  frame.className = "pointer-events-none fixed top-0 -left-[4096px] h-[768px] w-[1024px] border-0 opacity-0";
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
    <script nonce="${nonce}" src="${runtime.href}"></script><script nonce="${nonce}">${frameScript}</script>`;

  return new Promise((resolve) => {
    const timer = window.setTimeout(cancel, 15_000);
    function finish(diagram: Diagram | null) {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", cancel);
      frame.remove();
      resolve(diagram);
    }
    function cancel() { finish(null); }
    function receive(event: MessageEvent) {
      if (event.origin !== "null" || event.source !== frame.contentWindow) return;
      const message = event.data;
      if (message?.kind === "ace-scope-diagram-ready") {
        frame.contentWindow?.postMessage({ kind: "ace-scope-diagram-source", code }, "*");
      } else if (message?.kind === "ace-scope-diagram-result") {
        const { svg, width, height } = message;
        const valid = typeof svg === "string" && Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
        finish(valid ? { svg, width, height } : null);
      }
    }
    window.addEventListener("message", receive);
    signal.addEventListener("abort", cancel, { once: true });
    document.body.append(frame);
  });
}

function DiagramSource({ source }: { source: string }) {
  return (
    <pre className="max-w-full overflow-x-auto rounded-lg bg-surface-sunken p-3 font-mono text-xs leading-relaxed text-foreground">
      <code>{source}</code>
    </pre>
  );
}

function ProcessDiagram({ code, source, label }: DiagramPart) {
  const [picture, setPicture] = useState<Picture | null>();

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void renderDiagram(code, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result === null) {
        setPicture(null);
        return;
      }
      url = URL.createObjectURL(new Blob([result.svg], { type: "image/svg+xml" }));
      setPicture({ url, width: result.width, height: result.height });
    }).catch(() => {
      if (!controller.signal.aborted) setPicture(null);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [code]);

  return (
    <figure className="my-3 min-w-0 max-w-full overflow-hidden rounded-lg border bg-card">
      <figcaption className="border-b bg-surface-sunken px-3 py-2 text-[13px] font-semibold wrap-anywhere text-muted-foreground">{label}</figcaption>
      {picture === null ? (
        <div className="space-y-2 p-3">
          <p role="status" className="text-sm text-muted-foreground">Diagram could not be displayed.</p>
          <DiagramSource source={source} />
        </div>
      ) : (
        <>
          {picture ? (
            <div role="region" aria-label="Diagram view" tabIndex={0} className="max-h-[60dvh] overflow-auto bg-card p-2 focus-visible:-outline-offset-2">
              <img
                src={picture.url}
                alt={label}
                width={picture.width}
                height={picture.height}
                onError={() => setPicture(null)}
                className="mx-auto block max-w-none"
              />
            </div>
          ) : <p role="status" className="p-3 text-sm text-muted-foreground">Rendering diagram…</p>}
          <details className="border-t px-3 py-2 text-[13px]">
            <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              Show diagram source
            </summary>
            <div className="mt-2 min-w-0"><DiagramSource source={source} /></div>
          </details>
        </>
      )}
    </figure>
  );
}

export function ScopeMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`min-w-0 max-w-full${className ? ` ${className}` : ""}`}>
      {scopeParts(text).map((part) => part.kind === "text"
        ? <div key={part.start} className="whitespace-pre-wrap wrap-anywhere">{part.value}</div>
        : <ProcessDiagram key={part.start + ":" + part.source} {...part} />)}
    </div>
  );
}

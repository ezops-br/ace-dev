// This trusted script runs inside the opaque frame. Diagram text arrives only as data.
(() => {
  const host = window.parent;
  const engine = globalThis.mermaid;
  const send = (kind, result = {}) => host.postMessage({ kind, ...result }, "*");
  const fail = () => send("ace-scope-diagram-result");

  if (!engine) {
    fail();
    return;
  }

  engine.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    theme: "neutral",
    fontFamily: "Arial, sans-serif",
    secure: ["secure", "securityLevel", "startOnLoad", "suppressErrorRendering", "maxTextSize", "maxEdges", "htmlLabels", "themeCSS"],
    flowchart: { useMaxWidth: false },
    sequence: { useMaxWidth: false },
  });

  async function receive(event) {
    if (event.source !== host || event.data?.kind !== "ace-scope-diagram-source" || typeof event.data.code !== "string") return;
    window.removeEventListener("message", receive);
    try {
      const code = event.data.code.trim();
      const { svg } = await engine.render("ace-process-diagram", code);
      const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
      const bounds = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
      if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg" ||
          root.querySelector("foreignObject, script, image, iframe, object, embed") || !bounds || bounds.length !== 4) return fail();
      const [, , width, height] = bounds;
      send("ace-scope-diagram-result", { svg, width: Math.ceil(width), height: Math.ceil(height) });
    } catch {
      fail();
    }
  }

  window.addEventListener("message", receive);
  send("ace-scope-diagram-ready");
})();

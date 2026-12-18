export type TextPart = { kind: "text"; value: string; start: number };
export type DiagramPart = { kind: "diagram"; code: string; source: string; label: string; start: number };

/** Mermaid's text limit. A larger block never starts the renderer. */
export function canRender(code: string) {
  return code.trim() !== "" && code.length <= 50_000;
}

/** Keep the existing scope text intact, including code fences for other languages. */
export function scopeParts(text: string): Array<TextPart | DiagramPart> {
  const parts: Array<TextPart | DiagramPart> = [];
  let offset = 0;
  let textStart = 0;
  let previousLine = "";
  let open: { marks: string; start: number; body: number; label: string; diagram: boolean } | undefined;

  for (const row of text.match(/[^\r\n]*(?:\r\n?|\n|$)/g) ?? []) {
    const line = row.replace(/[\r\n]+$/, "");
    const end = offset + row.length;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const [, marks, info] = fence;
      if (open) {
        if (marks[0] === open.marks[0] && marks.length >= open.marks.length && !info.trim()) {
          if (open.diagram) {
            if (open.start > textStart) parts.push({ kind: "text", value: text.slice(textStart, open.start), start: textStart });
            parts.push({ kind: "diagram", code: text.slice(open.body, offset), source: text.slice(open.start, end), label: open.label, start: open.start });
            textStart = end;
          }
          open = undefined;
        }
      } else if (marks[0] !== "`" || !info.includes("`")) {
        const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(previousLine)?.[1].replace(/[ \t]+#+[ \t]*$/, "").trim();
        open = {
          marks, start: offset, body: end, label: heading || "Process diagram",
          diagram: /^mermaid(?:\s|$)/i.test(info.trim()),
        };
      }
    }
    if (line.trim()) previousLine = line;
    offset = end;
  }
  if (textStart < text.length) parts.push({ kind: "text", value: text.slice(textStart), start: textStart });
  return parts;
}

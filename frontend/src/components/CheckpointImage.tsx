import { Paperclip } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export function ImagePicker({ image, onChange, onReading, disabled, audience, label = "Attach image" }: {
  image?: string; onChange(image?: string): void; onReading(reading: boolean): void; disabled: boolean; audience: string; label?: string;
}) {
  const id = useId();
  const [error, setError] = useState("");
  const reader = useRef<FileReader | null>(null);
  useEffect(() => () => { reader.current?.abort(); }, []);
  return <div className="my-2 flex flex-wrap items-center gap-2">
    {image ? <>
      <img src={`data:image/png;base64,${image}`} className="max-h-28 max-w-full rounded border object-contain" alt="Selected image" />
      <button type="button" className="btn-quiet" disabled={disabled} onClick={() => { onChange(); setError(""); }}>Remove image</button>
    </> : <>
      <input id={id} type="file" accept="image/png" aria-describedby={id + "-audience"} className="peer sr-only" disabled={disabled} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (!file.size || file.size > 1024 * 1024) { setError("Choose a PNG up to 1 MiB."); return; }
        setError("");
        onReading(true);
        const pending = new FileReader();
        reader.current = pending;
        pending.onload = () => {
          const data = String(pending.result).split(",")[1];
          if (!data?.startsWith("iVBORw0KGgo")) setError("Choose a PNG image.");
          else onChange(data);
        };
        pending.onerror = () => setError("Could not read this image.");
        pending.onloadend = () => onReading(false);
        pending.readAsDataURL(file);
      }} />
      <label className="btn-quiet cursor-pointer peer-focus-visible:outline-2 peer-disabled:opacity-60" htmlFor={id}>
        <Paperclip size={16} aria-hidden="true" /> {label}
      </label>
      <span className="text-xs text-muted-foreground">PNG · up to 1 MiB</span>
    </>}
    <p id={id + "-audience"} className="basis-full text-xs text-muted-foreground">{audience}</p>
    {error && <p className="error-text" role="alert">{error}</p>}
  </div>;
}

/** Fetch only when the reader opens this attachment, through its owning message or review. */
export function SavedImage({ read }: { read(): Promise<string> }) {
  const [image, setImage] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  return <div className="mt-2">
    {image && <img src={`data:image/png;base64,${image}`} alt="Attached image" className="max-h-[60vh] max-w-full rounded border object-contain" />}
    <button type="button" className="btn-quiet" disabled={loading} onClick={async () => {
      if (image) { setImage(""); return; }
      setLoading(true); setError("");
      try { setImage(await read()); }
      catch { setError("Could not open the image."); }
      finally { setLoading(false); }
    }}>{loading ? "Opening image…" : image ? "Close image" : "Open image"}</button>
    {error && <p className="error-text" role="alert">{error}</p>}
  </div>;
}

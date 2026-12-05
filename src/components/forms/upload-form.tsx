"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Lock, Upload } from "lucide-react";
import { uploadAction } from "@/server/documents/actions";
import { cn } from "@/lib/utils";
import { readingLabel, useDeviceUpload } from "./use-device-upload";

/**
 * "Snap or drop a bill" (design spec): one big area. Phones open the camera; desktops take a dropped file or a click.
 * The bill is read on this device first (free hosting), then uploaded; nothing is recorded until a person confirms it.
 */
export function UploadForm() {
  const [s, act, pending] = useActionState(uploadAction, null);
  const { reading, onSubmit } = useDeviceUpload(act);
  const busy = pending || !!reading;
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const send = () => form.current?.requestSubmit();
  return (
    <form ref={form} onSubmit={onSubmit} className="space-y-2">
      <label
        htmlFor="file"
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f && input.current) { const dt = new DataTransfer(); dt.items.add(f); input.current.files = dt.files; send(); }
        }}
        className={cn(
          "flex min-h-44 cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors",
          over ? "border-[var(--brand)] bg-[var(--brand-soft)]" : "border-[var(--line-strong)] bg-[var(--surface-0)] hover:border-[var(--brand)]",
          busy && "pointer-events-none opacity-70",
        )}
      >
        <span className="grid h-12 w-12 place-items-center rounded-full bg-[var(--brand-soft)] text-[var(--brand)]" aria-hidden>
          {busy ? <Upload size={22} className="animate-pulse" /> : <Camera size={22} />}
        </span>
        <span className="text-[1.125rem] font-semibold">{reading ? readingLabel(reading) : pending ? "Uploading…" : "Snap or drop a bill"}</span>
        <span className="text-[0.8125rem] text-[var(--ink-2)]">Photo or PDF, up to 15 MB. On a phone this opens the camera.</span>
        <input ref={input} id="file" name="file" type="file" accept="image/jpeg,image/png,application/pdf" capture="environment" required className="sr-only" onChange={send} />
      </label>
      <p className="flex items-center gap-1.5 text-[0.75rem] text-[var(--muted)]"><Lock size={12} aria-hidden /> Read on this device, then seen only by your team. Nothing is recorded until you check and confirm it.</p>
      {s && <p role="status" className={s.ok ? "text-[0.875rem] text-[var(--ok)]" : "text-[0.875rem] text-[var(--danger)]"}>{s.message}</p>}
    </form>
  );
}
/** Re-renders the server list while any job is still moving through the pipeline. */
export function AutoRefresh({ active }: { active: boolean }) {
  const r = useRouter();
  useEffect(() => { if (!active) return; const t = setInterval(() => r.refresh(), 3000); return () => clearInterval(t); }, [active, r]);
  return null;
}

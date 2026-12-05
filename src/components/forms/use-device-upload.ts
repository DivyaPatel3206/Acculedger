"use client";
import { startTransition, useState, type FormEvent } from "react";
import { readOnDevice, type ReadProgress } from "@/lib/ocr/device-ocr";

/**
 * Reads the chosen bill on this device first, then uploads it with the text it read (field "devicePages").
 * If the device cannot read it, the file is uploaded alone and the server reads it. Either way the person checks the
 * bill before anything is recorded.
 */
export function useDeviceUpload(act: (fd: FormData) => void) {
  const [reading, setReading] = useState<ReadProgress | null>(null);
  const submit = async (form: HTMLFormElement) => {
    const fd = new FormData(form);
    const f = fd.get("file");
    if (!(f instanceof File) || f.size === 0) return;
    setReading({ step: "loading", page: 0, pages: 0, fraction: 0 });
    try {
      const pages = await readOnDevice(f, setReading);
      if (pages?.length) fd.set("devicePages", JSON.stringify(pages));
    } finally {
      setReading(null);
    }
    startTransition(() => act(fd));
  };
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reading) void submit(e.currentTarget);
  };
  return { reading, onSubmit };
}

/** Short status line for the reading step. */
export function readingLabel(r: ReadProgress): string {
  if (r.step === "loading") return "Getting the reader ready on this device…";
  return r.pages > 1 ? `Reading on this device… page ${r.page} of ${r.pages}` : "Reading on this device…";
}

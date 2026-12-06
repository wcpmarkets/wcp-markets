"use client";
/* eslint-disable @next/next/no-img-element -- signed, short-lived storage URLs; next/image would cache them */

import { useState } from "react";

/**
 * A photo thumbnail that links to the full-size image. The box has its final size from the
 * start (nothing shifts as photos arrive): a soft pulse while the small copy loads, then
 * the image fades in. A photo that won't load says so instead of a broken-image icon.
 */
export function Thumb({ full, thumb, alt, size = "h-24 w-24" }: { full: string; thumb: string; alt: string; size?: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  return (
    <a
      href={full}
      target="_blank"
      rel="noreferrer"
      title="Open full size"
      className={`group relative block shrink-0 overflow-hidden rounded-lg border border-line bg-panel ${size}`}
    >
      {state === "loading" && <span aria-hidden className="absolute inset-0 animate-pulse bg-line/40" />}
      {state === "failed" ? (
        <span className="absolute inset-0 flex items-center justify-center px-1 text-center text-[11px] leading-tight text-faint">
          Photo unavailable
        </span>
      ) : (
        <img
          src={thumb}
          alt={alt}
          decoding="async"
          // A thumbnail that was already cached never fires onLoad after hydration.
          ref={(el) => {
            if (el?.complete && el.naturalWidth > 0) setState((s) => (s === "loading" ? "ready" : s));
          }}
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
          className={`h-full w-full object-cover transition duration-300 group-hover:opacity-90 ${state === "ready" ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </a>
  );
}

/** A row of thumbnails for full-size links (no thumbnails from an older API: the full image is used). */
export function PhotoRow({ full, thumbs, alt, size }: { full: readonly string[]; thumbs?: readonly string[]; alt: string; size?: string }) {
  if (full.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {full.map((u, i) => (
        <Thumb key={u} full={u} thumb={thumbs?.[i] ?? u} alt={`${alt} ${i + 1}`} size={size} />
      ))}
    </div>
  );
}

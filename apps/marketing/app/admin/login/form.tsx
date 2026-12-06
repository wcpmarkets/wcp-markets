"use client";

import Image from "next/image";
import { useActionState, useEffect, useState } from "react";
import { adminLogin, type LoginState } from "../actions";

// read-only while a request runs: dimmed, and no text cursor.
const field =
  "w-full rounded-[var(--radius-input)] border border-line bg-canvas-alt px-4 py-3 text-base text-ink outline-none transition placeholder:text-faint focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/25 read-only:cursor-default read-only:opacity-60";

/** How long an error strip stays before it slides away on its own (the app's notices: 6 s). */
const NOTICE_MS = 6000;

export function LoginForm({ notice }: { notice: string | null }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(adminLogin, { step: "email" });
  const onCode = state.step === "code";

  // Errors slide in from the top of the window, as the app's notice strip does, so the
  // card never changes size. A fresh object per error, so the same message shows again.
  const [toast, setToast] = useState<{ text: string } | null>(null);
  useEffect(() => {
    // After the first paint, so a notice carried in the URL slides in rather than appearing.
    if (notice) requestAnimationFrame(() => setToast({ text: notice }));
  }, [notice]);
  useEffect(() => {
    setToast(state.error ? { text: state.error } : null);
  }, [state]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <ErrorStrip text={toast?.text ?? null} onDismiss={() => setToast(null)} />

      <div
        className="relative w-full max-w-[400px] rounded-[var(--radius-card-lg)] border border-line p-8"
        style={{ background: "var(--gradient-panel-deep)", boxShadow: "0 24px 60px rgba(0, 0, 0, 0.45)" }}
      >
        {/* The brand gradient as the card's top border: it follows the rounded corners and
            fades out down the sides. A ring (the mask keeps only the border band) laid over
            the grey border, then faded from the top. The only colour besides the button. */}
        <div
          aria-hidden
          className="pointer-events-none absolute -inset-px rounded-[inherit]"
          style={{ maskImage: "linear-gradient(to bottom, #000, transparent 38%)", WebkitMaskImage: "linear-gradient(to bottom, #000, transparent 38%)" }}
        >
          <div
            className="absolute inset-0 rounded-[inherit] p-[1.5px]"
            style={{
              background: "var(--gradient-signature)",
              WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
              WebkitMaskComposite: "xor",
              mask: "linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0)",
            }}
          />
        </div>

        <div className="flex items-center gap-2.5">
          <Image src="/wcp-logomark.png" alt="" width={1306} height={1439} className="h-7 w-auto object-contain" priority />
          <span className="text-[17px] font-bold tracking-[-0.3px] text-ink">WCP Markets</span>
          <span className="ml-auto rounded-full border border-line px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">
            Staff
          </span>
        </div>

        <h1 className="mt-8 text-[26px] font-bold leading-tight tracking-[-0.5px] text-ink">
          {onCode ? "Check your email" : "Sign in to the console"}
        </h1>
        {/* Always two lines tall, so both steps keep the same card height. */}
        <p className="mt-2 min-h-[2lh] text-sm leading-relaxed text-muted">
          {onCode ? (
            <>
              Enter the code sent to <span className="break-words font-medium text-ink-secondary">{state.email}</span>.
            </>
          ) : (
            "Enter your WCP Markets work email. A sign‑in code will be sent to it."
          )}
        </p>

        <form action={action} className="mt-7 flex flex-col gap-4">
          {onCode ? (
            <label className="flex flex-col gap-2">
              <span className="text-xs font-medium uppercase tracking-[0.12em] text-faint">Sign-in code</span>
              <input
                key="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={10}
                placeholder="Code"
                required
                autoFocus
                readOnly={pending}
                aria-busy={pending}
                className={`${field} text-center text-2xl font-semibold tracking-[0.35em] placeholder:text-base placeholder:font-normal placeholder:tracking-normal`}
              />
            </label>
          ) : (
            <label className="flex flex-col gap-2">
              <span className="text-xs font-medium uppercase tracking-[0.12em] text-faint">Work email</span>
              <input
                key="email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                placeholder="Work email address"
                required
                autoFocus
                readOnly={pending}
                aria-busy={pending}
                className={field}
              />
            </label>
          )}

          <button
            disabled={pending}
            className="mt-1 rounded-[var(--radius-input)] px-4 py-3 text-[15px] font-bold text-canvas transition hover:brightness-110 disabled:opacity-60"
            style={{ background: "var(--gradient-signature)" }}
          >
            {pending ? (onCode ? "Signing in…" : "Sending code…") : onCode ? "Sign in" : "Email me a code"}
          </button>

          {/* The email step keeps the link's row empty, so the card is the same height on both steps. */}
          {onCode ? (
            <a href="/admin/login" className="h-5 text-center text-sm leading-5 text-muted transition hover:text-ink">
              Use a different email
            </a>
          ) : (
            <span aria-hidden className="block h-5" />
          )}
        </form>
      </div>
    </main>
  );
}

/**
 * The app's error strip (Android ErrorBanner): full width across the top, the danger
 * tint over the canvas, a hairline beneath, ⚠ then the message, and a ✕ to close. It
 * slides down in and back up out, keeping its last text while it leaves.
 */
function ErrorStrip({ text, onDismiss }: { text: string | null; onDismiss: () => void }) {
  const [last, setLast] = useState(text);
  useEffect(() => {
    if (text) setLast(text);
  }, [text]);
  const shown = text != null;

  return (
    <div
      role="alert"
      aria-hidden={!shown}
      className={`fixed inset-x-0 top-0 z-50 border-b border-line transition duration-200 ease-out ${
        shown ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0 duration-150 ease-in"
      }`}
      style={{ background: "linear-gradient(rgba(229, 100, 90, 0.16), rgba(229, 100, 90, 0.16)), var(--color-canvas)" }}
    >
      <div className="mx-auto flex max-w-[640px] items-center gap-3 py-1 pl-5 pr-1.5">
        <span aria-hidden className="text-sm text-[#e5645a]">⚠</span>
        <p className="flex-1 py-2.5 text-sm font-medium leading-snug text-ink">{last}</p>
        <button
          type="button"
          onClick={onDismiss}
          tabIndex={shown ? 0 : -1}
          aria-label="Dismiss"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted transition hover:bg-white/5 hover:text-ink"
        >
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

"use client";

import Image from "next/image";
import { useActionState } from "react";
import { adminLogin, type LoginState } from "../actions";

const field =
  "w-full rounded-[var(--radius-input)] border border-line bg-canvas-alt px-4 py-3 text-base text-ink outline-none transition placeholder:text-faint focus:border-brand-cyan focus:ring-2 focus:ring-brand-cyan/25";

export function LoginForm({ notice }: { notice: string | null }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(adminLogin, { step: "email" });
  const onCode = state.step === "code";
  const message = state.error ?? (!onCode ? notice : null);

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      {/* The brand glow behind the card (decorative). */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-25 blur-[120px]"
        style={{ background: "var(--gradient-signature)" }}
      />

      <div
        className="relative w-full max-w-[400px] rounded-[var(--radius-card-lg)] border border-line p-8"
        style={{ background: "var(--gradient-panel-deep)", boxShadow: "var(--shadow-escrow)" }}
      >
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
        <p className="mt-2 text-sm leading-relaxed text-muted">
          {onCode ? (
            <>
              Enter the 6-digit code sent to <span className="font-medium text-ink-secondary">{state.email}</span>.
            </>
          ) : (
            "Use your @wcpmarkets.com email. A sign‑in code will be sent to it."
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
                maxLength={6}
                placeholder="••••••"
                required
                autoFocus
                className={`${field} text-center text-2xl font-semibold tracking-[0.5em]`}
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
                placeholder="name@wcpmarkets.com"
                required
                autoFocus
                className={field}
              />
            </label>
          )}

          {message && (
            <p role="alert" className="rounded-xl border border-[#e5645a]/30 bg-[#e5645a]/10 px-3.5 py-2.5 text-sm text-[#f08a80]">
              {message}
            </p>
          )}

          <button
            disabled={pending}
            className="mt-1 rounded-[var(--radius-input)] px-4 py-3 text-[15px] font-bold text-canvas transition hover:brightness-110 disabled:opacity-60"
            style={{ background: "var(--gradient-signature)" }}
          >
            {pending ? (onCode ? "Signing in…" : "Sending code…") : onCode ? "Sign in" : "Email me a code"}
          </button>

          {onCode && (
            <a href="/admin/login" className="text-center text-sm text-muted transition hover:text-ink">
              Use a different email
            </a>
          )}
        </form>
      </div>
    </main>
  );
}

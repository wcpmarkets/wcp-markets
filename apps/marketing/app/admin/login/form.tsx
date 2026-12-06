"use client";

import { useActionState } from "react";
import { adminLogin, type LoginState } from "../actions";

export function LoginForm({ notice }: { notice: string | null }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(adminLogin, { step: "email" });

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <p className="text-xs font-semibold uppercase tracking-widest text-muted">WCP Markets</p>
      <h1 className="mt-2 text-2xl font-bold">Staff console</h1>
      <p className="mt-2 text-sm text-muted">Sign in with your @wcpmarkets.com email. Staff accounts are separate from WCP Markets app accounts.</p>

      <form action={action} className="mt-8 flex flex-col gap-3">
        {state.step === "email" ? (
          <label className="flex flex-col gap-1.5 text-sm">
            Work email
            <input
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              placeholder="name@wcpmarkets.com"
              required
              className="rounded-lg border border-line bg-panel px-3 py-2.5 text-base outline-none focus:border-brand-cyan"
            />
          </label>
        ) : (
          <label className="flex flex-col gap-1.5 text-sm">
            Code emailed to {state.email}
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              required
              autoFocus
              className="rounded-lg border border-line bg-panel px-3 py-2.5 text-base tracking-widest outline-none focus:border-brand-cyan"
            />
          </label>
        )}
        {(state.error || (!state.error && state.step === "email" && notice)) && (
          <p role="alert" className="text-sm text-[#e5645a]">{state.error ?? notice}</p>
        )}
        <button
          disabled={pending}
          className="mt-1 rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-canvas disabled:opacity-60"
        >
          {pending ? "…" : state.step === "email" ? "Email me a code" : "Sign in"}
        </button>
        {state.step === "code" && (
          <a href="/admin/login" className="text-center text-sm text-muted underline">Use a different email</a>
        )}
      </form>
    </main>
  );
}

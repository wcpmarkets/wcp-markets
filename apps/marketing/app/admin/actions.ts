"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { adminApi } from "@/lib/admin";
import { ADMIN_COOKIE, API_URL, SUPABASE_PUBLIC_KEY, SUPABASE_URL, cookieOptions } from "@/lib/admin-session";

/** Staff sign in with their company address only (see the API's staff/identity.ts). */
const STAFF_EMAIL = /^[^\s@]+@wcpmarkets\.com$/i;

export type LoginState = { step: "email" | "code"; email?: string; error?: string };

/**
 * Two-step sign-in in one action: company email → emailed code → verify. Staff
 * accounts are separate from marketplace ones: no phone, browser-only, and the app
 * can't sign them in. The API mints and emails the code (POST /admin/auth/code) and
 * answers the same for every address, so the page can't be used to find out who is
 * staff. Only a staff admin gets a session — the API's own /admin check decides that.
 */
export async function adminLogin(prev: LoginState, form: FormData): Promise<LoginState> {
  if (!SUPABASE_URL || !SUPABASE_PUBLIC_KEY) return { ...prev, error: "Sign-in isn't configured on this server." };

  if (prev.step === "email") {
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (!STAFF_EMAIL.test(email)) return { step: "email", error: "Use your WCP Markets work email." };
    try {
      const r = await fetch(`${API_URL}/admin/auth/code`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (r.status === 429) return { step: "email", error: "Too many codes requested. Wait a while and try again." };
    } catch {
      return { step: "email", error: "Couldn't reach sign-in. Try again." };
    }
    return { step: "code", email };
  }

  const email = prev.email ?? "";
  const code = String(form.get("code") ?? "").replace(/D/g, "");
  // Supabase Auth sets the code's length (6–10 digits, in its email OTP settings).
  if (code.length < 6 || code.length > 10) return { ...prev, error: "Enter the code from the email." };
  let s: { access_token?: string; refresh_token?: string; expires_at?: number } = {};
  try {
    // The code comes from Supabase Auth's email OTP; "magiclink" is its older type name.
    for (const type of ["email", "magiclink"]) {
      const v = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
        method: "POST",
        headers: { apikey: SUPABASE_PUBLIC_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ type, email, token: code }),
        signal: AbortSignal.timeout(8000),
      });
      if (v.ok) { s = await v.json(); break; }
    }
    if (!s.access_token) return { ...prev, error: "That code didn't work. Check it, or start again for a new one." };
  } catch {
    return { ...prev, error: "Couldn't reach sign-in. Try again." };
  }
  if (!s.access_token || !s.refresh_token || !s.expires_at) return { ...prev, error: "Sign-in failed. Try again." };

  // Staff only: ask the API, which checks staff_roles.
  const probe = await fetch(`${API_URL}/admin/recoveries`, {
    headers: { Authorization: `Bearer ${s.access_token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!probe) return { step: "email", error: "Couldn't reach the API. Try again." };
  if (probe.status === 403) return { step: "email", error: "This account doesn't have staff access." };
  if (!probe.ok) return { step: "email", error: "The API isn't answering properly. Try again shortly." };

  const since = Math.floor(Date.now() / 1000);
  (await cookies()).set(
    ADMIN_COOKIE,
    JSON.stringify({ access: s.access_token, refresh: s.refresh_token, exp: s.expires_at, since }),
    cookieOptions(since),
  );
  redirect("/admin");
}

export async function adminLogout() {
  (await cookies()).delete({ name: ADMIN_COOKIE, path: "/admin" });
  redirect("/admin/login");
}

export type ActionState = { ok?: boolean; error?: string; message?: string };

const ERRORS: Record<string, string> = {
  conflict_of_interest: "You're a party to this — another staff member has to decide it.",
  not_resolvable: "This deal is no longer in dispute (it may have been auto-refunded or already decided).",
  conflict: "Someone else changed this deal just now. Reload and check before deciding.",
  not_found: "It's no longer open — probably already handled.",
  wrong_state: "It's no longer awaiting a decision.",
  no_listing: "There's no listing to remove for this report.",
  note_required: "Write the reason — the seller reads it.",
  unreachable: "Couldn't reach the API. Nothing was changed.",
};
const explain = (e: string) => ERRORS[e] ?? `The API refused (${e}). Nothing was changed.`;
const UUID = /^[0-9a-f-]{36}$/i;

export async function resolveDispute(_: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("dealId") ?? "");
  const resolution = String(form.get("resolution") ?? "");
  const note = String(form.get("note") ?? "").trim();
  if (!UUID.test(id) || (resolution !== "release" && resolution !== "refund")) return { error: "Bad request." };
  if (note.length < 10) return { error: "Write a short note on why (at least 10 characters) — it's the record of this decision." };
  const r = await adminApi(`/deals/${id}/dispute/resolve`, { method: "POST", body: { resolution, note: note.slice(0, 2000) } });
  if (!r.ok) return { error: explain(r.error) };
  revalidatePath("/admin", "layout");
  return { ok: true, message: resolution === "release" ? "Released to the seller." : "Refunded to the buyer." };
}

export async function resolveReport(_: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("reportId") ?? "");
  const action = String(form.get("action") ?? "");
  const note = String(form.get("note") ?? "").trim();
  if (!UUID.test(id) || !["dismiss", "remove_listing", "uphold"].includes(action)) return { error: "Bad request." };
  const r = await adminApi<{ resolved: number; listingStatus: string | null }>(`/admin/reports/${id}/resolve`, {
    method: "POST",
    body: { action, ...(note ? { note: note.slice(0, 500) } : {}) },
  });
  if (!r.ok) return { error: explain(r.error) };
  // No revalidate: the card stays and shows the outcome; counts refresh on the next page load.
  const n = r.data.resolved;
  return { ok: true, message: `Closed ${n} report${n === 1 ? "" : "s"}${r.data.listingStatus ? ` · listing is now ${r.data.listingStatus.replace("_", " ")}` : ""}.` };
}

export async function reviewListing(_: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("listingId") ?? "");
  const decision = String(form.get("decision") ?? "");
  const note = String(form.get("note") ?? "").trim();
  if (!UUID.test(id) || (decision !== "approve" && decision !== "reject")) return { error: "Bad request." };
  if (decision === "reject" && note.length < 10) return { error: "Write the reason (at least 10 characters) — the seller reads it." };
  const r = await adminApi(`/admin/listings/${id}/review`, {
    method: "POST",
    body: { decision, ...(note ? { note: note.slice(0, 500) } : {}) },
  });
  if (!r.ok) return { error: explain(r.error) };
  return { ok: true, message: decision === "approve" ? "Approved — it's on sale and the seller was told." : "Rejected — the seller was told why." };
}

export async function decideRecovery(_: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("recoveryId") ?? "");
  const decision = String(form.get("decision") ?? "");
  if (!UUID.test(id) || (decision !== "approve" && decision !== "reject")) return { error: "Bad request." };
  const r = await adminApi(`/admin/recoveries/${id}/${decision}`, { method: "POST" });
  if (!r.ok) return { error: explain(r.error) };
  // No revalidate: the card stays and shows the outcome; counts refresh on the next page load.
  return { ok: true, message: decision === "approve" ? "Approved — the 24-hour hold has started and both numbers get an SMS." : "Rejected." };
}

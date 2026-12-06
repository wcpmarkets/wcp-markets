import Link from "next/link";
import type { UserSummary } from "@/lib/admin";
import { who } from "@/lib/admin";

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">{children}</p>;
}

export function Failed({ error }: { error: string }) {
  return (
    <p role="alert" className="rounded-xl border border-[#e5645a]/40 bg-[#e5645a]/10 px-4 py-3 text-sm">
      Couldn&apos;t load this ({error}). Reload to try again.
    </p>
  );
}

export function Person({ u, role, extra }: { u: UserSummary; role: string; extra?: React.ReactNode }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-xs uppercase tracking-wide text-faint">{role}</span>
      <span className="font-medium">{who(u)}</span>
      {u.verified && <span title="ID verified" className="text-brand-cyan">✓</span>}
      {extra}
    </span>
  );
}

export function Chip({ tone = "muted", children }: { tone?: "muted" | "warn" | "danger" | "ok"; children: React.ReactNode }) {
  const c = {
    muted: "border-line text-muted",
    warn: "border-[#ffb020]/50 text-[#ffb020]",
    danger: "border-[#e5645a]/50 text-[#e5645a]",
    ok: "border-lime/50 text-lime",
  }[tone];
  return <span className={`rounded-full border px-2 py-0.5 text-xs ${c}`}>{children}</span>;
}

/**
 * Back to a list: a chevron and the list's name. The negative margin cancels the hover
 * pad, so the chevron lines up with the page's left edge.
 */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="-ml-2 inline-flex items-center gap-1 self-start rounded-lg py-1 pl-1 pr-2.5 text-sm font-medium text-muted transition hover:bg-white/5 hover:text-ink"
    >
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden fill="none">
        <path d="M12.5 4.5 7 10l5.5 5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {children}
    </Link>
  );
}

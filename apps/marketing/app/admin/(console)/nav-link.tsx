"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, count, children }: { href: string; count: number | null; children: React.ReactNode }) {
  const active = usePathname().startsWith(href);
  return (
    <Link
      href={href}
      className={`inline-flex items-center rounded-md px-3 py-1.5 ${active ? "bg-panel text-ink" : "text-muted hover:text-ink"}`}
    >
      {children}
      <Badge count={count} />
    </Link>
  );
}

/** The tab's count; while its page is on the way, a small spinner in its place. */
function Badge({ count }: { count: number | null }) {
  const { pending } = useLinkStatus();
  if (pending) {
    return (
      <span aria-hidden className="ml-1.5 inline-block h-3 w-3 animate-spin rounded-full border-[1.5px] border-muted/40 border-t-ink" />
    );
  }
  if (count == null) return null;
  return <span className={`ml-1.5 rounded-full px-1.5 text-xs ${count > 0 ? "bg-brand-purple/30 text-ink" : "text-faint"}`}>{count}</span>;
}

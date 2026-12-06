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

/**
 * The tab's count. While its page is on the way, a spinner sits over the count, which
 * stays in place (hidden), so the tab keeps its exact size and the row never shifts.
 * A tab without a count (its queue didn't load) keeps an empty slot of a "0" badge's
 * width for the same reason.
 */
function Badge({ count }: { count: number | null }) {
  const { pending } = useLinkStatus();
  return (
    <span className="relative ml-1.5 inline-flex">
      <span
        className={`rounded-full px-1.5 text-xs ${count != null && count > 0 ? "bg-brand-purple/30 text-ink" : "text-faint"} ${pending || count == null ? "invisible" : ""}`}
      >
        {count ?? 0}
      </span>
      {pending && (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center">
          <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-muted/40 border-t-ink" />
        </span>
      )}
    </span>
  );
}

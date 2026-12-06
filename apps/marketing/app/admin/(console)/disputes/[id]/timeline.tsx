import { naira, when, type DisputeDetail } from "@/lib/admin";

/**
 * The deal's events. Each row is two columns: the time, then what happened with its
 * reason underneath, so the action ("buyer dispute") and the reason start at the same edge.
 */
export function Timeline({ events }: { events: DisputeDetail["events"] }) {
  return (
    <ol className="flex flex-col gap-2.5 text-sm">
      {events.map((e) => (
        <li key={e.seq} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3">
          <span className="pt-px text-xs leading-5 text-faint">{when(e.createdAt)}</span>
          <div className="min-w-0">
            <p className="leading-5">
              <span className="text-muted">{e.actor.toLowerCase()}</span>{" "}
              <span className="font-medium">{e.action.replaceAll("_", " ")}</span>
              {e.priceKobo != null && <span className="text-muted"> · {naira(e.priceKobo)}</span>}
            </p>
            {e.reason && <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-faint">{e.reason}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

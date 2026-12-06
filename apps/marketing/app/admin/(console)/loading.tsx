/**
 * Shown the moment a console tab or case is opened, while its page fetches from the API
 * (each page loads fresh on every visit). Next prefetches this boundary, so the swap is
 * instant and the clicked tab is marked active straight away.
 */
export default function ConsoleLoading() {
  return (
    <section aria-busy="true" aria-label="Loading" className="animate-pulse">
      <div className="h-7 w-48 rounded-md bg-panel" />
      <div className="mt-3 h-4 w-full max-w-xl rounded bg-panel" />
      <div className="mt-2 h-4 w-2/3 max-w-md rounded bg-panel" />
      <div className="mt-6 flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-line bg-panel/60 px-4 py-4">
            <div className="h-4 w-1/2 rounded bg-line/70" />
            <div className="mt-3 h-3 w-3/4 rounded bg-line/50" />
            <div className="mt-2 h-3 w-1/3 rounded bg-line/50" />
          </div>
        ))}
      </div>
    </section>
  );
}

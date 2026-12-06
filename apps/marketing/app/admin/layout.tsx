import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Staff console · WCP Markets",
  robots: { index: false, follow: false },
};

export default function AdminRoot({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* Keep the scrollbar's space reserved on console pages. A short page (the loading
          skeleton, an empty queue) has no scrollbar and a long one does, and the window
          narrowing by its width moved the centred header and tabs ~7px on every switch. */}
      <style>{"html{scrollbar-gutter:stable}"}</style>
      {children}
    </>
  );
}

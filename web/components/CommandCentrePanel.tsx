import type { ReactNode } from 'react';

type CommandCentrePanelProps = {
  title: string;
  note?: string;
  children?: ReactNode;
};

export function CommandCentrePanel({ title, note, children }: CommandCentrePanelProps) {
  return (
    <section
      aria-label={title}
      className="flex min-h-[7rem] shrink-0 flex-col gap-2 rounded-lg border border-border bg-card/40 p-4"
    >
      <h2 className="text-sm font-semibold tracking-wide text-foreground">
        {title}
      </h2>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {children}
    </section>
  );
}

"use client";

import { useState, useTransition } from "react";
import { linkEnquiredPropertyAction } from "@/lib/actions/clients";

export type EnquiredProperty = { messageId: string; title: string; detail: string; rental: boolean; known: boolean };

function EnquiredPropertyRow({ clientId, clientName, item }: { clientId: string; clientName: string; item: EnquiredProperty }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const label = item.known ? "Link" : "Add and link";
  const consequence = item.rental ? `${clientName} as renting it` : clientName;

  return (
    <li className="flex items-start justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium break-words text-ink">{item.title}</p>
        <p className="text-[12px] break-words text-ink-muted">{item.detail}</p>
        {error ? <p className="field-error">{error}</p> : null}
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-sm shrink-0"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(item.known ? `Link "${item.title}" to ${consequence}?` : `Add "${item.title}" to Properties and link it to ${consequence}?`)) return;
          setError(null);
          startTransition(async () => {
            const result = await linkEnquiredPropertyAction(clientId, item.messageId);
            if (!result.ok) setError(result.error ?? "Could not link this property");
          });
        }}
      >
        {pending ? "Linking…" : label}
      </button>
    </li>
  );
}

/** Listings the client enquired about on Property24 that are not linked to them yet, each with a one-click link. */
export function EnquiredProperties({ clientId, clientName, items }: { clientId: string; clientName: string; items: EnquiredProperty[] }) {
  if (items.length === 0) return null;
  return (
    <div className="border-t border-line bg-canvas">
      <p className="px-5 pt-3 text-[12px] text-ink-muted">Enquired about on Property24. Link the one they are renting.</p>
      <ul className="divide-y divide-line">
        {items.map((item) => (
          <EnquiredPropertyRow key={item.messageId} clientId={clientId} clientName={clientName} item={item} />
        ))}
      </ul>
    </div>
  );
}

"use client";

import { useState, useTransition } from "react";
import { deleteCleanupClientsAction } from "@/lib/actions/cleanup";
import type { CleanupCandidate } from "@/lib/queries/cleanup";

export function CleanupList({ candidates }: { candidates: CleanupCandidate[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const all = candidates.length > 0 && selected.size === candidates.length;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function remove() {
    if (selected.size === 0) return;
    if (!window.confirm(`Delete ${selected.size} client${selected.size === 1 ? "" : "s"}? Their emails stay in your inbox, but the client records are removed and this cannot be undone.`)) return;
    start(async () => {
      const result = await deleteCleanupClientsAction([...selected]);
      setMessage(`Deleted ${result.deleted}${result.skipped ? `, skipped ${result.skipped} that are no longer safe to delete` : ""}.`);
      setSelected(new Set());
    });
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={all} onChange={() => setSelected(all ? new Set() : new Set(candidates.map((c) => c.id)))} />
          Select all ({candidates.length})
        </label>
        <button type="button" className="btn btn-primary btn-sm" disabled={pending || selected.size === 0} onClick={remove}>
          {pending ? "Deleting…" : `Delete selected (${selected.size})`}
        </button>
      </div>
      {message ? <p className="mb-3 text-[13px] text-ink-muted">{message}</p> : null}
      <ul className="divide-y divide-line rounded-md border border-line">
        {candidates.map((c) => (
          <li key={c.id} className="flex items-start gap-3 px-3 py-2.5">
            <input type="checkbox" className="mt-1" checked={selected.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} />
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="font-medium text-ink">{c.name}</div>
              <div className="truncate text-ink-muted">{c.email}</div>
              <div className="truncate text-ink-muted">
                {c.emailCount} email{c.emailCount === 1 ? "" : "s"}
                {c.lastSubject ? ` · last: ${c.lastSubject}` : ""}
              </div>
            </div>
            <div className="shrink-0 text-[12px] text-ink-muted">{c.createdAt.toLocaleDateString("en-ZA")}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

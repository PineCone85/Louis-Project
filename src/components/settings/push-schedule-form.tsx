"use client";

import { useActionState } from "react";
import { savePushScheduleAction } from "@/lib/actions/push";
import type { ActionResult } from "@/lib/validation";
import { SubmitButton } from "@/components/ui/form-controls";
import { Panel } from "@/components/ui/primitives";

function TimeRow({ label, name, times, slots }: { label: string; name: string; times: string[]; slots: number }) {
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: Math.max(slots, times.length) }, (_, i) => (
          <input key={i} type="time" name={name} defaultValue={times[i] ?? ""} aria-label={`${label}, time ${i + 1}`} className="input h-9 w-32" />
        ))}
      </div>
    </div>
  );
}

export function PushScheduleForm({ times, saturdayTimes, alertFailures }: { times: string[]; saturdayTimes: string[]; alertFailures: boolean }) {
  const [state, action] = useActionState<ActionResult<{ saved: boolean }>, FormData>(savePushScheduleAction, { ok: true });
  return (
    <Panel title="When to notify you">
      <form action={action} className="space-y-5 text-[13px]">
        <TimeRow label="Monday to Friday" name="time" times={times} slots={4} />
        <TimeRow label="Saturday" name="saturdayTime" times={saturdayTimes} slots={1} />
        <p className="text-[12px] text-ink-faint">
          You get one summary at each time. Nothing is sent when nothing is waiting, or when nothing was added since the last summary that day. Leave a box empty to use fewer times.
        </p>
        <p>
          <span className="font-medium text-ink">Sunday: never.</span> <span className="text-ink-muted">Nothing is sent on Sundays, not even when something fails. It waits for Monday&rsquo;s first summary.</span>
        </p>
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" name="alertFailures" defaultChecked={alertFailures} className="checkbox mt-0.5" />
          <span>
            <span className="font-medium text-ink">Tell me straight away when something fails</span>
            <span className="block text-ink-muted">An automatic reply that did not go out, or a mailbox Foyer has not been able to read for half an hour. This can come at any time from Monday to Friday. At the weekend it waits for the next summary.</span>
          </span>
        </label>
        <div className="flex items-center gap-3">
          <SubmitButton>Save</SubmitButton>
          {!state.ok ? <span className="text-[12px] text-danger">{state.error}</span> : state.data?.saved ? <span className="text-[12px] text-sage-800">Saved</span> : null}
        </div>
      </form>
    </Panel>
  );
}

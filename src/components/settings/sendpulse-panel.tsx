"use client";

import { startTransition, useActionState, useState } from "react";
import { checkSendPulseAction, connectSendPulseAction, renewSendPulseWebhookAction, saveSendPulseAction } from "@/lib/actions/sendpulse";
import type { WhatsAppMode, WhatsAppProspects } from "@/lib/db/schema";
import type { ActionResult } from "@/lib/validation";
import { CopyField } from "@/components/ui/copy-field";
import { ActionButton, ConfirmButton, SubmitButton } from "@/components/ui/form-controls";
import { Panel } from "@/components/ui/primitives";

function KeyForm({ label }: { label: string }) {
  const [state, action] = useActionState<ActionResult, FormData>(connectSendPulseAction, { ok: true });
  return (
    <form action={action} className="space-y-3">
      <div>
        <label htmlFor="sendpulse-key" className="label">
          SendPulse API key
        </label>
        <input id="sendpulse-key" name="apiKey" type="password" autoComplete="off" required className="input max-w-md" />
      </div>
      <p className="text-[12px] text-ink-faint">In SendPulse: Settings, API, API keys. Foyer stores the key encrypted and never shows it again. Never send it to anyone in a message.</p>
      <SubmitButton pendingText="Checking with SendPulse…">{label}</SubmitButton>
      {!state.ok ? <p className="form-error">{state.error}</p> : null}
    </form>
  );
}

export function ConnectSendPulse() {
  return (
    <Panel title="Connect WhatsApp through SendPulse">
      <div className="space-y-4 text-[13px] text-ink-muted">
        <p>Connecting sends nothing. WhatsApp stays switched off in Foyer until you choose Test or On.</p>
        <KeyForm label="Connect" />
      </div>
    </Panel>
  );
}

const MODES: Array<{ key: WhatsAppMode; label: string; help: string }> = [
  { key: "off", label: "Off", help: "Foyer reads nothing and answers nobody." },
  { key: "test", label: "Test", help: "Only the test phone below is read and answered. Everyone else is left alone." },
  { key: "live", label: "On for everyone", help: "Foyer files new messages and answers them by your automatic replies. Messages from before you switch it on are not answered." },
];

const PROSPECTS: Array<{ key: WhatsAppProspects; label: string }> = [
  { key: "property", label: "Only when their first message is about a property" },
  { key: "all", label: "Everyone who writes" },
  { key: "never", label: "Nobody, I add people myself" },
];

export type SendPulsePanelProps = {
  number: string;
  name: string | null;
  mode: WhatsAppMode;
  prospects: WhatsAppProspects;
  testPhones: string[];
  lastCheck: string | null;
  lastError: string | null;
  webhookUrl: string;
  hours: string;
  disconnect: () => Promise<void>;
};

export function SendPulsePanel(props: SendPulsePanelProps) {
  const [state, action, pending] = useActionState<ActionResult<{ saved: boolean }>, FormData>(saveSendPulseAction, { ok: true });
  const [mode, setMode] = useState(props.mode);
  return (
    <Panel title={`${props.number}${props.name ? ` · ${props.name}` : ""}`}>
      <div className="space-y-6 text-[13px]">
        {props.lastError ? <p className="form-warning break-words">{props.lastError}</p> : null}
        <form
          className="space-y-5"
          onSubmit={(event) => {
            // Submitted by hand: React clears a form after its own action, which would show the old choice again.
            event.preventDefault();
            if (mode === "live" && props.mode !== "live" && !window.confirm("Switch WhatsApp on for everyone? From now on Foyer answers real people on this number.")) return;
            const data = new FormData(event.currentTarget);
            startTransition(() => action(data));
          }}
        >
          <fieldset className="space-y-3">
            <legend className="label">WhatsApp in Foyer</legend>
            {MODES.map((option) => (
              <label key={option.key} className="flex cursor-pointer items-start gap-3">
                <input type="radio" name="mode" value={option.key} checked={mode === option.key} onChange={() => setMode(option.key)} className="mt-1 accent-sage-700" />
                <span>
                  <span className="font-medium text-ink">{option.label}</span>
                  <span className="block text-ink-muted">{option.help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div>
            <label htmlFor="test-phones" className="label">
              Test phone
            </label>
            <input id="test-phones" name="testPhones" defaultValue={props.testPhones.join(", ")} placeholder="079 000 0000" className="input max-w-md" />
          </div>
          <div>
            <label htmlFor="prospects" className="label">
              Add new people to the pipeline
            </label>
            <select id="prospects" name="prospects" defaultValue={props.prospects} className="select max-w-md">
              {PROSPECTS.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </button>
            {!state.ok ? <span className="text-[12px] text-danger">{state.error}</span> : state.data?.saved ? <span className="text-[12px] text-sage-800">Saved</span> : null}
          </div>
        </form>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <ActionButton className="btn-secondary btn-sm" action={checkSendPulseAction} pendingText="Checking…" successText="SendPulse was read without problems">
            Check for messages now
          </ActionButton>
          <span className="text-[12px] text-ink-muted">{props.lastCheck ? `Last check: ${props.lastCheck}` : "Not checked yet"}</span>
        </div>

        <p className="text-ink-muted">
          The words Foyer sends are under <a href="/settings/templates" className="font-medium text-ink hover:underline">Templates</a>, and when it sends them under{" "}
          <a href="/settings/auto-replies" className="font-medium text-ink hover:underline">Automatic replies</a>. Your business hours in Foyer are {props.hours}. Change them under{" "}
          <a href="/settings" className="font-medium text-ink hover:underline">Settings</a>.
        </p>

        <div className="space-y-2 border-t border-line pt-4">
          <p className="label">Answer within seconds (optional)</p>
          <p className="text-ink-muted">Without this, Foyer looks for new messages every time its background timer runs. Paste this address in SendPulse under Bot settings, Webhooks, and choose only incoming messages. Treat it like a password.</p>
          <CopyField value={props.webhookUrl} label="webhook address" />
          <ActionButton
            className="btn-secondary btn-sm"
            action={renewSendPulseWebhookAction}
            pendingText="Replacing…"
            successText="This is the new address. The old one no longer works."
            confirmText="Make a new address? The old one stops working at once. If SendPulse already has the old address, paste the new one there."
          >
            Make a new address
          </ActionButton>
        </div>

        <details className="border-t border-line pt-4">
          <summary className="cursor-pointer text-ink-muted">Replace the API key or disconnect</summary>
          <div className="mt-4 space-y-5">
            <KeyForm label="Replace key" />
            <ConfirmButton className="btn-danger btn-sm" confirmText="Disconnect SendPulse from Foyer? Conversations stay in Foyer, and WhatsApp on your phone keeps working." action={props.disconnect}>
              Disconnect
            </ConfirmButton>
          </div>
        </details>
      </div>
    </Panel>
  );
}

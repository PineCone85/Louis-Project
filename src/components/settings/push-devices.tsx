"use client";

import { useEffect, useState } from "react";
import { addPushDeviceAction, removePushDeviceAction, testPushDeviceAction } from "@/lib/actions/push";
import { ActionButton } from "@/components/ui/form-controls";
import { Panel } from "@/components/ui/primitives";

type Device = { id: string; endpoint: string; label: string; lastError: string | null; added: string };
type Support = "checking" | "ready" | "needs_home_screen" | "unsupported";

function isAppleMobile(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (isAppleMobile()) return "iPhone or iPad";
  if (ua.includes("Android")) return "Android phone";
  return ua.includes("Windows") ? "Windows computer" : ua.includes("Mac") ? "Mac" : "Computer";
}

export function PushDevices({ publicKey, devices }: { publicKey: string; devices: Device[] }) {
  const [support, setSupport] = useState<Support>("checking");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const capable = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!capable) return setSupport(isAppleMobile() ? "needs_home_screen" : "unsupported");
      const registration = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
      setEndpoint((await registration?.pushManager.getSubscription())?.endpoint ?? null);
      setSupport("ready");
    })();
  }, []);

  const thisDevice = devices.find((device) => device.endpoint === endpoint);

  async function turnOn() {
    setBusy(true);
    setError(null);
    try {
      if ((await Notification.requestPermission()) !== "granted") {
        setError("Notifications are blocked for Foyer. Allow them in your phone or browser settings, then try again.");
        return;
      }
      await navigator.serviceWorker.register("/sw.js");
      const registration = await navigator.serviceWorker.ready;
      // Start afresh, so an address left over from an earlier attempt is never reused.
      await (await registration.pushManager.getSubscription())?.unsubscribe();
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      const keys = subscription.toJSON().keys ?? {};
      setEndpoint(subscription.endpoint);
      const result = await addPushDeviceAction({ endpoint: subscription.endpoint, p256dh: keys.p256dh ?? "", auth: keys.auth ?? "", label: deviceLabel() });
      if (!result.ok) setError(result.error ?? "Something went wrong");
    } catch (cause) {
      console.error("[push] could not turn on notifications:", cause);
      setError("This device could not be set up for notifications. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(device: Device) {
    setBusy(true);
    setError(null);
    try {
      if (device.endpoint === endpoint) {
        const registration = await navigator.serviceWorker.getRegistration("/");
        await (await registration?.pushManager.getSubscription())?.unsubscribe();
        setEndpoint(null);
      }
      await removePushDeviceAction(device.id);
    } catch {
      setError("Could not turn off notifications. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Notifications on your phone">
      <div className="space-y-4 text-[13px]">
        <p className="text-ink-muted">
          Foyer sends a short summary to your phone at the times you choose: prospects who need a reply, possible matches, people with unread messages and follow-ups that are due. It shows numbers only, no names.
        </p>
        {support === "needs_home_screen" ? (
          <div className="rounded-md border border-sage-200 bg-sage-50 px-4 py-3 text-sage-900">
            <p className="font-medium">First add Foyer to your home screen:</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5">
              <li>Open this page in Safari and tap the Share button.</li>
              <li>Tap &ldquo;Add to Home Screen&rdquo;, then &ldquo;Add&rdquo;.</li>
              <li>Open Foyer from the new icon, sign in, and come back to this page.</li>
            </ol>
          </div>
        ) : null}
        {support === "unsupported" ? <p className="text-ink-muted">This browser cannot show notifications. Open this page in Chrome on your phone.</p> : null}
        {support === "ready" && !thisDevice ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void turnOn()}>
            {busy ? "Turning on…" : "Turn on for this device"}
          </button>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
        {devices.length > 0 ? (
          <ul className="divide-y divide-line rounded-md border border-line">
            {devices.map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span>
                  <span className="font-medium text-ink">{device.label || "Device"}</span>
                  <span className="text-ink-muted">
                    {device === thisDevice ? " · this device" : ""} · added {device.added}
                  </span>
                  {device.lastError ? <span className="block text-[12px] text-danger">Last message failed: {device.lastError}</span> : null}
                </span>
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <ActionButton action={() => testPushDeviceAction(device.id)} pendingText="Sending…" successText="Sent">
                    Send test
                  </ActionButton>
                  <button type="button" className="btn" disabled={busy} onClick={() => void remove(device)}>
                    Turn off
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Panel>
  );
}

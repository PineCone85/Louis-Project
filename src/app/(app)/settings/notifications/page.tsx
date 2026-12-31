import { PushDevices } from "@/components/settings/push-devices";
import { PushScheduleForm } from "@/components/settings/push-schedule-form";
import { PageBody } from "@/components/ui/primitives";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { getPushConfig } from "@/lib/push/send";
import { getSettings } from "@/lib/queries/settings";

export const dynamic = "force-dynamic";

export default async function NotificationSettingsPage() {
  const [config, devices, settings] = await Promise.all([getPushConfig(), db.query.pushDevices.findMany(), getSettings()]);
  return (
    <PageBody>
      <div className="max-w-3xl space-y-6">
        <PushDevices
          publicKey={config.publicKey}
          devices={devices.map((d) => ({ id: d.id, endpoint: d.endpoint, label: d.label, lastError: d.lastError, added: formatDate(d.createdAt, settings.timezone) }))}
        />
        <PushScheduleForm times={config.times} saturdayTimes={config.saturdayTimes} alertFailures={config.alertFailures} />
      </div>
    </PageBody>
  );
}

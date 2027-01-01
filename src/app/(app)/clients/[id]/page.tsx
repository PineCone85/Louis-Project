import Link from "next/link";
import { notFound } from "next/navigation";
import { isPast } from "date-fns";
import { Pencil } from "lucide-react";
import { archiveClientAction, deleteClientAction } from "@/lib/actions/clients";
import { CLIENT_TYPES, labelFor } from "@/lib/constants";
import { env } from "@/lib/env";
import { formatCurrency, formatDate, formatDateTime, fullName } from "@/lib/format";
import { listEmailAccounts } from "@/lib/email/accounts";
import { formatPhone } from "@/lib/phone";
import { getClient, getClientActivities, getClientMessages, getClientProperties, getUnfiledProperty24Messages } from "@/lib/queries/clients";
import { enquiredListings } from "@/lib/messaging/enquired-properties";
import { markClientMessagesRead } from "@/lib/queries/messages";
import { markNotificationsReadForClient } from "@/lib/queries/notifications";
import { listPropertiesBrief } from "@/lib/queries/properties";
import { tenantOwnerStageKeys } from "@/lib/pipeline";
import { getSettings, stagesFrom } from "@/lib/queries/settings";
import { listTemplates } from "@/lib/queries/templates";
import { whatsAppAvailable, whatsAppSenderOptions } from "@/lib/whatsapp/accounts";
import { getWhatsAppWindow } from "@/lib/whatsapp/send";
import { ActivityForm } from "@/components/clients/activity-form";
import { EnquiredProperties } from "@/components/clients/enquired-properties";
import { FollowUpForm } from "@/components/clients/follow-up-form";
import { LinkedProperties } from "@/components/clients/linked-properties";
import { PropertyLinks } from "@/components/clients/property-links";
import { RefreshCounts } from "@/components/clients/refresh-counts";
import { StageSelect } from "@/components/clients/stage-select";
import { Timeline } from "@/components/conversation/timeline";
import { ConfirmButton } from "@/components/ui/form-controls";
import { BackLink, DescriptionList, PageBody, PageHeader, Panel, StageChip, cx } from "@/components/ui/primitives";

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await getClient(id);
  if (!client) notFound();

  await Promise.all([markClientMessagesRead(client.id), markNotificationsReadForClient(client.id)]);

  const [linkedProperties, messages, activities, settings, emailAccounts, templates, propertyOptions, unfiledEnquiries] = await Promise.all([
    getClientProperties(client.id),
    getClientMessages(client.id),
    getClientActivities(client.id),
    getSettings(),
    listEmailAccounts(),
    listTemplates(),
    listPropertiesBrief(),
    getUnfiledProperty24Messages(client),
  ]);
  const currentProperties = linkedProperties.filter((item) => item.link.status !== "not_interested").map((item) => item.property);
  const enquired = enquiredListings([...messages, ...unfiledEnquiries], client, propertyOptions, linkedProperties.map((item) => item.property.id)).map((item) => ({
    messageId: item.messageId,
    title: item.values.title,
    detail: [item.address, item.values.reference, `enquired ${formatDate(item.sentAt, settings.timezone)}`].filter(Boolean).join(" · "),
    rental: item.values.listingType === "rental",
    known: item.known,
  }));
  // A tenant or owner without a property gets the prompt at the top; on small screens the side column is below the conversation.
  const needsProperty = currentProperties.length === 0 && tenantOwnerStageKeys(stagesFrom(settings)).includes(client.stage);
  const enquiredList = <EnquiredProperties clientId={client.id} clientName={fullName(client)} items={enquired} />;
  const phones = [client.phone, client.alternatePhone].filter((v): v is string => Boolean(v));
  const emails = [client.email, client.alternateEmail].filter((v): v is string => Boolean(v));
  const whatsappWindow = phones.length > 0 ? await getWhatsAppWindow(phones[0]) : null;
  const [whatsappSenders, whatsappReady] = await Promise.all([whatsAppSenderOptions(phones[0] ?? null), whatsAppAvailable()]);
  const followUpOverdue = client.nextFollowUpAt ? isPast(client.nextFollowUpAt) : false;
  const archiveAction = archiveClientAction.bind(null, client.id, !client.archivedAt);
  const deleteAction = deleteClientAction.bind(null, client.id);

  return (
    <>
      <RefreshCounts />
      <PageHeader
        eyebrow={<BackLink href="/clients">Clients</BackLink>}
        title={fullName(client)}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StageChip stage={client.stage} />
            <span>
              {labelFor(CLIENT_TYPES, client.clientType)}
              {client.source ? ` · ${client.source}` : ""} · Client since {formatDate(client.createdAt, settings.timezone)}
              {client.archivedAt ? " · Archived" : ""}
            </span>
          </span>
        }
        actions={
          <>
            <StageSelect clientId={client.id} stage={client.stage} />
            <Link href={`/clients/${client.id}/edit`} className="btn btn-secondary">
              <Pencil size={14} /> Edit
            </Link>
          </>
        }
      />
      <PageBody>
        {needsProperty ? (
          <section id="link-property" className="panel mb-6 scroll-mt-6 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <h2 className="panel-title">No property linked yet</h2>
                {enquired.length === 0 ? (
                  <p className="mt-1 text-[13px] text-ink-muted">Foyer found no Property24 enquiry from {fullName(client)}, so choose the property yourself.</p>
                ) : null}
              </div>
              <a href="#properties" className="btn btn-secondary btn-sm">
                Link one from Properties
              </a>
            </div>
            {enquiredList}
          </section>
        ) : null}
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <Timeline
              contact={{
                clientId: client.id,
                firstName: client.firstName,
                lastName: client.lastName,
                displayName: fullName(client),
                emails,
                phones,
              }}
              messages={messages}
              activities={activities}
              timezone={settings.timezone}
              emailSignature={settings.emailSignature}
              renderContext={{ agentName: settings.agentName, agencyName: settings.agencyName, agentPhone: settings.agentPhone, timezone: settings.timezone }}
              email={{ accounts: emailAccounts.map((a) => ({ id: a.id, provider: a.provider, emailAddress: a.emailAddress })), demo: env.demo }}
              whatsapp={{ configured: whatsappReady || env.demo, window: whatsappWindow, ...whatsappSenders }}
              ai={{ configured: env.anthropic.configured }}
              templates={templates}
            />
          </div>

          <div className="space-y-6">
            <Panel title="Follow-up">
              {client.nextFollowUpAt ? (
                <p className={cx("mb-3 text-[13px]", followUpOverdue ? "font-medium text-danger" : "text-ink")}>
                  {followUpOverdue ? "Overdue: " : "Due "}
                  {formatDateTime(client.nextFollowUpAt, settings.timezone)}
                </p>
              ) : (
                <p className="mb-3 text-[13px] text-ink-faint">No follow-up scheduled.</p>
              )}
              <FollowUpForm clientId={client.id} current={client.nextFollowUpAt} timezone={settings.timezone} />
            </Panel>

            <Panel title="Details">
              <DescriptionList
                items={[
                  {
                    label: currentProperties.length > 1 ? "Linked properties" : "Linked property",
                    value: <LinkedProperties items={currentProperties} empty="No property linked" />,
                  },
                  { label: "Email", value: client.email ? <a href={`mailto:${client.email}`} className="hover:underline">{client.email}</a> : null },
                  { label: "Alternate email", value: client.alternateEmail },
                  { label: "Mobile", value: client.phone ? <a href={`tel:${client.phone}`} className="hover:underline">{formatPhone(client.phone)}</a> : null },
                  { label: "Alternate phone", value: client.alternatePhone ? formatPhone(client.alternatePhone) : null },
                  {
                    label: "Budget",
                    value:
                      client.budgetMin || client.budgetMax
                        ? `${client.budgetMin ? formatCurrency(client.budgetMin, settings.currency) : "Up to"}${client.budgetMax ? ` – ${formatCurrency(client.budgetMax, settings.currency)}` : "+"}`
                        : null,
                  },
                  { label: "Preferred areas", value: client.preferredAreas },
                  { label: "Last contact", value: client.lastContactAt ? formatDateTime(client.lastContactAt, settings.timezone) : null },
                  { label: "In stage since", value: formatDate(client.stageChangedAt, settings.timezone) },
                ]}
              />
              {client.requirements ? (
                <div className="mt-4">
                  <div className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">Requirements</div>
                  <p className="mt-0.5 text-[13px] whitespace-pre-line text-ink">{client.requirements}</p>
                </div>
              ) : null}
              {client.notes ? (
                <div className="mt-4">
                  <div className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">Notes</div>
                  <p className="mt-0.5 text-[13px] whitespace-pre-line text-ink">{client.notes}</p>
                </div>
              ) : null}
            </Panel>

            <div id="properties" className="scroll-mt-6">
              <Panel title={`Properties (${linkedProperties.length})`} padded={false}>
                <PropertyLinks clientId={client.id} items={linkedProperties} options={propertyOptions} currency={settings.currency} timezone={settings.timezone} />
                {needsProperty || enquired.length === 0 ? null : <div className="border-t border-line">{enquiredList}</div>}
              </Panel>
            </div>

            <Panel title="Log activity">
              <ActivityForm clientId={client.id} />
            </Panel>

            <Panel title="Manage">
              <div className="flex flex-wrap items-center gap-2">
                <ConfirmButton
                  className="btn-secondary btn-sm"
                  confirmText={client.archivedAt ? "Restore this client to the active list?" : "Archive this client? They will be hidden from lists and the pipeline but nothing is deleted."}
                  action={archiveAction}
                >
                  {client.archivedAt ? "Restore client" : "Archive client"}
                </ConfirmButton>
                <ConfirmButton className="btn-danger btn-sm" confirmText="Permanently delete this client and their notes and messages? This cannot be undone." action={deleteAction}>
                  Delete client
                </ConfirmButton>
              </div>
            </Panel>
          </div>
        </div>
      </PageBody>
    </>
  );
}

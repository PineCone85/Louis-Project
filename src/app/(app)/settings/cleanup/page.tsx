import { CleanupList } from "@/components/settings/cleanup-list";
import { EmptyState, PageBody, Panel } from "@/components/ui/primitives";
import { listCleanupCandidates } from "@/lib/queries/cleanup";

export const dynamic = "force-dynamic";

export default async function CleanupSettingsPage() {
  const candidates = await listCleanupCandidates();
  return (
    <PageBody>
      <div className="max-w-3xl">
        <Panel title="Clients added automatically from email">
          <p className="mb-4 text-[13px] text-ink-muted">
            Before Foyer was changed to add only Property24 enquirers, it added everyone who emailed you. These clients came from that and nothing has been
            done with them: no phone number, notes, WhatsApp, property, or reply from you. Tick the ones to delete. Their emails stay in your inbox. Property24 tenants
            and clients you added yourself never appear here.
          </p>
          {candidates.length === 0 ? <EmptyState title="Nothing to clean up" description="No automatically added clients are waiting for review." /> : <CleanupList candidates={candidates} />}
        </Panel>
      </div>
    </PageBody>
  );
}

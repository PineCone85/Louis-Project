import Link from "next/link";
import { dismissAllDraftsAction } from "@/lib/actions/drafts";
import { withSignature } from "@/lib/auto-reply/render";
import { listPendingDrafts } from "@/lib/queries/drafts";
import { getSettings } from "@/lib/queries/settings";
import { DraftCard } from "@/components/drafts/draft-card";
import { EmptyState, PageBody, PageHeader } from "@/components/ui/primitives";

export const metadata = { title: "Drafts" };

export default async function DraftsPage() {
  const [settings, drafts] = await Promise.all([getSettings(), listPendingDrafts()]);
  return (
    <>
      <PageHeader
        title="Drafts"
        description={
          drafts.length > 0
            ? `${drafts.length} message${drafts.length === 1 ? "" : "s"} waiting for you to review and send.`
            : "Emails to people who fit a new rental, and messages your workflows draft, appear here for review. Nothing is sent without you."
        }
        actions={
          drafts.length > 1 ? (
            <form action={dismissAllDraftsAction}>
              <button type="submit" className="btn btn-secondary">
                Dismiss all
              </button>
            </form>
          ) : null
        }
      />
      <PageBody>
        {drafts.length === 0 ? (
          <div className="panel">
            <EmptyState
              title="No drafts waiting"
              description={
                <>
                  When you add a rental that fits someone in &ldquo;Did not rent&rdquo;, an email to them appears here. You can also set up a workflow with an <span className="font-medium text-ink">AI: draft a message</span> action under{" "}
                  <Link href="/settings/workflows" className="font-medium text-ink hover:underline">
                    Settings › Workflows
                  </Link>
                  , for example one that introduces every new listing to the clients it fits.
                </>
              }
            />
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {drafts.map((draft) => (
              <DraftCard key={draft.id} draft={draft} initialBody={draft.channel === "email" ? withSignature(draft.body, settings.emailSignature) : draft.body} timezone={settings.timezone} />
            ))}
          </div>
        )}
      </PageBody>
    </>
  );
}

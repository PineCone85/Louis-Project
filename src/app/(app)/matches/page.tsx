import Link from "next/link";
import { requireSession } from "@/lib/auth/session";
import { propertyValuesFromEnquiry } from "@/lib/email/property24";
import { formatCurrency, formatDate, fullName } from "@/lib/format";
import { missingForMatching } from "@/lib/messaging/rental-match";
import { matchesOverview, type MatchedPerson, type MatchedRental } from "@/lib/messaging/rental-suggestions";
import { getSettings } from "@/lib/queries/settings";
import { RefreshPage } from "@/components/shell/refresh-page";
import { Avatar, EmptyState, PageBody, PageHeader, Panel } from "@/components/ui/primitives";

export const metadata = { title: "Matches" };

/** What the person is looking for: what the agent filled in, otherwise their latest enquiry. */
function wishes({ client, latest }: MatchedPerson, currency: string, timezone: string): string {
  const listing = latest ? propertyValuesFromEnquiry(latest.enquiry) : null;
  const own = [client.preferredAreas, client.budgetMax ? `up to ${formatCurrency(client.budgetMax, currency)}` : null, client.requirements].filter(Boolean).join(" · ");
  const asked = listing
    ? `Asked about ${[latest?.enquiry.propertyAddress ?? listing.title, listing.price ? formatCurrency(listing.price, currency) : null, listing.bedrooms ? `${listing.bedrooms} bed` : null].filter(Boolean).join(" · ")} on ${formatDate(latest!.sentAt, timezone)}`
    : null;
  return [asked, own ? `Looking for ${own}` : null].filter(Boolean).join(". ") || "No Property24 enquiry found. Fill in a maximum budget and preferred areas on their page to match them.";
}

function EmailState({ person, rental }: { person: MatchedPerson; rental: MatchedRental }) {
  if (rental.draft?.status === "pending") {
    return (
      <Link href={`/drafts#draft-${rental.draft.id}`} className="btn btn-primary btn-sm">
        Check and send
      </Link>
    );
  }
  const text =
    rental.draft?.status === "sent"
      ? "Email sent"
      : rental.draft
        ? "Dismissed"
        : person.client.noSuggestions
          ? "Doesn’t want emails"
          : person.client.email || person.client.alternateEmail
            ? "No email prepared"
            : "No email address";
  return <span className="badge badge-neutral">{text}</span>;
}

export default async function MatchesPage() {
  // Opening this page prepares missing emails, so it checks the session itself.
  await requireSession();
  const [settings, overview] = await Promise.all([getSettings(), matchesOverview()]);
  const { people, incomplete, rentalCount, added } = overview;
  const withMatch = people.filter((person) => person.rentals.length > 0);
  const without = people.filter((person) => person.rentals.length === 0);

  const personHeading = (person: MatchedPerson) => (
    <div className="flex items-start gap-3">
      <Avatar name={fullName(person.client)} size="sm" />
      <div className="min-w-0">
        <Link href={`/clients/${person.client.id}`} className="text-[14px] font-semibold text-ink hover:underline">
          {fullName(person.client)}
        </Link>
        <p className="mt-0.5 text-[12px] text-ink-muted">{wishes(person, settings.currency, settings.timezone)}</p>
      </div>
    </div>
  );

  return (
    <>
      {added > 0 ? <RefreshPage /> : null}
      <PageHeader title="Matches" description="People who did not rent, with the available rentals that fit them. Nothing is sent until you click Send." />
      <PageBody>
        <div className="mx-auto max-w-3xl space-y-4">
          {incomplete.length > 0 ? (
            <div className="panel px-5 py-4 text-[13px] text-ink-muted">
              <p className="font-medium text-ink">These rentals can’t be matched yet because something is missing:</p>
              <ul className="mt-1 space-y-0.5">
                {incomplete.map((property) => (
                  <li key={property.id}>
                    <Link href={`/properties/${property.id}/edit`} className="text-ink hover:underline">
                      {property.title}
                    </Link>
                    : fill in the {missingForMatching(property).join(" and ")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {people.length === 0 ? (
            <div className="panel">
              <EmptyState title="Nobody to match" description="Move someone to the “Did not rent” stage in Pipeline, and the rentals that fit them appear here." />
            </div>
          ) : withMatch.length === 0 ? (
            <div className="panel">
              <EmptyState
                title="No matches right now"
                description={rentalCount === 0 ? "None of your properties is both “To rent” and “Available”." : "None of your available rentals fits someone who did not rent."}
              />
            </div>
          ) : null}

          {withMatch.map((person) => (
            <section key={person.client.id} className="panel overflow-hidden">
              <div className="border-b border-line px-5 py-4">{personHeading(person)}</div>
              <ul className="divide-y divide-line">
                {person.rentals.map((rental) => (
                  <li key={rental.property.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <Link href={`/properties/${rental.property.id}`} className="text-[13px] font-medium text-ink hover:underline">
                        {rental.property.title}
                      </Link>
                      <p className="mt-0.5 text-[12px] text-ink-muted">Fits: {rental.reasons.join(", ")}</p>
                    </div>
                    <EmailState person={person} rental={rental} />
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {without.length > 0 ? (
            <Panel title={`No rental fits yet (${without.length})`} padded={false}>
              <ul className="divide-y divide-line">
                {without.map((person) => (
                  <li key={person.client.id} className="px-5 py-3">
                    {personHeading(person)}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
      </PageBody>
    </>
  );
}

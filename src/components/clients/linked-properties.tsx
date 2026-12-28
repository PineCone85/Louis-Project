import Link from "next/link";
import { House } from "lucide-react";
import type { ReactNode } from "react";
import type { LinkedProperty } from "@/lib/queries/clients";

/** The properties a tenant or owner is linked to, for cards, table cells and the details panel. */
export function LinkedProperties({ items, max = items.length, empty }: { items: LinkedProperty[]; max?: number; empty?: ReactNode }) {
  if (items.length === 0) return empty ? <p className="text-[12px] text-ink-faint">{empty}</p> : null;
  const hidden = items.length - max;
  return (
    <ul className="space-y-1.5">
      {items.slice(0, max).map((property) => {
        const location = [property.address, property.suburb].filter(Boolean).join(", ");
        return (
          <li key={property.id} className="flex min-w-0 items-start gap-1.5 text-[12px]">
            <House size={13} className="mt-0.5 shrink-0 text-sage-600" aria-hidden />
            <span className="min-w-0">
              <Link href={`/properties/${property.id}`} className="block font-medium break-words text-ink hover:underline">
                {property.title}
              </Link>
              {location && location !== property.title ? <span className="block break-words text-ink-muted">{location}</span> : null}
            </span>
          </li>
        );
      })}
      {hidden > 0 ? <li className="text-[12px] text-ink-muted">and {hidden} more</li> : null}
    </ul>
  );
}

const PROPERTY24_URL = /https?:\/\/(?:www\.)?property24\.com\/[^\s<>"')\]]+/i;

/** The first Property24 link in a message, or null. */
export function property24Link(text: string | null | undefined): string | null {
  return text?.match(PROPERTY24_URL)?.[0].replace(/[.,;:!?]+$/, "") ?? null;
}

/** A listing on Property24, Private Property or Rize. An agent's own page is not a listing. */
const LISTING_LINK = /(?<![\w.@-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:property24\.com|privateproperty\.co\.za|rize\.co\.za)\/(?!agents?\b|contact|about)[^\s<>"')\]]{3,}/i;

/** The first link to a property in a message, or null. */
export function propertyLink(text: string | null | undefined): string | null {
  return text?.match(LISTING_LINK)?.[0].replace(/[.,;:!?]+$/, "") ?? null;
}

/** Enough by itself. English and Afrikaans. */
const CLEAR =
  /property\s?24|\bp24\b|private\s?property|\bweb ?ref\b|\blisting\b|\bto let\b|\b(?:to|for) rent\b|\bte huur\b|\bfor sale\b|\bte koop\b|\bstill available\b|\bis (?:this|it|the [\w ]{1,25}) available\b|\bnog beskikbaar\b|\b(?:arrange|book|schedule|come|reël) (?:for )?(?:a |an |'n )?(?:viewing|besigtiging)\b/i;

const DWELLING =
  /\b(?:property|properties|apartments?|flats?|townhouses?|houses?|duplex|units?|bachelor|studio|bed(?:room)?s?|place|eiendom(?:me)?|woonstel(?:le)?|huis(?:e)?|meenthuis(?:e)?|eenheid|slaapkamers?)\b/i;
const INTEREST =
  /\b(?:interested|enquir\w*|inquir\w*|available|availability|view(?:ing)?|rent(?:al|ing)?|looking for|advert\w*|deposit|move in|belangstel\w*|beskikbaar|besigtig\w*|huur|soek|navraag|advertensie|intrek)\b/i;

/** Owners and sitting tenants also mention properties. Theirs is not an enquiry. */
const NOT_AN_ENQUIRY =
  /\b(?:rent(?:ing)? (?:it |them )?out|sell(?:ing)? my|my (?:own )?(?:property|properties|flat|apartment|house|townhouse|unit|tenants?|lease)|our (?:property|flat|house|unit|tenants?|lease)|my (?:eiendom|woonstel|huis|meenthuis|eenheid|huurders?)|ons (?:eiendom|woonstel|huis|huurders?)|uitverhuur|already (?:rented|let|sold)|reeds (?:verhuur|verkoop)|not interested|nie belangstel|(?:geyser|leak\w*|burst|plumber|maintenance))\b/i;

/** True when a message reads like someone asking about a property to rent or buy. Plain word matching, no AI. */
export function mentionsProperty(text: string | null | undefined): boolean {
  if (!text) return false;
  if (propertyLink(text)) return true;
  if (NOT_AN_ENQUIRY.test(text)) return false;
  return CLEAR.test(text) || (DWELLING.test(text) && INTEREST.test(text));
}

export function wantsToBuy(text: string): boolean {
  return /property24\.com\/for-sale|\bfor sale\b|\bte koop\b|\b(?:buy|buying|purchase|koop)\b/i.test(text);
}

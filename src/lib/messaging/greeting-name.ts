/** Titles, nicknames and status phrases (English and Afrikaans). Some are real names too; "Hi there" is then still fine. */
const NOT_A_FIRST_NAME = new Set(
  (
    "mr mrs ms miss dr prof sir madam pastor rev oom tannie tant aunty uncle bra sis the my me i just only not no hi hello hey " +
    "mom mum mommy mama ma dad daddy papa pa ouma oupa gogo wife hubby husband baby babe bae boss king queen prince princess " +
    "angel honey sugar sweetie lovely beautiful handsome gorgeous sexy blessed god jesus love life happy smile busy " +
    "available whatsapp user unknown private anonymous admin info phone cell mobile test"
  ).split(" "),
);

/** A profile with one of these anywhere belongs to a business. */
const BUSINESS = new Set(
  (
    "office sales reception support pty ltd cc inc properties property realty estates estate rentals letting agency group services service " +
    "solutions trading enterprise enterprises construction plumbing electrical cleaning transport logistics security salon foods kitchen " +
    "store shop consulting consultants projects holdings events photography designs studio motors auto tours lodge school company"
  ).split(" "),
);

/**
 * The first name to greet someone by, from the name on their WhatsApp profile, or null when it does not
 * read like a real name: empty, a number, with an emoji or symbols, a nickname or a business.
 */
export function greetingName(profileName: string | null | undefined): string | null {
  const name = (profileName ?? "").normalize("NFC").replace(/’/g, "'").replace(/\s+/g, " ").trim();
  // Letters, and the marks found in names. Initials such as "Thandi M." are fine.
  if (!/^\p{L}[\p{L}\p{M}' .-]*$/u.test(name)) return null;
  const words = name.split(" ");
  const lower = words.map((word) => word.toLowerCase().replace(/\.$/, ""));
  if (words.length > 5 || NOT_A_FIRST_NAME.has(lower[0]) || lower.some((word) => BUSINESS.has(word))) return null;
  const first = words[0];
  if (!/^\p{L}[\p{L}\p{M}'-]{1,19}$/u.test(first) || /['-]$/.test(first)) return null;
  const plain = first.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  // "JP" and "Mzz" are initials or nicknames; "Xoooo" is not a name either.
  if (!/[aeiouy]/.test(plain) || /(.)\1\1/.test(plain)) return null;
  // Tidy THANDI and thandi, but leave McKenzie and DeWet alone.
  if (first !== first.toUpperCase() && first !== first.toLowerCase()) return first;
  return first.toLowerCase().replace(/(^|[-'])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

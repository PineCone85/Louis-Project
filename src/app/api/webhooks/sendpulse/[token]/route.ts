import { after, NextResponse, type NextRequest } from "next/server";
import { decryptSecret, safeEqual } from "@/lib/crypto";
import { getSendPulseAccount, syncSendPulse } from "@/lib/sendpulse/sync";

export const maxDuration = 60;

/**
 * SendPulse calls this when a message arrives. Its calls are not signed, so the address holds a secret and the contents
 * are ignored: the call only tells Foyer to fetch new messages now instead of at the next timer run.
 */
export async function POST(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const account = await getSendPulseAccount();
  if (!account?.webhookTokenEnc || !safeEqual(decryptSecret(account.webhookTokenEnc), token)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (account.mode !== "off") {
    after(async () => {
      const first = await syncSendPulse();
      if (!first.ran || first.created > 0) return;
      // The call can arrive just before the message can be read.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await syncSendPulse();
    });
  }
  return NextResponse.json({ ok: true });
}

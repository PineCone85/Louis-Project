import { describe, expect, it } from "vitest";
import { describeHours } from "@/lib/business-hours";
import { ruleMatches } from "@/lib/auto-reply/engine";
import { greetingName } from "@/lib/messaging/greeting-name";
import { mentionsProperty, property24Link, propertyLink, wantsToBuy } from "@/lib/messaging/property-mention";
import { listOf, parseBot, parseChat, parseMessage, type SendPulseMessage } from "@/lib/sendpulse/parse";
import { STARTER_REPLIES } from "@/lib/sendpulse/starter";
import { SENDPULSE_TEXT_LIMIT } from "@/lib/sendpulse/client";
import { agentWroteBefore, phoneAutomaticIds } from "@/lib/sendpulse/sync";
import { replyGate } from "@/lib/whatsapp/accounts";

describe("SendPulse answers", () => {
  it("reads bots, chats and lists in the documented variants", () => {
    expect(parseBot({ id: "b1", channel_data: { name: "Louis", phone: 27764022877 }, status: 3 })).toEqual({ id: "b1", name: "Louis", phone: "+27764022877", active: true });
    expect(listOf({ success: true, data: [{ id: 1 }] })).toHaveLength(1);
    expect(listOf({ data: { list: [{ id: 1 }], total: 1 } })).toHaveLength(1);
    expect(listOf({ data: false })).toEqual([]);
    const chat = parseChat({ contact: { id: "c1", channel_data: { name: "Thandi", phone: "27821234567" }, last_activity_at: "2027-01-01T14:22:00+02:00" }, inbox_last_message: { created_at: "2027-01-01T12:25:00Z" } });
    expect(chat).toEqual({ contactId: "c1", phone: "+27821234567", name: "Thandi", lastAt: new Date("2027-01-01T12:25:00Z") });
    expect(parseChat({ contact: { id: "c1", channel_data: {} } })).toBeNull();
  });

  const base = { id: "m1", created_at: "2027-01-01T12:22:00+00:00", direction: 1, status: 1 };
  const text = (raw: Record<string, unknown>) => {
    const message = parseMessage({ ...base, ...raw });
    return message && !("unreadable" in message) ? message.text : message;
  };

  it("reads the text of a message wherever it is put", () => {
    expect(text({ data: { text: "Test 1" } })).toBe("Test 1");
    expect(text({ type: "text", data: { type: "text", text: { body: "Test 1" } } })).toBe("Test 1");
    expect(text({ data: { channel_data: { message: { type: "text", text: { body: "Test 1" } } } } })).toBe("Test 1");
    expect(text({ data: { type: "image", image: { id: "x", caption: "The lounge" } } })).toBe("[Photo] The lounge");
    expect(text({ data: { type: "audio", audio: { id: "x" } } })).toMatch(/^\[Voice message\]/);
  });

  it("reads the example from SendPulse's reference", () => {
    const raw = { id: "60c9d4b8e0f3b2a1c4d5e6f9", data: { message_id: "wamid.HBg", type: "text", text: { body: "hello" } }, type: "text", direction: 2, status: 3, channel: "echo", created_at: "2020-12-11T21:00:00.000Z" };
    expect(parseMessage(raw)).toEqual({ id: "60c9d4b8e0f3b2a1c4d5e6f9", direction: "outbound", type: "text", text: "hello", source: "echo", status: "delivered", at: new Date("2020-12-11T21:00:00Z") });
    expect(parseChat({ contact: { id: "c1", channel_data: { user_id: "ZA.1", phone: null, name: "Hidden" } }, inbox_last_message: null })).toBeNull();
    expect(parseMessage({ ...raw, type: "revoke", data: [] })).toBeNull();
  });

  it("skips chat events and describes what it cannot read without giving away the content", () => {
    expect(parseMessage({ ...base, type: "operator_note", data: { text: "private" } })).toBeNull();
    const odd = parseMessage({ ...base, data: { something: { secret: "082 000 0000" } } });
    expect(odd).toHaveProperty("unreadable");
    expect(JSON.stringify(odd)).not.toContain("082");
    expect(parseMessage({ ...base, direction: undefined, data: { text: "hi" } })).toHaveProperty("unreadable");
  });
});

const msg = (id: string, direction: "inbound" | "outbound", at: string, source: string | null = null): SendPulseMessage => ({ id, direction, type: "text", text: id, source, status: "sent", at: new Date(at) });

describe("who wrote before", () => {
  const chat = [msg("in1", "inbound", "2027-01-01T12:22:00Z"), msg("away", "outbound", "2027-01-01T12:22:02Z", "echo"), msg("typed", "outbound", "2027-01-01T12:25:00Z", "echo"), msg("in2", "inbound", "2027-01-01T12:30:00Z")];
  it("tells the phone's own away message from one the agent typed", () => {
    const automatic = phoneAutomaticIds(chat);
    expect([...automatic]).toEqual(["away"]);
    expect(agentWroteBefore(chat, chat[0], automatic, new Set())).toBe(false);
    expect(agentWroteBefore(chat, chat[3], automatic, new Set())).toBe(true);
    expect(agentWroteBefore(chat, chat[3], automatic, new Set(["typed"]))).toBe(false);
  });
});

describe("the off, test and live switch", () => {
  const account = { provider: "sendpulse" as const, mode: "test" as const, testPhones: ["+27790000000"] };
  it("only lets the test phone through until it is on for everyone", () => {
    expect(replyGate(account, "+27790000000")).toBe("test");
    expect(replyGate(account, "+27821234567")).toBe("blocked");
    expect(replyGate({ ...account, mode: "off" }, "+27790000000")).toBe("blocked");
    expect(replyGate({ ...account, mode: "live" }, "+27821234567")).toBe("live");
    expect(replyGate({ ...account, provider: "meta" }, "+27821234567")).toBe("open");
  });
});

describe("messages about a property", () => {
  it.each([
    "Hi, I would like to enquire about https://www.property24.com/to-rent/equestria/pretoria/gauteng/1234/116000001.",
    "Good day, is this still available?",
    "Hi I'm interested in the 2 bedroom in Equestria",
    "Is the flat in Langeberg available?",
    "Hallo, is die woonstel nog beskikbaar?",
    "Can I book a viewing for Saturday",
    "I'm looking for a townhouse to rent",
  ])("counts: %s", (text) => expect(mentionsProperty(text)).toBe(true));

  it.each([
    "Hi",
    "Are you available for a call tomorrow?",
    "My flat is already rented, thank you",
    "I want to rent out my townhouse",
    "The geyser in the unit burst, when can someone view it",
    "Ek wil my huis verhuur, is jy beskikbaar?",
    "See you at the braai",
    "",
  ])("does not count: %s", (text) => expect(mentionsProperty(text)).toBe(false));

  it("finds the listing link", () => {
    expect(property24Link("See https://www.property24.com/to-rent/a/b/c/1/116000001.")).toBe("https://www.property24.com/to-rent/a/b/c/1/116000001");
    expect(wantsToBuy("https://www.property24.com/for-sale/a/b/c/1/2")).toBe(true);
    expect(wantsToBuy("looking to rent")).toBe(false);
  });
});

describe("property links", () => {
  it.each([
    "https://www.property24.com/to-rent/a/b/c/1/116000001",
    "Is it available? www.property24.com/for-sale/a/b/c/1/2.",
    "https://www.privateproperty.co.za/to-rent/gauteng/T123",
    "https://www.rize.co.za/property/12345",
  ])("is one: %s", (text) => expect(propertyLink(text)).not.toBeNull());

  it.each(["Is the flat still available?", "I saw it on property24.com", "https://www.rize.co.za/agent-louis-pfuhl", "https://notproperty24.com/to-rent/1", "https://maps.app.goo.gl/abc", "", null])(
    "is not one: %s",
    (text) => expect(propertyLink(text)).toBeNull(),
  );

  it("are answered in business hours only, and not for owners", () => {
    const at = (bodyText: string, sentAt: string, client: unknown = null) =>
      ruleMatches(
        { enabled: true, channel: "whatsapp", applyTo: "all", stages: [], triggerType: "property_enquiry" } as never,
        {
          channel: "whatsapp",
          message: { bodyText, sentAt: new Date(sentAt) },
          client,
          settings: { timezone: "Africa/Johannesburg", businessHours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "17:30", overrides: { "5": { start: "08:30", end: "13:00" } } } },
        } as never,
      );
    const link = "https://www.property24.com/to-rent/a/b/c/1/116000001";
    expect(at(link, "2027-01-04T08:00:00Z")).toBe(true);
    expect(at("Is the flat still available?", "2027-01-04T08:00:00Z")).toBe(false);
    expect(at(link, "2027-01-04T16:00:00Z")).toBe(false);
    expect(at(link, "2027-01-08T11:30:00Z")).toBe(false);
    expect(at(link, "2027-01-04T08:00:00Z", { clientType: "landlord", stage: "x" })).toBe(false);
    expect(at(link, "2027-01-04T08:00:00Z", { clientType: "tenant", stage: "x" })).toBe(true);
  });

  it("can be required by any rule", () => {
    const matches = (bodyText: string, propertyLinkOnly: boolean) =>
      ruleMatches({ enabled: true, channel: "whatsapp", applyTo: "all", stages: [], triggerType: "any", propertyLinkOnly } as never, { channel: "whatsapp", message: { bodyText }, client: null } as never);
    expect(matches("hello", false)).toBe(true);
    expect(matches("hello", true)).toBe(false);
    expect(matches("https://www.property24.com/to-rent/a/b/c/1/116000001", true)).toBe(true);
  });
});

describe("the name in the greeting", () => {
  it.each([
    ["Thandi Mokoena", "Thandi"],
    ["THANDI", "Thandi"],
    ["jan van der merwe", "Jan"],
    ["Anne-Marie", "Anne-Marie"],
    ["Zoë K.", "Zoë"],
    ["Mary King", "Mary"],
    ["McKenzie", "McKenzie"],
  ])("%s", (profile, name) => expect(greetingName(profile)).toBe(name));

  it.each(["", null, "🌸", "Lerato 🌸", ".", "~", "JP", "J", "+27 82 123 4567", "Mr Smith", "Mommy of 2", "xoxo123", "Pretoria Plumbing", "Heyyyy", "Only God can judge me"])(
    "not usable: %s",
    (profile) => expect(greetingName(profile)).toBeNull(),
  );
});

it("starter replies fit in one SendPulse message", () => {
  for (const reply of STARTER_REPLIES) expect(reply.body.length).toBeLessThan(SENDPULSE_TEXT_LIMIT - 50);
});

it("describes the business hours", () => {
  expect(describeHours({ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:30", overrides: { "5": { start: "08:30", end: "13:00" } } })).toBe("Mon-Thu 09:00 - 17:30, Fri 08:30 - 13:00");
});

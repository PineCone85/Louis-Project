import { describe, expect, it } from "vitest";
import { buildSummary, dueSlot, isQuietTime, pushSubject, secondsToLive, type WaitingItem } from "@/lib/push/schedule";

const config = { times: ["10:00", "13:00"], saturdayTimes: ["08:00"] };
const at = (iso: string) => dueSlot(new Date(iso), config, "Africa/Johannesburg");

describe("break-time summaries", () => {
  it("are due from their local time until half an hour later", () => {
    expect(at("2026-12-31T07:59:00Z")).toBeNull();
    expect(at("2026-12-31T08:00:00Z")).toBe("2026-12-31 10:00");
    expect(at("2026-12-31T08:29:00Z")).toBe("2026-12-31 10:00");
    expect(at("2026-12-31T08:30:00Z")).toBeNull();
    expect(at("2026-12-31T11:02:00Z")).toBe("2026-12-31 13:00");
    expect(at("2027-01-02T08:00:00Z")).toBeNull(); // Saturday has its own times
    expect(at("2027-01-02T06:00:00Z")).toBe("2027-01-02 08:00");
  });

  it("never come on Sunday, and neither do failures, which wait for Monday's first summary", () => {
    const tz = "Africa/Johannesburg";
    const quiet = (iso: string) => isQuietTime(new Date(iso), config, tz);
    for (let hour = 0; hour < 24; hour += 1) {
      const sunday = new Date(Date.UTC(2027, 0, 2, 22 + hour)); // Saturday 22:00 UTC is Sunday 00:00 in South Africa
      expect(dueSlot(sunday, { times: [`${String(hour).padStart(2, "0")}:00`], saturdayTimes: [] }, tz)).toBeNull();
      expect(isQuietTime(sunday, config, tz)).toBe(true);
    }
    expect(quiet("2027-01-01T21:59:00Z")).toBe(false); // Friday 23:59
    expect(quiet("2027-01-01T22:00:00Z")).toBe(true); // Saturday 00:00: only the summary comes
    expect(quiet("2027-01-02T21:59:00Z")).toBe(true);
    expect(quiet("2027-01-04T07:59:00Z")).toBe(true); // Monday 09:59, before the 10:00 summary
    expect(quiet("2027-01-04T08:00:00Z")).toBe(false);
    // A phone that is off late on Saturday does not get the message on Sunday.
    expect(secondsToLive(new Date("2027-01-02T21:30:00Z"), tz)).toBe(30 * 60);
    expect(secondsToLive(new Date("2027-01-02T10:00:00Z"), tz)).toBe(7200);
  });

  const items: WaitingItem[] = [
    { kind: "client", key: "a" },
    { kind: "prospect", key: "b" },
    { kind: "prospect", key: "c" },
    { kind: "match", key: "d" },
  ];

  it("lists what waits, most urgent first", () => {
    expect(buildSummary(items, { slot: null, keys: [] }, "2026-12-31 10:00")).toEqual({ body: "2 prospects need a reply\n1 possible match\n1 person with unread messages", url: "/" });
    expect(buildSummary([items[3]], { slot: null, keys: [] }, "2026-12-31 10:00")?.url).toBe("/matches");
  });

  it("stay quiet when nothing waits or nothing was added that day", () => {
    const last = { slot: "2026-12-31 10:00", keys: ["a", "b", "c", "d"] };
    expect(buildSummary([], last, "2026-12-31 13:00")).toBeNull();
    expect(buildSummary(items.slice(0, 2), last, "2026-12-31 13:00")).toBeNull();
    expect(buildSummary([...items, { kind: "client", key: "a2" }], last, "2026-12-31 13:00")).not.toBeNull();
    expect(buildSummary(items, last, "2027-01-01 10:00")).not.toBeNull();
  });

  it("name a contact address that push services accept, whatever the app address is set to", () => {
    const host = "foyer.example.com";
    expect(pushSubject("https://foyer.example.com", undefined)).toBe("https://foyer.example.com");
    for (const wrong of ["http://localhost:3000", "https://localhost:3000", "foyer.example.com", ""]) {
      expect(pushSubject(wrong, host)).toBe("https://foyer.example.com");
      expect(pushSubject(wrong, undefined)).toBe("mailto:foyer@example.com");
    }
  });
});

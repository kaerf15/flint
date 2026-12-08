import { describe, expect, it } from "vitest";
import type { ReceiptDetail, ReceiptRecipient, ReceiptStatus } from "@flint/core";
import { eventLabel, eventLine, firstCountedOpen, receiptMarker, receiptTone, recipientStatusLine, summaryOf } from "./receiptText";

const NOW = new Date(2026, 9, 25, 18, 0).getTime();
const at = (h: number, m: number, day = 25) => new Date(2026, 9, day, h, m).getTime();

function recipient(status: ReceiptStatus, over: Partial<ReceiptRecipient> = {}): ReceiptRecipient {
  return { email: "c@x.test", name: "Carla", status, firstOpenAt: null, lastOpenAt: null, openCount: 0, repliedAt: null, note: null, possiblyForwarded: false, ...over };
}
const detail: ReceiptDetail = {
  trackedId: 1, sentAt: at(9, 0),
  recipients: [],
  events: [
    { at: at(16, 5), email: "c@x.test", kind: "prefetch", client: "Apple Mail", device: null, location: null, counted: false },
    { at: at(15, 52), email: "C@x.test", kind: "open", client: "Gmail", device: "iPhone", location: "San Jose", counted: true },
  ],
};

describe("receipt status text", () => {
  it("covers every status", () => {
    const statuses: ReceiptStatus[] = ["sent", "opened", "replied", "unknowable", "untracked"];
    const lines = statuses.map((s) => recipientStatusLine(recipient(s), detail, NOW));
    expect(new Set(lines).size).toBe(statuses.length);
    expect(statuses.map(receiptTone)).toEqual(["muted", "ok", "ok", "warn", "muted"]);
  });

  it("opened shows time, client and place", () => {
    const r = recipient("opened", { firstOpenAt: at(15, 52) });
    expect(recipientStatusLine(r, detail, NOW)).toBe("已于 15:52 打开 · Gmail · San Jose");
  });

  it("opened on an earlier day names the day and flags forwards", () => {
    const r = recipient("opened", { firstOpenAt: at(15, 52, 22), possiblyForwarded: true });
    expect(recipientStatusLine(r, null, NOW)).toBe("已于 10月22日 15:52 打开 · 可能已被转发");
  });

  it("opened without a time", () => {
    expect(recipientStatusLine(recipient("opened"), null, NOW)).toBe("已打开");
  });

  it("states the other cases plainly", () => {
    expect(recipientStatusLine(recipient("unknowable"), null, NOW)).toBe("无法确认是否打开：Apple 邮件隐私保护");
    expect(recipientStatusLine(recipient("sent"), null, NOW)).toBe("暂未检测到打开");
    expect(recipientStatusLine(recipient("replied"), null, NOW)).toBe("已回复");
    expect(recipientStatusLine(recipient("replied", { repliedAt: at(10, 4) }), null, NOW)).toBe("已于 10:04 回复");
    expect(recipientStatusLine(recipient("untracked"), null, NOW)).toBe("此邮件不支持已读回执");
  });

  it("finds the first counted open case-insensitively", () => {
    expect(firstCountedOpen(detail, "c@x.test")?.client).toBe("Gmail");
    expect(firstCountedOpen(null, "c@x.test")).toBeUndefined();
  });

  it("builds the list marker", () => {
    expect(receiptMarker({ opened: 2, total: 3, status: "opened", lastOpenAt: null })).toEqual({ text: "2/3", tone: "ok", read: true, label: "3 位收件人中已有 2 位打开" });
    expect(receiptMarker({ opened: 3, total: 3, status: "opened", lastOpenAt: null })).toMatchObject({ text: "3/3", read: true });
    expect(receiptMarker({ opened: 0, total: 1, status: "sent", lastOpenAt: null })).toEqual({ text: "", tone: "muted", read: false, label: "尚未打开" });
    expect(receiptMarker({ opened: 1, total: 1, status: "replied", lastOpenAt: null })).toMatchObject({ text: "", read: true, label: "已回复" });
    expect(receiptMarker({ opened: 0, total: 2, status: "unknowable", lastOpenAt: null })).toMatchObject({ tone: "warn", read: false });
    expect(receiptMarker({ opened: 0, total: 0, status: "sent", lastOpenAt: null }).tone).toBe("muted");
  });

  it("describes events and marks uncounted ones", () => {
    expect(eventLine(detail.events[1]!)).toBe("已打开 · Gmail · iPhone · San Jose");
    expect(eventLine(detail.events[0]!)).toBe("图片预加载 · Apple Mail · 未计入");
    for (const k of ["open", "prefetch", "scanner", "self", "bot", "duplicate"] as const) expect(eventLabel(k)).toBeTruthy();
  });
});

describe("summaryOf", () => {
  const r = (email: string, status: "sent" | "opened" | "replied" | "unknowable" | "untracked", lastOpenAt: number | null = null) =>
    ({ email, name: email.split("@")[0]!, status, firstOpenAt: lastOpenAt, lastOpenAt, openCount: lastOpenAt ? 1 : 0, possiblyForwarded: false, repliedAt: null }) as never;

  it("counts opens across several recipients and leaves out you and your aliases", () => {
    const s = summaryOf({ trackedId: 1, sentAt: 0, events: [], recipients: [r("a@x.co", "opened", 50), r("b@x.co", "sent"), r("c@x.co", "replied", 70), r("me@x.co", "untracked")] });
    expect(s).toEqual({ opened: 2, total: 3, status: "replied", lastOpenAt: 70 });
    expect(receiptMarker(s)).toMatchObject({ text: "2/3", read: true, label: "3 位收件人中已有 2 位打开" });
  });

  it("is a single grey check for one recipient who hasn't opened it", () => {
    const s = summaryOf({ trackedId: 1, sentAt: 0, events: [], recipients: [r("a@x.co", "sent")] });
    expect(receiptMarker(s)).toEqual({ text: "", tone: "muted", read: false, label: "尚未打开" });
  });
});

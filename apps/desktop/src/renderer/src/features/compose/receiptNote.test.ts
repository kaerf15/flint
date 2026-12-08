import { describe, expect, it } from "vitest";
import { receiptBlocker } from "./receiptNote";

const settings = (r: Partial<{ enabled: boolean; endpoint: string }> = {}, plain = false) =>
  ({ receipts: { enabled: true, endpoint: "https://r.test", ...r }, compose: { plainTextOnly: plain } }) as never;
const to = (...a: string[]) => a.map((address) => ({ address, name: "" }));

describe("receiptBlocker", () => {
  it("is null when tracking can work", () => {
    expect(receiptBlocker({ settings: settings(), recipients: to("a@x.io"), selfAddresses: ["me@x.io"] })).toBeNull();
    expect(receiptBlocker({ settings: undefined, recipients: [], selfAddresses: [] })).toBeNull();
  });
  it("explains each reason", () => {
    expect(receiptBlocker({ settings: settings({ enabled: false }), recipients: [], selfAddresses: [] })).toMatch(/已关闭已读回执/);
    expect(receiptBlocker({ settings: settings({ endpoint: " " }), recipients: [], selfAddresses: [] })).toMatch(/回执地址/);
    expect(receiptBlocker({ settings: settings({}, true), recipients: [], selfAddresses: [] })).toMatch(/纯文本模式/);
    expect(receiptBlocker({ settings: settings(), recipients: to("ME@x.io"), selfAddresses: ["me@x.io"] })).toMatch(/都是你自己/);
  });
});

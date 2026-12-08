import { describe, expect, it, vi } from "vitest";
import type { Signature } from "@flint/core";
import { moreMenuItems } from "./ComposerBar";
import type { Fields } from "./useComposerSession";

const fields = { accountId: "a", signatureId: 2 } as unknown as Fields;
const signatures: Signature[] = [
  { id: 1, name: "个人", html: "<p>Hi</p>", accountIds: ["b"], defaultNew: false, defaultReply: false },
  { id: 2, name: "工作", html: "<p>Work</p>", accountIds: ["a"], defaultNew: true, defaultReply: true },
];

describe("moreMenuItems", () => {
  it("lists matching account signatures and discard action", () => {
    const onSignature = vi.fn();
    const onDiscard = vi.fn();
    const items = moreMenuItems({ fields, signatures, onSignature, onDiscard });
    const actions = items.filter((i): i is Extract<typeof i, { id: string }> => "id" in i);
    expect(actions.map((a) => a.id)).toEqual(["sig-none", "sig2", "discard"]);
    expect(actions.find((a) => a.id === "sig2")?.checked).toBe(true);
    actions.find((a) => a.id === "sig-none")?.onSelect();
    expect(onSignature).toHaveBeenCalledWith(null);
    actions.find((a) => a.id === "discard")?.onSelect();
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});

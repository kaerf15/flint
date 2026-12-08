import { useState, type JSX } from "react";
import { Button } from "../../ui/Button";
import { ComposerHost } from "./ComposerHost";
import { InlineReplyDock } from "./InlineReplyDock";
import { useInlineReply } from "../../state/inlineReply";
import { openComposer } from "./composerStore";
import { flint } from "../../lib/api";

/** Dev harness for the composer (web preview only). Route with ?harness=compose. */
export function Harness(): JSX.Element {
  const [thread, setThread] = useState<{ id: number; messageId: number; count: number } | null>(null);
  const request = useInlineReply((s) => s.request);

  const load = async () => {
    const page = await flint.listThreads({ view: "inbox", limit: 50 });
    const item = page.items.find((i) => i.messageCount >= 3) ?? page.items[0]!;
    const detail = await flint.getThread(item.id);
    const last = [...detail.messages].reverse().find((m) => !m.isFromMe) ?? detail.messages.at(-1)!;
    setThread({ id: item.id, messageId: last.id, count: item.messageCount });
  };
  const reply = async () => {
    if (!thread) await load();
    const page = await flint.listThreads({ view: "inbox", limit: 50 });
    const item = page.items.find((i) => i.messageCount >= 3) ?? page.items[0]!;
    const detail = await flint.getThread(item.id);
    const last = [...detail.messages].reverse().find((m) => !m.isFromMe) ?? detail.messages.at(-1)!;
    openComposer({ mode: "reply", messageId: last.id });
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "232px 1fr", height: "100%" }}>
      <aside style={{ background: "var(--plane-0)", padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
        <Button variant="secondary" onClick={() => openComposer({ mode: "new" })}>写邮件</Button>
        <Button variant="ghost" onClick={() => void reply()}>回复（完整窗口）</Button>
        <Button variant="ghost" onClick={() => void load()}>加载对话</Button>
        <Button variant="ghost" onClick={() => document.documentElement.setAttribute("data-theme", document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light")}>切换主题</Button>
      </aside>
      <main style={{ background: "var(--plane-2)", padding: 32, overflow: "auto" }}>
        {thread ? (
          <div style={{ maxWidth: 680, display: "flex", flexDirection: "column", gap: 16 }}>
            <Button variant="secondary" onClick={() => useInlineReply.getState().open({ threadId: thread.id, messageId: thread.messageId, mode: "reply" })}>回复</Button>
            {request ? <InlineReplyDock request={request} onClose={() => useInlineReply.getState().close()} /> : null}
          </div>
        ) : null}
      </main>
      <ComposerHost />
    </div>
  );
}

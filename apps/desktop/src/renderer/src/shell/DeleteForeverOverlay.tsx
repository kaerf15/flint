import { useState } from "react";
import { flint } from "../lib/api";
import { useApp } from "../state/AppContext";
import { pickAdvance } from "../state/actions";
import { threadKey } from "../state/grouping";
import { listStore } from "../state/listStore";
import { navStore, useNav } from "../state/nav";
import { Button, Dialog, useToast } from "../ui";

export function DeleteForeverOverlay() {
  const ids = useNav((s) => s.overlayIds);
  const { settings } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (!busy) navStore.getState().closeOverlay();
  };

  const confirm = async () => {
    if (busy || ids.length === 0) return;
    setBusy(true);
    try {
      const res = await flint.deleteForever(ids);
      const nav = navStore.getState();
      const before = listStore.getState();
      if (nav.openId !== null && ids.includes(nav.openId)) {
        const next = pickAdvance(before.items, nav.openId, ids, settings.inbox.afterArchive);
        nav.openThread(next);
        if (next === null) nav.setCursor(null);
      } else if (nav.cursorKey && ids.some((id) => threadKey(id) === nav.cursorKey)) {
        const at = ids.find((id) => threadKey(id) === nav.cursorKey)!;
        const next = pickAdvance(before.items, at, ids, "next");
        nav.setCursor(next === null ? null : threadKey(next));
      }
      if (nav.selected.length) nav.setSelected(nav.selected.filter((id) => !ids.includes(id)));
      nav.setLastUndo(null);
      nav.closeOverlay();
      await listStore.getState().refresh();
      toast.show({ message: `已彻底删除 ${res.deleted} 封邮件` });
    } catch (err) {
      toast.show({ message: err instanceof Error ? err.message : "彻底删除失败，请重试。", level: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title={ids.length > 1 ? `彻底删除这 ${ids.length} 个会话？` : "彻底删除此会话？"}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
            {busy ? "正在删除…" : "彻底删除"}
          </Button>
        </>
      }
    >
      <p className="t-body">邮件将从服务器和本地永久删除，此操作无法撤销。</p>
    </Dialog>
  );
}

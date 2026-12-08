import { useEffect, useState, type JSX, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { Bold, Eraser, Image, Italic, Link2, List, ListOrdered, Paperclip, Quote, Strikethrough, Underline } from "lucide-react";
import clsx from "clsx";
import styles from "./ComposeFormatBar.module.css";

type Props = {
  editor: Editor | null;
  plainTextOnly?: boolean;
  onAttach: () => void;
  onInsertImage: () => void;
};

function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  return /^(https?:|mailto:)/i.test(v) ? v : v.includes("@") && !v.includes("/") ? `mailto:${v}` : `https://${v}`;
}

/** Bitmask of active toolbar formatting states so plain-text typing causes zero React re-renders. */
function activeFormatMask(editor: Editor | null): number {
  if (!editor) return 0;
  return (
    (editor.isActive("bold") ? 1 : 0) |
    (editor.isActive("italic") ? 2 : 0) |
    (editor.isActive("underline") ? 4 : 0) |
    (editor.isActive("strike") ? 8 : 0) |
    (editor.isActive("bulletList") ? 16 : 0) |
    (editor.isActive("orderedList") ? 32 : 0) |
    (editor.isActive("blockquote") ? 64 : 0) |
    (editor.isActive("link") ? 128 : 0)
  );
}

/** Static attachment and rich-text formatting toolbar sitting directly beneath the Subject row. */
export function ComposeFormatBar({ editor, plainTextOnly, onAttach, onInsertImage }: Props): JSX.Element {
  const [mask, setMask] = useState(() => activeFormatMask(editor));
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState("");

  useEffect(() => {
    setMask(activeFormatMask(editor));
    if (!editor) return;
    const sync = () => {
      const next = activeFormatMask(editor);
      setMask((prev) => (prev === next ? prev : next));
    };
    editor.on("selectionUpdate", sync);
    editor.on("transaction", sync);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("transaction", sync);
    };
  }, [editor]);

  const run = (fn: () => void) => () => {
    fn();
    setMask(activeFormatMask(editor));
  };

  const applyLink = () => {
    if (!editor) return;
    const href = normalizeUrl(url);
    const chain = editor.chain().focus();
    if (href) chain.extendMarkRange("link").setLink({ href }).run();
    else chain.extendMarkRange("link").unsetLink().run();
    setLinking(false);
    setUrl("");
    setMask(activeFormatMask(editor));
  };

  const iconBtn = (label: string, icon: ReactNode, active: boolean, action: () => void) => (
    <button
      key={label}
      type="button"
      className={clsx(styles.btn, active && styles.btnActive)}
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={!editor}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run(action)}
    >
      {icon}
    </button>
  );

  return (
    <div className={styles.bar} role="toolbar" aria-label="文字格式工具栏">
      <button type="button" className={styles.attachBtn} onClick={onAttach} aria-label="添加附件">
        <Paperclip size={14} strokeWidth={1.6} />
        <span>添加附件</span>
      </button>

      {!plainTextOnly ? (
        <>
          <span className={styles.sep} aria-hidden />
          <button
            type="button"
            className={styles.btn}
            title="插入图片"
            aria-label="插入图片"
            disabled={!editor}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onInsertImage}
          >
            <Image size={15} strokeWidth={1.6} />
          </button>
          <span className={styles.sep} aria-hidden />

          {iconBtn("加粗", <Bold size={15} strokeWidth={1.9} />, Boolean(mask & 1), () => editor?.chain().focus().toggleBold().run())}
          {iconBtn("斜体", <Italic size={15} strokeWidth={1.7} />, Boolean(mask & 2), () => editor?.chain().focus().toggleItalic().run())}
          {iconBtn("下划线", <Underline size={15} strokeWidth={1.7} />, Boolean(mask & 4), () => editor?.chain().focus().toggleUnderline().run())}
          {iconBtn("删除线", <Strikethrough size={15} strokeWidth={1.7} />, Boolean(mask & 8), () => editor?.chain().focus().toggleStrike().run())}

          <span className={styles.sep} aria-hidden />

          {iconBtn("无序列表", <List size={15} strokeWidth={1.7} />, Boolean(mask & 16), () => editor?.chain().focus().toggleBulletList().run())}
          {iconBtn("有序列表", <ListOrdered size={15} strokeWidth={1.7} />, Boolean(mask & 32), () => editor?.chain().focus().toggleOrderedList().run())}
          {iconBtn("引用", <Quote size={15} strokeWidth={1.7} />, Boolean(mask & 64), () => editor?.chain().focus().toggleBlockquote().run())}

          <span className={styles.sep} aria-hidden />

          {linking ? (
            <form
              className={styles.linkForm}
              onSubmit={(e) => {
                e.preventDefault();
                applyLink();
              }}
            >
              <input
                autoFocus
                className={styles.linkInput}
                value={url}
                placeholder="输入链接地址后回车"
                aria-label="链接地址"
                onChange={(e) => setUrl(e.target.value)}
                onBlur={() => setLinking(false)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setLinking(false);
                    editor?.commands.focus();
                  }
                }}
              />
            </form>
          ) : (
            iconBtn("插入链接", <Link2 size={15} strokeWidth={1.7} />, Boolean(mask & 128), () => {
              setUrl((editor?.getAttributes("link").href as string | undefined) ?? "");
              setLinking(true);
            })
          )}

          {iconBtn("清除格式", <Eraser size={15} strokeWidth={1.7} />, false, () => editor?.chain().focus().unsetAllMarks().clearNodes().run())}
        </>
      ) : null}
    </div>
  );
}

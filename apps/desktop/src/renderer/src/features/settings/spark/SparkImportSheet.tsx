import { useCallback, useEffect, useRef, useState } from "react";
import type { Signature, SparkSignatureScan } from "@flint/core";
import { flint } from "../../../lib/api";
import { getHost } from "../../../lib/host";
import { Button, Dialog, useToast } from "../../../ui";
import { errorText } from "../../../lib/api";
import { SparkSignatureRow } from "./SparkSignatureRow";
import { importMessage, patchRow, selectedCount, toImportInput, toRows, toggleDefault, type SparkRow } from "./sparkRows";
import styles from "./spark.module.css";

type Load =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "ready"; path: string; rows: SparkRow[] };

type Props = {
  open: boolean;
  onClose: () => void;
  onImported?: (signatures: Signature[]) => void;
};

/** Where a picked settings.sqlite lives: Electron resolves it from the File, the web preview only knows its name. */
function pathOfFile(file: File): string {
  return getHost()?.getPathForFile?.(file) || (file as File & { path?: string }).path || file.name;
}

const ready = (scan: SparkSignatureScan): Load => ({ kind: "ready", path: scan.path, rows: toRows(scan.signatures) });

export function SparkImportSheet({ open, onClose, onImported }: Props) {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const scan = useCallback((path?: string) => {
    setLoad({ kind: "loading" });
    flint.findSparkSignatures(path).then(
      (result) => setLoad(result ? ready(result) : { kind: "missing" }),
      (err: unknown) => setLoad({ kind: "error", message: errorText(err, "无法读取 Spark 签名，请重试。") }),
    );
  }, []);

  useEffect(() => {
    if (open) scan();
  }, [open, scan]);

  const setRows = (fn: (rows: SparkRow[]) => SparkRow[]) =>
    setLoad((l) => (l.kind === "ready" ? { ...l, rows: fn(l.rows) } : l));

  const count = load.kind === "ready" ? selectedCount(load.rows) : 0;

  const doImport = async () => {
    if (load.kind !== "ready") return;
    setBusy(true);
    try {
      const saved = await flint.importSparkSignatures(toImportInput(load.path, load.rows));
      toast.show({ message: importMessage(saved.length, load.rows) });
      onImported?.(saved);
      onClose();
    } catch (err) {
      toast.show({ message: errorText(err, "无法导入签名，请重试。"), level: "error" });
    } finally {
      setBusy(false);
    }
  };

  const footer = (
    <>
      <input
        ref={picker}
        type="file"
        className={styles.hidden}
        aria-label="Spark 配置文件"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) scan(pathOfFile(file));
        }}
      />
      <Button variant="ghost" className={styles.footerNote} onClick={() => picker.current?.click()}>选择文件…</Button>
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="accent" disabled={count === 0 || busy} onClick={() => void doImport()}>
        {count === 0 ? "导入签名" : `导入 ${count} 个签名`}
      </Button>
    </>
  );

  return (
    <Dialog open={open} onClose={onClose} title="从 Spark 导入" width={680} footer={footer}>
      {load.kind === "loading" ? <p className={styles.note}>正在读取 Spark 签名…</p> : null}
      {load.kind === "missing" ? <p className={styles.note}>此 Mac 未安装 Spark。如果你在其他位置存有其 settings.sqlite 文件，请手动选择。</p> : null}
      {load.kind === "error" ? <p className={styles.error} role="alert">{load.message}</p> : null}
      {load.kind === "ready" && load.rows.length === 0 ? <p className={styles.note}>Spark 中没有可导入的签名。</p> : null}
      {load.kind === "ready" && load.rows.length > 0 ? (
        <ul className={styles.list} style={{ listStyle: "none", padding: 0 }}>
          {load.rows.map((row) => (
            <SparkSignatureRow
              key={row.sparkId}
              row={row}
              onCheck={(checked) => setRows((rs) => patchRow(rs, row.sparkId, { checked }))}
              onRename={(label) => setRows((rs) => patchRow(rs, row.sparkId, { label }))}
              onToggleDefault={(accountId) => setRows((rs) => toggleDefault(rs, row.sparkId, accountId))}
            />
          ))}
        </ul>
      ) : null}
      {load.kind === "ready" && load.rows.some((r) => r.matches.length > 0) ? (
        <p className={styles.note}>上方选中的账户会将该签名设为新邮件与回复的默认签名，并替换现有设置。导入时会移除 Spark 自带字体，使签名与 Flint 写信字体保持一致。</p>
      ) : null}
    </Dialog>
  );
}

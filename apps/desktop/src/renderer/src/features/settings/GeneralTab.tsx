import { useEffect, useState } from "react";
import clsx from "clsx";
import type { Settings } from "@flint/core";
import { flint } from "../../lib/api";
import { Button, Checkbox, useToast } from "../../ui";
import { ShortcutsModal } from "./ShortcutsModal";
import { useSettingsStore } from "./settingsStore";
import styles from "./settings.module.css";

const THEMES: { value: Settings["appearance"]["theme"]; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

const POLL_INTERVALS: { value: number; label: string }[] = [
  { value: 5, label: "每 5 分钟" },
  { value: 15, label: "每 15 分钟" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每 60 分钟" },
  { value: 0, label: "仅手动刷新" },
];

const INITIAL_DAYS_OPTIONS: { value: number; label: string }[] = [
  { value: 7, label: "最近 7 天" },
  { value: 30, label: "最近 30 天" },
  { value: 90, label: "最近 90 天" },
  { value: 365, label: "最近 1 年" },
];

const PREVIEW_LINE_OPTIONS: { value: Settings["appearance"]["previewLines"]; label: string }[] = [
  { value: 0, label: "不显示摘要" },
  { value: 1, label: "显示 1 行摘要" },
  { value: 2, label: "显示 2 行摘要" },
];

const UNDO_SEND_OPTIONS: { value: Settings["compose"]["undoSendSeconds"]; label: string }[] = [
  { value: 0, label: "关闭（立即发送）" },
  { value: 5, label: "5 秒" },
  { value: 10, label: "10 秒" },
  { value: 20, label: "20 秒" },
  { value: 30, label: "30 秒" },
];

const REMOTE_IMAGE_OPTIONS: { value: Settings["inbox"]["remoteImages"]; label: string }[] = [
  { value: "safe", label: "仅显示安全图片（拦截追踪像素）" },
  { value: "known_senders", label: "仅已联系发件人自动加载" },
  { value: "always", label: "始终自动加载" },
  { value: "never", label: "默认不加载远程图片" },
];

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function GeneralTab() {
  const { settings, save } = useSettingsStore();
  const toast = useToast();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [regrouping, setRegrouping] = useState(false);
  const [receiptsEndpoint, setReceiptsEndpoint] = useState(settings.receipts.endpoint);
  const [testingNotify, setTestingNotify] = useState(false);

  useEffect(() => {
    setReceiptsEndpoint(settings.receipts.endpoint);
  }, [settings.receipts.endpoint]);

  const commitReceiptsEndpoint = () => {
    const trimmed = receiptsEndpoint.trim();
    if (trimmed === settings.receipts.endpoint) return;
    if (trimmed && !isValidHttpUrl(trimmed)) {
      toast.show({ message: "请输入以 https:// 或 http:// 开头的有效回执服务地址。", level: "error" });
      setReceiptsEndpoint(settings.receipts.endpoint);
      return;
    }
    void save({ receipts: { endpoint: trimmed } }).then((ok) => {
      if (ok) toast.show({ message: trimmed ? "已保存回执服务地址" : "已清空回执服务地址" });
    });
  };

  const showAvatars = settings.appearance.avatars !== "off";
  const showAlerts = settings.notifications.enabled;
  const showDockBadge = settings.notifications.badge !== "off";
  const autoCategorize = settings.inbox.focused;
  const groupBySubject = settings.inbox.groupBySubject ?? true;
  const autoCopyCode = settings.codes.autoCopy;
  const pollMinutes = settings.sync.pollIntervalMinutes ?? 15;
  const initialDays = settings.sync.initialDays ?? 30;

  const sendTestAlert = async () => {
    setTestingNotify(true);
    try {
      await flint.sendTestNotification();
      toast.show({ message: "已发送测试通知" });
    } catch (error) {
      toast.show({ message: `发送测试通知失败：${(error as Error).message}`, level: "error" });
    } finally {
      setTestingNotify(false);
    }
  };

  return (
    <div className={styles.prefForm}>
      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>邮件列表：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="邮件摘要行数"
            value={settings.appearance.previewLines}
            onChange={(e) => void save({ appearance: { previewLines: Number(e.target.value) as Settings["appearance"]["previewLines"] } })}
          >
            {PREVIEW_LINE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <div className={styles.themeGroup} role="radiogroup" aria-label="列表密度">
            {(["comfortable", "compact"] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={settings.appearance.density === d}
                className={clsx(styles.themeBtn, settings.appearance.density === d && styles.themeBtnOn)}
                onClick={() => void save({ appearance: { density: d } })}
              >
                {d === "comfortable" ? "舒适密度" : "紧凑密度"}
              </button>
            ))}
          </div>
          <label className={styles.checkRow}>
            <Checkbox
              checked={showAvatars}
              onChange={(on) => void save({ appearance: { avatars: on ? "everywhere" : "off" } })}
              ariaLabel="显示发件人头像"
            />
            <span>显示发件人头像</span>
          </label>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>新邮件提醒：</span>
        <div className={styles.prefControls}>
          <label className={styles.checkRow}>
            <Checkbox
              checked={showAlerts}
              onChange={(on) =>
                void save({
                  notifications: {
                    enabled: on,
                    ...(on && settings.notifications.scope === "none" ? { scope: "all" } : {}),
                  },
                })
              }
              ariaLabel="显示新邮件提示"
            />
            <span>显示新邮件提示</span>
          </label>
          {showAlerts ? (
            <>
              <select
                className={styles.select}
                aria-label="提醒范围"
                value={settings.notifications.scope === "people" ? "people" : "all"}
                onChange={(e) => void save({ notifications: { scope: e.target.value as Settings["notifications"]["scope"] } })}
              >
                <option value="all">提醒所有新邮件</option>
                <option value="people">仅提醒联系人邮件</option>
              </select>
              <label className={styles.checkRow}>
                <Checkbox
                  checked={settings.notifications.sound}
                  onChange={(on) => void save({ notifications: { sound: on } })}
                  ariaLabel="播放提示音"
                />
                <span>播放提示音</span>
              </label>
            </>
          ) : null}
          <div className={styles.inlineRow}>
            <Button variant="ghost" disabled={testingNotify} onClick={() => void sendTestAlert()}>
              发送测试通知
            </Button>
          </div>
          <label className={styles.checkRow}>
            <Checkbox
              checked={showDockBadge}
              onChange={(on) => void save({ notifications: { badge: on ? "unified_unread" : "off" } })}
              ariaLabel="在 Dock 栏图标上显示未读邮件数"
            />
            <span>在 Dock 栏图标上显示未读邮件数</span>
          </label>
          <label className={styles.checkRow}>
            <Checkbox
              checked={autoCopyCode}
              onChange={(on) => void save({ codes: { enabled: true, autoCopy: on } })}
              ariaLabel="收到验证码自动复制到剪贴板"
            />
            <span>收到验证码自动复制到剪贴板</span>
          </label>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>撰写与隐私：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="撤销发送时间"
            value={settings.compose.undoSendSeconds}
            onChange={(e) => void save({ compose: { undoSendSeconds: Number(e.target.value) as Settings["compose"]["undoSendSeconds"] } })}
          >
            {UNDO_SEND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>撤销发送：{o.label}</option>
            ))}
          </select>
          <select
            className={styles.select}
            aria-label="远程图片加载策略"
            value={settings.inbox.remoteImages}
            onChange={(e) => void save({ inbox: { remoteImages: e.target.value as Settings["inbox"]["remoteImages"] } })}
          >
            {REMOTE_IMAGE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <label className={styles.checkRow}>
            <Checkbox
              checked={settings.receipts.enabled}
              onChange={(on) => void save({ receipts: { enabled: on } })}
              ariaLabel="启用已读回执功能"
            />
            <span>启用已读回执功能</span>
          </label>
          {settings.receipts.enabled ? (
            <>
              <label className={styles.checkRow}>
                <Checkbox
                  checked={settings.receipts.defaultOn}
                  onChange={(on) => void save({ receipts: { defaultOn: on } })}
                  ariaLabel="新邮件默认开启已读回执"
                />
                <span>新邮件默认开启已读回执</span>
              </label>
              <input
                type="url"
                className={styles.select}
                aria-label="已读回执服务地址"
                placeholder="自建回执服务地址（如 https://receipts.example.com）"
                value={receiptsEndpoint}
                onChange={(e) => setReceiptsEndpoint(e.target.value)}
                onBlur={commitReceiptsEndpoint}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
              <span className={styles.mutedNote}>已读回执服务地址：用于追踪已发邮件的打开状态（不上传正文与收件人），留空则停用追踪。</span>
            </>
          ) : null}
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>邮件分类：</span>
        <div className={styles.prefControls}>
          <label className={styles.checkRow}>
            <Checkbox
              checked={autoCategorize}
              onChange={(on) => void save({ inbox: { focused: on } })}
              ariaLabel="自动分类通知邮件"
            />
            <span>自动分类通知邮件</span>
          </label>
          <label className={styles.checkRow}>
            <Checkbox
              checked={groupBySubject}
              disabled={regrouping}
              onChange={(on) => {
                setRegrouping(true);
                void save({ inbox: { groupBySubject: on } })
                  .then(() => {
                    toast.show({ message: on ? "已开启邮件按主题聚合" : "已切换为按回复关系分组" });
                  })
                  .finally(() => setRegrouping(false));
              }}
              ariaLabel="邮件按主题聚合"
            />
            <span>{regrouping ? "正在重新归并会话…" : "邮件按主题聚合"}</span>
          </label>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>自动收信：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="自动收信频率"
            value={POLL_INTERVALS.some((o) => o.value === pollMinutes) ? pollMinutes : 15}
            onChange={(e) => void save({ sync: { pollIntervalMinutes: Number(e.target.value) } })}
          >
            {POLL_INTERVALS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <span className={styles.mutedNote}>选择定时频率时收件箱实时推送（不支持推送的邮箱每 20 秒检查），完整文件夹按此频率同步；设为「仅手动刷新」将暂停所有后台收信。</span>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>历史同步：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="初始历史同步范围"
            value={INITIAL_DAYS_OPTIONS.some((o) => o.value === initialDays) ? initialDays : 30}
            onChange={(e) => void save({ sync: { initialDays: Number(e.target.value) } })}
          >
            {INITIAL_DAYS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <span className={styles.mutedNote}>新账户首次同步仅拉取该时间范围，更早历史在列表底部按需点击载入或搜索服务器。</span>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>外观主题：</span>
        <div className={styles.prefControls}>
          <div className={styles.themeGroup} role="radiogroup" aria-label="外观主题">
            {THEMES.map((t) => (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={settings.appearance.theme === t.value}
                className={clsx(styles.themeBtn, settings.appearance.theme === t.value && styles.themeBtnOn)}
                onClick={() => void save({ appearance: { theme: t.value } })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>快捷键：</span>
        <div className={styles.prefControls}>
          <div>
            <Button variant="ghost" onClick={() => setShortcutsOpen(true)}>设置…</Button>
          </div>
        </div>
      </div>

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

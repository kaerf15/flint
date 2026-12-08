import { useState } from "react";
import { Archive, Bell, Clock, Folder, MoreHorizontal, Plus, Send, Star, Trash2 } from "lucide-react";
import {
  Avatar, Badge, Button, Checkbox, CountChip, DateTimePicker, Dialog, Divider, EmptyState, FlintMark, IconButton, Input, Kbd, MailFrame, Menu,
  Popover, ResizeHandle, SectionLabel, SegmentedControl, Select, SettingsRow, Sheet, SkeletonRows, Tabs, TextArea, Toggle, Tooltip, useToast,
  usePersistedSize, type MenuItem,
} from "..";
import { formatFileSize, formatListTime } from "../../lib/format";
import { formatPresetTime } from "../../lib/time";
import styles from "./Gallery.module.css";

const PEOPLE = [
  ["Carla Mendes", "carla@brightfield.studio"], ["Rodney Okafor", "rodney@brightfield.studio"], ["Priya Raman", "priya.raman@northwind.dev"],
  ["Tomas Lindqvist", "tomas@northwind.dev"], ["Mei-Ling Zhou", "meiling@halcyon-type.co"], ["Daniel Achterberg", "daniel@lumen-labs.io"],
  ["Sofia Bianchi", "sofia@northwind.dev"], ["Hiro Tanabe", "hiro@studio-orbit.com"],
] as const;

const TOKENS = ["--plane-0", "--plane-1", "--plane-2", "--plane-3", "--fg", "--accent", "--accent-soft", "--danger", "--ok", "--warn"];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <SectionLabel rule className={styles.head}>{title}</SectionLabel>
      {children}
    </section>
  );
}

const MAIL_HTML = `<p>Hi Alex,</p><p>Countersigned copy is attached. Please file it and send the kickoff invite for Monday.</p><p><a href="https://example.com">Open the shared folder</a></p>`;

export function GalleryPanel({ theme, title }: { theme: "dark" | "light"; title: string }) {
  const toast = useToast();
  const [on, setOn] = useState(true);
  const [checked, setChecked] = useState(true);
  const [tab, setTab] = useState<"all" | "unread">("all");
  const [seg, setSeg] = useState<"focused" | "all">("focused");
  const [dialog, setDialog] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [width, setWidth] = usePersistedSize(`gallery-${theme}`, 160, 80, 320);
  const [picked, setPicked] = useState<number | null>(null);

  const items: MenuItem[] = [
    { id: "archive", label: "归档", icon: <Archive size={16} strokeWidth={1.5} />, shortcut: "e", onSelect: () => toast.show({ message: "已归档", action: { label: "撤销", onClick: () => undefined } }) },
    { id: "pin", label: "标记星标", icon: <Star size={16} strokeWidth={1.5} />, shortcut: "s", onSelect: () => undefined },
    { id: "snooze", label: "稍后处理", icon: <Clock size={16} strokeWidth={1.5} />, shortcut: "h", onSelect: () => undefined },
    { type: "separator" },
    { id: "disabled", label: "移至归档", disabled: true, onSelect: () => undefined },
    { id: "trash", label: "移至已删除", icon: <Trash2 size={16} strokeWidth={1.5} />, shortcut: "#", danger: true, onSelect: () => undefined },
  ];
  const now = Date.now();

  return (
    <div data-theme={theme} className={styles.panel}>
      <h1 className="t-subject">{title}</h1>
      <p style={{ color: "var(--fg-3)", marginTop: 4 }}>Flint 渲染层基础组件。界面与正文使用系统无衬线字体，代码与等宽标签使用 Geist Mono。</p>

      <Section title="层级与令牌">
        <div className={styles.planes}>
          {["plane-0", "plane-1", "plane-2", "plane-3"].map((p) => (
            <div key={p} className={styles.plane} style={{ background: `var(--${p})`, color: "var(--fg-3)" }}><span className="t-data">{p}</span></div>
          ))}
        </div>
        <div className={styles.swatches} style={{ marginTop: 8 }}>
          {TOKENS.map((t) => <div key={t} className={styles.swatch} style={{ background: `var(${t})`, color: t === "--fg" ? "var(--plane-0)" : "var(--fg-2)" }}>{t.slice(2)}</div>)}
        </div>
      </Section>

      <Section title="字体排版">
        <div className={styles.col} style={{ maxWidth: "none", gap: 6 }}>
          <div className="t-display">早上好</div>
          <div className="t-subject">自由职业项目第 3 周期</div>
          <div className="t-headline-sm">未选择会话</div>
          <div className="t-title">收件箱</div>
          <div className="t-strong">Carla Mendes, Rodney Okafor</div>
          <div className="t-body">已附双方签署副本，请归档并发送周一启动会邀请。</div>
          <div className="t-data">15:49 · 12 封未读 · {formatFileSize(2_410_552)}</div>
          <div className="t-label">今天</div>
          <p className="t-prose">Rodney 昨天发来了双方签署的协议，项目启动会定于周一举行。</p>
        </div>
      </Section>

      <Section title="按钮">
        <div className={styles.row}>
          <Button variant="accent" icon={<Send size={14} strokeWidth={1.5} />}>发送</Button>
          <Button variant="primary">归档</Button>
          <Button variant="ghost">取消</Button>
          <Button variant="danger">删除</Button>
          <Button variant="ghost" size="sm">小号</Button>
          <Button disabled>已禁用</Button>
        </div>
        <div className={styles.row} style={{ marginTop: 12 }}>
          <IconButton label="归档" shortcut="e"><Archive size={18} strokeWidth={1.5} /></IconButton>
          <IconButton label="标记星标" shortcut="s" pressed><Star size={18} strokeWidth={1.5} /></IconButton>
          <IconButton label="发送" shortcut="mod+Enter" filled size={32}><Send size={16} strokeWidth={1.5} /></IconButton>
          <IconButton label="快速归档" size={24}><Archive size={14} strokeWidth={1.5} /></IconButton>
          <Menu items={items} trigger={<IconButton label="更多"><MoreHorizontal size={18} strokeWidth={1.5} /></IconButton>} />
          <Tooltip label="撤销" shortcut="mod+shift+z"><Button variant="ghost" size="sm">悬停查看</Button></Tooltip>
        </div>
      </Section>

      <Section title="输入框">
        <div className={styles.col}>
          <Input placeholder="搜索邮件" aria-label="搜索" />
          <Input defaultValue="alex@northwind.dev" aria-label="邮箱" />
          <Input defaultValue="not-an-email" invalid aria-label="无效输入" />
          <TextArea placeholder="写作风格" aria-label="写作风格" defaultValue="简短、友善、直接。" />
          <Select aria-label="显示密度" defaultValue="comfortable"><option value="comfortable">舒适</option><option value="compact">紧凑</option></Select>
          <div className={styles.row}>
            <Toggle checked={on} onChange={setOn} label="重点收件箱" />
            <Toggle checked={false} onChange={() => undefined} label="关闭" />
            <Checkbox checked={checked} onChange={setChecked} label="拦截追踪器" />
            <Checkbox checked={false} onChange={() => undefined} ariaLabel="未勾选" />
            <Checkbox checked={false} indeterminate onChange={() => undefined} ariaLabel="部分勾选" />
          </div>
        </div>
      </Section>

      <Section title="头像与徽标">
        <div className={styles.row}>
          {PEOPLE.map(([n, a]) => <Avatar key={a} name={n} address={a} size={32} />)}
        </div>
        <div className={styles.row} style={{ marginTop: 8 }}>
          <Avatar name="Carla Mendes" address="carla@brightfield.studio" size={24} />
          <Avatar name="Carla Mendes" address="carla@brightfield.studio" size={16} />
          <Avatar name="图片加载失败" address="logo@example.com" src="https://invalid.invalid/x.png" />
          <Badge>草稿</Badge><Badge tone="accent">新邮件</Badge><Badge tone="ok">已打开</Badge><Badge tone="warn">无法确认</Badge><Badge tone="danger">失败</Badge>
          <CountChip count={9} /><CountChip count={1204} />
          <Kbd combo="mod+k" /><Kbd combo="g i" /><Kbd>Esc</Kbd>
          <span className="t-data" style={{ color: "var(--fg-3)" }}>{formatListTime(now)} · {formatListTime(now - 2 * 86400_000)}</span>
        </div>
      </Section>

      <Section title="导航">
        <div className={styles.col} style={{ maxWidth: 420 }}>
          <Tabs label="已读回执" tabs={[{ id: "all", label: "全部", count: 14 }, { id: "unread", label: "未打开", count: 3 }]} value={tab} onChange={setTab} />
          <SegmentedControl label="收件箱模式" options={[{ value: "focused", label: "智能分类" }, { value: "all", label: "所有邮件" }]} value={seg} onChange={setSeg} />
          <Divider />
        </div>
      </Section>

      <Section title="设置项">
        <div style={{ maxWidth: 560 }}>
          <SettingsRow icon={<Bell size={20} strokeWidth={1.5} />} title="通知" description="仅提醒联系人来信，订阅邮件和通知保持静音。"><Toggle checked={on} onChange={setOn} label="通知" /></SettingsRow>
          <SettingsRow icon={<Folder size={20} strokeWidth={1.5} />} title="显示密度" description="舒适模式会显示正文预览行。"><Select aria-label="显示密度设置" defaultValue="comfortable"><option value="comfortable">舒适</option><option value="compact">紧凑</option></Select></SettingsRow>
        </div>
      </Section>

      <Section title="浮层">
        <div className={styles.row}>
          <DateTimePicker title="稍后处理至" onPick={(at) => { setPicked(at); toast.show({ message: `已稍后处理至 ${formatPresetTime(at, now)}` }); }} trigger={<Button variant="ghost" icon={<Clock size={14} strokeWidth={1.5} />}>稍后处理</Button>} />
          <Popover trigger={<Button variant="ghost">气泡浮层</Button>}>
            <div style={{ padding: 12, width: 220 }}><div className="t-strong">Plane-3，细线边框</div><div style={{ color: "var(--fg-3)" }}>无阴影。</div></div>
          </Popover>
          <Button variant="ghost" onClick={() => setDialog(true)}>对话框</Button>
          <Button variant="ghost" onClick={() => setSheet(true)}>侧边抽屉</Button>
          <Button variant="ghost" icon={<Plus size={14} strokeWidth={1.5} />} onClick={() => toast.show({ message: "已归档", action: { label: "撤销", onClick: () => toast.show({ message: "已恢复" }) } })}>提示条</Button>
          {picked ? <span className="t-data" style={{ color: "var(--fg-3)" }}>{formatPresetTime(picked, now)}</span> : null}
        </div>
        <Dialog open={dialog} onClose={() => setDialog(false)} title="删除规则" footer={<><Button variant="ghost" onClick={() => setDialog(false)}>取消</Button><Button variant="danger" onClick={() => setDialog(false)}>删除</Button></>}>
          <p>删除后此规则将不再归类新邮件，已归类的邮件保持不变。</p>
        </Dialog>
        <Sheet open={sheet} onClose={() => setSheet(false)} title="随意提问"><p>位于阅读器上方的侧边面板。</p></Sheet>
      </Section>

      <Section title="骨架屏、空状态与标志">
        <div className={styles.row} style={{ alignItems: "flex-start", gap: 24 }}>
          <div style={{ width: 320, border: "1px solid var(--line)", background: "var(--plane-1)" }}><SkeletonRows count={3} /></div>
          <div style={{ width: 220, border: "1px solid var(--line)" }}><EmptyState /></div>
          <FlintMark size={48} spark />
          <FlintMark size={32} />
        </div>
      </Section>

      <Section title="拖拽分隔条">
        <div className={styles.resize}>
          <div className={styles.resizePane} style={{ width }}><span className="t-data">{width}px</span></div>
          <ResizeHandle value={width} min={80} max={320} onResize={setWidth} onReset={() => setWidth(160)} />
          <div className={styles.resizeRest}><span className="t-data" style={{ color: "var(--fg-3)" }}>拖动细线调整宽度</span></div>
        </div>
      </Section>

      <Section title="邮件画框">
        <div className={styles.mail}>
          <MailFrame html={MAIL_HTML} allowRemoteImages={false} title="示例邮件" />
        </div>
      </Section>
    </div>
  );
}

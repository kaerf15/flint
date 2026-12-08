import { useEffect, useState } from "react";
import clsx from "clsx";
import { CalendarDays, ChevronRight, ExternalLink, MapPin, Repeat, Video } from "lucide-react";
import { FlintError } from "@flint/core/types";
import type { Invite, InviteAttendee, InviteConflicts, MessageView, RsvpResponse } from "@flint/core/types";
import { flint } from "../../../lib/api";
import { openExternal } from "../../../lib/host";
import { Button, TextArea, useToast } from "../../../ui";
import { displayName } from "../../../lib/format";
import { durationText, localZoneAbbr, organizerZoneText, RESPONSE_LABEL, whenText } from "./inviteFormat";
import styles from "./InviteCard.module.css";

const GUESTS_SHOWN = 5;
const ANSWERS: { value: RsvpResponse; label: string }[] = [
  { value: "accepted", label: "接受" },
  { value: "tentative", label: "暂定" },
  { value: "declined", label: "拒绝" },
];

/** True when this invite still takes an answer. */
export function canAnswer(i: Invite): boolean {
  return (i.state === "new" || i.state === "updated") && i.rsvpVia !== "none" && i.invitedAs !== null;
}

const eventState = (i: Invite) => i.state === "new" || i.state === "updated" || i.state === "past";

function mapsUrl(location: string): string {
  return /^https?:\/\//i.test(location) ? location : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

function heading(i: Invite): string {
  switch (i.state) {
    case "updated": return "已更新邀请";
    case "cancelled": return "已取消";
    case "past": return "已结束日程";
    case "superseded": return "较早版本";
    case "reply": return "回复";
    case "counter": return "日历消息";
    default: return i.method === "PUBLISH" ? "日程" : "邀请";
  }
}

function conflictText(c: InviteConflicts): { text: string; clash: boolean } | null {
  if (c.status === "free") return { text: "此时段空闲", clash: false };
  if (c.status !== "conflict" || c.events.length === 0) return null;
  const [first, ...rest] = c.events;
  return { text: `与“${first!.title}”${rest.length ? `等 ${rest.length + 1} 个日程` : ""}冲突`, clash: true };
}

function Guests({ invite }: { invite: Invite }) {
  const [all, setAll] = useState(false);
  const ordered = [...invite.attendees].sort((a, b) => Number(b.role === "chair") - Number(a.role === "chair") || Number(b.isYou) - Number(a.isYou));
  if (ordered.length === 0) return null;
  const shown = all ? ordered : ordered.slice(0, GUESTS_SHOWN);
  const counts = (["accepted", "tentative", "declined", "needs-action"] as const)
    .map((r) => [r, ordered.filter((a) => a.response === r).length] as const)
    .filter(([, n]) => n > 0)
    .map(([r, n]) => `${n} 人${RESPONSE_LABEL[r]}`);
  const label = (a: InviteAttendee) => (a.isYou ? "你" : a.name || a.address);
  return (
    <div className={styles.guests}>
      <div className={clsx("t-label", styles.dim)}>{ordered.length} 位受邀人 · {counts.join("，")}</div>
      <ul className={styles.guestList} aria-label="受邀人">
        {shown.map((a) => (
          <li key={a.address} className={styles.guest}>
            <span className={styles.guestName} title={a.address}>{label(a)}{a.role === "chair" ? <span className={styles.dim}> · 组织者</span> : a.role === "optional" ? <span className={styles.dim}> · 可选</span> : null}</span>
            <span className={clsx("t-data", styles.status, styles[a.response === "needs-action" ? "pending" : a.response])}>{RESPONSE_LABEL[a.response]}</span>
          </li>
        ))}
      </ul>
      {ordered.length > GUESTS_SHOWN ? (
        <button type="button" className={styles.link} aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "收起" : `展开其余 ${ordered.length - GUESTS_SHOWN} 人`}
        </button>
      ) : null}
    </div>
  );
}

type Props = { message: MessageView; onUpdated: () => void };

export function InviteCard({ message, onUpdated }: Props) {
  const toast = useToast();
  const [invite, setInvite] = useState<Invite | undefined>(message.invite);
  const [sending, setSending] = useState<RsvpResponse | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [conflicts, setConflicts] = useState<InviteConflicts | null>(null);
  useEffect(() => setInvite(message.invite), [message.invite]);
  useEffect(() => {
    setNote("");
    setNoteOpen(false);
  }, [message.id]);

  const wantsConflicts = invite !== undefined && eventState(invite) && invite.state !== "past" && !invite.allDay;
  const via = invite?.rsvpVia;
  useEffect(() => {
    if (!wantsConflicts || via === "google-needs-scope" || via === "none") { setConflicts(null); return; }
    let live = true;
    flint.inviteConflicts(message.id).then((c) => { if (live) setConflicts(c); }, () => { if (live) setConflicts(null); });
    return () => { live = false; };
  }, [message.id, wantsConflicts, via]);

  if (!invite) return null;
  const i = invite;
  const active = i.state === "new" || i.state === "updated";
  const cancelled = i.state === "cancelled";
  const answerable = canAnswer(i);
  const zone = organizerZoneText(i);
  const length = durationText(i);
  const openInGoogle = i.googleEventUrl !== null && i.source === "google" && !cancelled && i.state !== "reply";
  const struck = cancelled ? styles.struck : undefined;
  const clash = conflicts ? conflictText(conflicts) : null;

  async function answer(response: RsvpResponse) {
    if (sending) return;
    const before = i;
    setSending(response);
    setInvite({ ...i, yourResponse: response, attendees: i.attendees.map((a) => (a.isYou ? { ...a, response } : a)) });
    try {
      const next = await flint.rsvp(message.id, response, note.trim() || undefined);
      setInvite(next);
      setNote("");
      setNoteOpen(false);
      toast.show({ message: i.organizer ? `已向 ${displayName(i.organizer)} 发送回复` : "已发送回复" });
      onUpdated();
    } catch (e) {
      setInvite(before);
      toast.show({ message: e instanceof FlintError && e.message ? e.message : "无法发送回复，请重试。", level: "error" });
    } finally {
      setSending(null);
    }
  }

  const replyVerb = { accepted: "接受了", declined: "拒绝了", tentative: "暂定参加", "needs-action": "尚未回复" } as const;
  const sentence = i.reply ? `${displayName(i.reply.from)}${replyVerb[i.reply.response]}你的邀请` : null;

  return (
    <section className={clsx(styles.card, styles[i.state])} aria-label={`${heading(i)}：${i.title}`} data-invite-state={i.state}>
      <div className={styles.top}>
        <span className={clsx("t-label", styles.dim)}><CalendarDays size={13} strokeWidth={1.5} aria-hidden className={styles.inlineIcon} />{heading(i)}</span>
      </div>
      <h3 className={clsx("t-title", styles.title, cancelled && styles.struck)}>{i.title}</h3>
      {sentence ? <p className={styles.replyLine}><strong>{sentence}</strong>{i.reply?.comment ? <span className={styles.quote}>{i.reply.comment}</span> : null}</p> : null}
      {cancelled ? <p className={styles.notice} role="status">组织者已取消此日程。</p> : null}
      {i.state === "superseded" ? <p className={styles.notice} role="status">此会话中已有该邀请的较新版本。</p> : null}
      {i.state === "past" ? <p className={styles.notice} role="status">此日程已结束。</p> : null}
      {i.changes.length > 0 ? (
        <ul className={styles.changes} aria-label="变更内容">
          {i.changes.map((c) => (
            <li key={c.field}><span className={styles.dim}>{c.field === "time" ? "时间" : c.field === "location" ? "地点" : c.field === "title" ? "标题" : c.field === "guests" ? "受邀人" : c.field === "description" ? "说明" : c.field}：</span><s className={styles.dim}>{c.before ?? "无"}</s> <span aria-hidden>→</span><span className="sr-only"> 更改为 </span> <strong>{c.after ?? "无"}</strong></li>
          ))}
        </ul>
      ) : null}

      <dl className={styles.meta}>
        <div className={struck}><dt>时间</dt><dd><span>{whenText(i)}{zone ? <span className={styles.nowrap}> {localZoneAbbr(i.start)}</span> : null}{length ? <span className={clsx(styles.dim, styles.nowrap)}> · {length}</span> : null}</span>{zone ? <span className={clsx("t-data", styles.dim, styles.sub)}>{zone}</span> : null}</dd></div>
        {i.recurrence ? <div className={struck}><dt><Repeat size={14} strokeWidth={1.5} aria-label="重复" /></dt><dd>{i.recurrence.summary}{i.recurrence.hasExceptions ? <span className={styles.dim}> · 部分日期不同</span> : null}</dd></div> : null}
        {i.location ? <div className={struck}><dt><MapPin size={14} strokeWidth={1.5} aria-label="地点" /></dt><dd><button type="button" className={styles.link} onClick={() => openExternal(mapsUrl(i.location!))} title="在地图中打开">{i.location}</button></dd></div> : null}
        {i.conference ? <div className={struck}><dt><Video size={14} strokeWidth={1.5} aria-label="视频会议" /></dt><dd>{i.conference.label}{i.conference.code ? <span className={clsx("t-data", styles.dim)}> · 会议号 {i.conference.code}</span> : null}{i.conference.phone ? <span className={clsx("t-data", styles.dim)}> · {i.conference.phone}</span> : null}</dd></div> : null}
        {i.organizer && i.state !== "reply" ? <div><dt>发件人</dt><dd>{displayName(i.organizer)}</dd></div> : null}
      </dl>

      {(i.conference && active) || openInGoogle ? (
        <div className={styles.actions}>
          {i.conference && active ? <Button variant="accent" size="sm" icon={<Video size={14} strokeWidth={1.5} />} onClick={() => openExternal(i.conference!.url)}>加入 {i.conference.label}</Button> : null}
          {openInGoogle ? <Button variant="ghost" size="sm" icon={<ExternalLink size={14} strokeWidth={1.5} />} onClick={() => openExternal(i.googleEventUrl as string)}>在 Google 日历中打开</Button> : null}
        </div>
      ) : null}

      {clash && active ? <p className={clsx(styles.conflict, clash.clash && styles.clash)} role="status">{clash.text}</p> : null}

      {i.description && active ? <p className={clsx("selectable", styles.description)}>{i.description}</p> : null}

      {i.state !== "reply" && i.state !== "counter" && !cancelled ? <Guests invite={i} /> : null}

      {answerable ? (
        <div className={styles.rsvp}>
          <div className={styles.rsvpRow} role="group" aria-label="你的回复">
            <span className={clsx("t-label", styles.dim)}>{i.yourResponse === "needs-action" ? "是否参加？" : `你：${RESPONSE_LABEL[i.yourResponse]}`}</span>
            <div className={styles.answers}>
              {ANSWERS.map((a) => (
                <Button key={a.value} size="sm" variant="ghost" className={clsx(styles.answer, i.yourResponse === a.value && styles.chosen)} aria-pressed={i.yourResponse === a.value} aria-busy={sending === a.value} disabled={sending !== null} onClick={() => void answer(a.value)}>
                  {sending === a.value ? "正在发送…" : a.label}
                </Button>
              ))}
            </div>
            <button type="button" className={styles.link} aria-expanded={noteOpen} onClick={() => setNoteOpen((v) => !v)}>
              <ChevronRight size={12} strokeWidth={1.5} className={clsx(styles.chev, noteOpen && styles.turned)} aria-hidden />添加备注
            </button>
          </div>
          {noteOpen ? <TextArea className={styles.note} rows={2} value={note} placeholder="随回复一同发送" aria-label="给组织者的备注" onChange={(e) => setNote(e.target.value)} /> : null}
          {i.yourNote && !noteOpen ? <p className={clsx("t-data", styles.dim)}>你的备注：{i.yourNote}</p> : null}
          {i.rsvpVia === "google-needs-scope" || (i.rsvpVia === "imip" && i.invitedAs) ? (
            <p className={styles.connect}>
              <span className={styles.dim}>回复将以邮件形式发送给组织者。</span>
            </p>
          ) : null}
        </div>
      ) : i.state === "past" && i.yourResponse !== "needs-action" ? <p className={clsx("t-data", styles.dim)}>你的回复：{RESPONSE_LABEL[i.yourResponse]}</p> : null}
    </section>
  );
}

/** The sender's generated invite email stays out of the way behind "Show original". */
export function OriginalToggle({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={clsx(styles.link, styles.original)} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={12} strokeWidth={1.5} className={clsx(styles.chev, open && styles.turned)} aria-hidden />{open ? "隐藏原始邮件" : "显示原始邮件"}
      </button>
      {open ? children : null}
    </>
  );
}

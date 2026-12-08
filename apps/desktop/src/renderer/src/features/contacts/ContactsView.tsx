import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Mail, MoreHorizontal, Paperclip, Search, UserCheck, UserPlus, Users, X } from "lucide-react";
import clsx from "clsx";
import type { Contact, ThreadListItem } from "@flint/core";
import { flint } from "../../lib/api";
import { formatListTime } from "../../lib/format";
import { isMac } from "../../lib/host";
import { SidebarFooterNav } from "../../shell/SidebarFooterNav";
import { useApp } from "../../state/AppContext";
import { navStore } from "../../state/nav";
import { Avatar, Button, Dialog, IconButton, Input, Menu, useToast } from "../../ui";
import { openComposer } from "../compose/composerStore";
import styles from "./ContactsView.module.css";

type EditState = { mode: "create" } | { mode: "edit"; contact: Contact } | null;
type ContactGroup = "all" | "frequent";
type MailFilter = "all" | "received" | "sent" | "attachments";
type ContactThread = { item: ThreadListItem; received: boolean; sent: boolean };

const FREQUENT_SCORE = 3;
const isFrequent = (c: Contact) => c.score >= FREQUENT_SCORE;

const MAIL_FILTERS: { id: MailFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "received", label: "收到" },
  { id: "sent", label: "发出" },
  { id: "attachments", label: "含附件" },
];

export function ContactsView() {
  const { narrow } = useApp();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<ContactGroup>("all");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedEmail, setSelectedEmail] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditState>(null);
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Correspondence (往来邮件) for the selected contact
  const [mailFilter, setMailFilter] = useState<MailFilter>("all");
  const [threads, setThreads] = useState<ContactThread[]>([]);
  const [mailLoading, setMailLoading] = useState(false);
  const [searchingServer, setSearchingServer] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const mailReq = useRef(0);

  const load = useCallback(async (q: string) => {
    try {
      const list = await flint.listContacts(q, 2000);
      setContacts(list);
    } catch {
      toast.show({ message: "无法加载联系人列表。", level: "error" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    const t = setTimeout(() => void load(query), query ? 120 : 0);
    return () => clearTimeout(t);
  }, [query, load]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = flint.subscribe((event) => {
      if (event.type !== "contacts_changed" && event.type !== "mail_changed" && event.type !== "new_mail") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void load(queryRef.current);
      }, 250);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [load]);

  const frequentContacts = useMemo(
    () =>
      contacts
        .filter(isFrequent)
        .sort((a, b) => b.score - a.score || (a.name || a.email).localeCompare(b.name || b.email)),
    [contacts],
  );

  const visibleContacts = group === "frequent" ? frequentContacts : contacts;

  useEffect(() => {
    setSelectedEmail((prev) => {
      if (prev && visibleContacts.some((c) => c.email === prev)) return prev;
      return visibleContacts[0]?.email ?? null;
    });
  }, [visibleContacts]);

  const selected = useMemo(
    () => visibleContacts.find((c) => c.email === selectedEmail) ?? null,
    [visibleContacts, selectedEmail],
  );

  const loadCorrespondence = useCallback(async (email: string) => {
    const id = ++mailReq.current;
    setMailLoading(true);
    try {
      const [fromPage, toPage, ccPage] = await Promise.all([
        flint.listThreads({ view: "search", search: `from:${email}`, limit: 50 }),
        flint.listThreads({ view: "search", search: `to:${email}`, limit: 50 }),
        flint.listThreads({ view: "search", search: `cc:${email}`, limit: 50 }),
      ]);
      if (id !== mailReq.current) return;
      const byId = new Map<number, ContactThread>();
      for (const item of fromPage.items) {
        byId.set(item.id, { item, received: true, sent: false });
      }
      for (const item of [...toPage.items, ...ccPage.items]) {
        const existing = byId.get(item.id);
        if (existing) existing.sent = true;
        else byId.set(item.id, { item, received: false, sent: true });
      }
      const merged = [...byId.values()].sort((a, b) => b.item.lastDate - a.item.lastDate || b.item.id - a.item.id);
      setThreads(merged);
      setNow(Date.now());
    } catch {
      if (id === mailReq.current) setThreads([]);
    } finally {
      if (id === mailReq.current) setMailLoading(false);
    }
  }, []);

  useEffect(() => {
    setMailFilter("all");
    if (!selected) {
      setThreads([]);
      return;
    }
    void loadCorrespondence(selected.email);
  }, [selected, loadCorrespondence]);

  const filteredThreads = useMemo(() => {
    switch (mailFilter) {
      case "received": return threads.filter((t) => t.received);
      case "sent": return threads.filter((t) => t.sent);
      case "attachments": return threads.filter((t) => t.item.hasAttachments);
      default: return threads;
    }
  }, [threads, mailFilter]);

  const searchServerHistory = async () => {
    if (!selected || searchingServer) return;
    setSearchingServer(true);
    try {
      const [r1, r2, r3] = await Promise.all([
        flint.searchServer(`from:${selected.email}`),
        flint.searchServer(`to:${selected.email}`),
        flint.searchServer(`cc:${selected.email}`),
      ]);
      const added = r1.added + r2.added + r3.added;
      await loadCorrespondence(selected.email);
      toast.show({ message: added > 0 ? `已从服务器载入 ${added} 封历史往来邮件` : "服务器上没有更多往来邮件" });
    } catch {
      toast.show({ message: "无法搜索服务器，请检查网络连接。", level: "error" });
    } finally {
      setSearchingServer(false);
    }
  };

  const openThread = (id: number, sentOnly: boolean) => {
    navStore.getState().openThread(id, { fromOutside: true, view: sentOnly ? "sent" : "inbox" });
  };

  const copyEmail = (email: string) => {
    void navigator.clipboard.writeText(email).then(
      () => toast.show({ message: `已复制 ${email}` }),
      () => toast.show({ message: "无法复制地址。", level: "error" }),
    );
  };

  const openCreate = () => {
    setFormName("");
    setFormEmail("");
    setFormError(null);
    setEditing({ mode: "create" });
  };

  const openEdit = (contact: Contact) => {
    setFormName(contact.name);
    setFormEmail(contact.email);
    setFormError(null);
    setEditing({ mode: "edit", contact });
  };

  const submit = async () => {
    const email = formEmail.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError("请输入有效的邮箱地址。");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const saved = await flint.saveContact({
        email,
        name: formName.trim(),
        previousEmail: editing?.mode === "edit" ? editing.contact.email : undefined,
      });
      setEditing(null);
      if (group === "frequent" && !isFrequent(saved)) setGroup("all");
      setSelectedEmail(saved.email);
      await load(query);
      toast.show({ message: editing?.mode === "edit" ? "联系人已更新" : "已新建联系人" });
    } catch (e) {
      setFormError((e as Error)?.message || "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (contact: Contact) => {
    try {
      await flint.deleteContact(contact.email);
      toast.show({ message: `已删除联系人 ${contact.name || contact.email}` });
      await load(query);
    } catch {
      toast.show({ message: "删除联系人失败，请重试。", level: "error" });
    }
  };

  const writeTo = (contact: Contact) => {
    openComposer({ mode: "new", to: [{ name: contact.name, address: contact.email }] });
  };

  return (
    <div className={styles.root}>
      {/* Left sidebar */}
      <aside className={styles.sidebar} aria-label="联系人目录">
        <div className={clsx(styles.topArea, isMac() && !narrow && styles.topAreaMac, "drag")}>
          <div className={clsx(styles.searchWrap, "no-drag")}>
            <Search size={14} strokeWidth={1.6} className={styles.searchIcon} aria-hidden />
            <input
              type="search"
              className={styles.searchInput}
              placeholder="搜索联系人"
              aria-label="搜索联系人"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button type="button" className={styles.searchClear} aria-label="清除搜索" onClick={() => setQuery("")}>
                <X size={12} strokeWidth={1.8} />
              </button>
            ) : null}
          </div>

          <button type="button" className={clsx(styles.createBtn, "no-drag")} onClick={openCreate}>
            <UserPlus size={15} strokeWidth={1.8} aria-hidden />
            <span>新建联系人</span>
          </button>
        </div>

        <nav className={styles.tree} aria-label="联系人分组">
          <button
            type="button"
            className={clsx(styles.groupRow, group === "all" && styles.groupRowActive)}
            aria-current={group === "all" ? "page" : undefined}
            onClick={() => setGroup("all")}
          >
            <Users size={15} strokeWidth={1.7} className={styles.groupIcon} aria-hidden />
            <span className={styles.groupLabel}>全部联系人</span>
            <span className={clsx("t-data", styles.groupCount)}>{contacts.length}</span>
          </button>
          <button
            type="button"
            className={clsx(styles.groupRow, group === "frequent" && styles.groupRowActive)}
            aria-current={group === "frequent" ? "page" : undefined}
            onClick={() => setGroup("frequent")}
          >
            <UserCheck size={15} strokeWidth={1.7} className={styles.groupIcon} aria-hidden />
            <span className={styles.groupLabel}>常用联系人</span>
            <span className={clsx("t-data", styles.groupCount)}>{frequentContacts.length}</span>
          </button>
        </nav>
        {!narrow ? <SidebarFooterNav /> : null}
      </aside>

      {/* Middle contact list pane */}
      <section className={styles.listPane} aria-label="联系人列表">
        <div className={clsx(styles.listHeader, "drag")}>
          <span className={styles.countText}>
            {group === "frequent" ? `共 ${visibleContacts.length} 个常用联系人` : `共 ${visibleContacts.length} 个联系人`}
          </span>
        </div>
        <div className={styles.listScroll} role="listbox" aria-label="联系人">
          {loading ? (
            <div className={styles.emptyList}>正在加载…</div>
          ) : visibleContacts.length === 0 ? (
            <div className={styles.emptyList}>
              {query ? "没有匹配的联系人" : group === "frequent" ? "暂无常用联系人" : "暂无联系人"}
            </div>
          ) : (
            visibleContacts.map((c) => {
              const active = c.email === selected?.email;
              const display = c.name || c.email.split("@")[0] || c.email;
              return (
                <button
                  key={c.email}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={clsx(styles.row, active && styles.rowActive)}
                  onClick={() => setSelectedEmail(c.email)}
                >
                  <Avatar address={c.email} name={c.name} size={32} />
                  <div className={styles.rowText}>
                    <span className={styles.rowName}>{display}</span>
                    <span className={styles.rowEmail}>{c.email}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Right contact detail pane */}
      <section className={styles.detailPane} aria-label="联系人详情">
        <div className={clsx(styles.detailBar, "drag")}>
          {selected ? (
            <div className="no-drag">
              <Menu
                placement="bottom-end"
                items={[
                  { id: "edit", label: "编辑联系人", onSelect: () => openEdit(selected) },
                  { id: "delete", label: "删除联系人", danger: true, onSelect: () => void remove(selected) },
                ]}
                trigger={<IconButton label="更多"><MoreHorizontal size={17} strokeWidth={1.6} /></IconButton>}
              />
            </div>
          ) : null}
        </div>

        {selected ? (
          <div className={styles.detailBody}>
            <div className={styles.card}>
              <div className={styles.cardTop}>
                <Avatar address={selected.email} name={selected.name} size={32} className={styles.bigAvatar} />
                <div className={styles.cardTitleWrap}>
                  <h1 className={styles.cardName}>{selected.name || selected.email.split("@")[0]}</h1>
                </div>
                <Button variant="accent" onClick={() => writeTo(selected)}>写邮件</Button>
              </div>
              <div className={styles.divider} />
              <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>邮箱</span>
                <span className={clsx(styles.fieldValue, "selectable")}>{selected.email}</span>
                <IconButton size={24} label="复制邮箱" onClick={() => copyEmail(selected.email)}>
                  <Copy size={13} strokeWidth={1.6} />
                </IconButton>
              </div>

              <div className={styles.divider} />

              <div className={styles.mailSection}>
                <div className={styles.mailHead}>
                  <div className={styles.mailTitleWrap}>
                    <Mail size={15} strokeWidth={1.7} className={styles.mailIcon} aria-hidden />
                    <h2 className={styles.mailTitle}>往来邮件</h2>
                    <span className={clsx("t-data", styles.mailCount)}>{threads.length}</span>
                  </div>
                  <div className={styles.mailFilters} role="tablist" aria-label="往来邮件筛选">
                    {MAIL_FILTERS.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        role="tab"
                        aria-selected={mailFilter === f.id}
                        className={clsx(styles.filterBtn, mailFilter === f.id && styles.filterBtnOn)}
                        onClick={() => setMailFilter(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {mailLoading ? (
                  <div className={styles.mailEmpty}>正在加载往来邮件…</div>
                ) : filteredThreads.length === 0 ? (
                  <div className={styles.mailEmpty}>
                    <span>{threads.length === 0 ? "本地暂无与该联系人的往来邮件" : "当前筛选条件下没有邮件"}</span>
                    {threads.length === 0 ? (
                      <button
                        type="button"
                        className={styles.serverBtn}
                        disabled={searchingServer}
                        onClick={() => void searchServerHistory()}
                      >
                        {searchingServer ? "正在搜索服务器…" : "搜索服务器历史邮件"}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div className={styles.mailList}>
                      {filteredThreads.map(({ item, received, sent }) => {
                        const dir = received && sent ? "往来" : sent ? "发出" : "收到";
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={clsx(styles.mailRow, item.unreadCount > 0 && styles.mailRowUnread)}
                            onClick={() => openThread(item.id, !received && sent)}
                          >
                            <div className={styles.mailRowTop}>
                              {item.unreadCount > 0 ? <span className={styles.unreadDot} aria-hidden /> : null}
                              <span className={styles.mailDir}>{dir}</span>
                              <span className={styles.mailSubject}>{item.subject || "(无主题)"}</span>
                              {item.messageCount > 1 ? (
                                <span className={clsx("t-data", styles.msgCount)}>{item.messageCount}</span>
                              ) : null}
                              {item.hasAttachments ? (
                                <Paperclip size={12} strokeWidth={1.6} className={styles.attIcon} aria-label="含附件" />
                              ) : null}
                              <span className={clsx("t-data", styles.mailDate)}>{formatListTime(item.lastDate, now)}</span>
                            </div>
                            {item.snippet ? <div className={styles.mailSnippet}>{item.snippet}</div> : null}
                          </button>
                        );
                      })}
                    </div>
                    <div className={styles.mailFoot}>
                      <button
                        type="button"
                        className={styles.serverBtn}
                        disabled={searchingServer}
                        onClick={() => void searchServerHistory()}
                      >
                        {searchingServer ? "正在搜索服务器…" : "搜索服务器更多历史往来邮件…"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className={styles.emptyDetail}>未选择联系人</div>
        )}
      </section>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.mode === "edit" ? "编辑联系人" : "新建联系人"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>取消</Button>
            <Button variant="accent" disabled={saving} onClick={() => void submit()}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </>
        }
      >
        <div className={styles.form}>
          <label className={styles.formField}>
            <span className={styles.formLabel}>姓名</span>
            <Input
              value={formName}
              placeholder="例如：张三"
              onChange={(e) => setFormName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
            />
          </label>
          <label className={styles.formField}>
            <span className={styles.formLabel}>邮箱</span>
            <Input
              type="email"
              value={formEmail}
              placeholder="name@example.com"
              onChange={(e) => setFormEmail(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
            />
          </label>
          {formError ? <p className={styles.formError} role="alert">{formError}</p> : null}
        </div>
      </Dialog>
    </div>
  );
}

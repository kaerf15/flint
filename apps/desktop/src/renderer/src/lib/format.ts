import { differenceInCalendarDays, format, isSameDay, isSameYear, startOfWeek, subDays } from "date-fns";
import { zhCN } from "date-fns/locale";
import type { Address } from "@flint/core";

/** List time: "15:49" today, "周二" within the week, "10月23日" this year, else "2024年10月23日". */
export function formatListTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  if (isSameDay(d, n)) return format(d, "HH:mm");
  const diff = differenceInCalendarDays(n, d);
  if (diff > 0 && diff < 7) return format(d, "EEE", { locale: zhCN });
  if (isSameYear(d, n)) return format(d, "M月d日");
  return format(d, "yyyy年M月d日");
}

/**
 * Relative time for "edited" and "updated" hints: "刚刚", "12 分钟前", "2 小时前", "昨天", "3 天前",
 * then the date. A time in the future (clock skew) reads as "刚刚".
 */
export function formatAgo(ts: number, now: number = Date.now()): string {
  const minutes = Math.floor((now - ts) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const days = differenceInCalendarDays(new Date(now), new Date(ts));
  if (days === 0 || minutes < 6 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  return isSameYear(ts, now) ? format(ts, "M月d日") : format(ts, "yyyy年M月d日");
}

/** Message header time: "2026年10月23日 15:49". */
export function formatFullDate(ts: number): string {
  return format(new Date(ts), "yyyy年M月d日 HH:mm");
}

/** Group label for list sections. */
export function dateGroupLabel(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  if (isSameDay(d, n)) return "今天";
  if (isSameDay(d, subDays(n, 1))) return "昨天";
  const weekStart = startOfWeek(n, { weekStartsOn: 1 });
  if (d >= weekStart) return "本周";
  if (d >= subDays(weekStart, 7)) return "上周";
  if (isSameYear(d, n)) return format(d, "M月");
  return format(d, "yyyy年");
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const text = value >= 10 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${units[i]}`;
}

/** True when an address represents the current user ("me" / "我"). */
export function isMeAddress(addr: { name: string }): boolean {
  const name = addr.name.trim().toLowerCase();
  return name === "me" || name === "我";
}

/** Name to show for one address: the display name, else the local part. */
export function displayName(addr: Address): string {
  const name = addr.name.trim();
  if (name.toLowerCase() === "me") return "我";
  if (name) return name;
  return addr.address.split("@")[0] ?? addr.address;
}

export function firstName(addr: Address): string {
  return displayName(addr).split(/\s+/)[0] ?? displayName(addr);
}

/**
 * Sender line for a thread row. One participant shows the full display name;
 * several show first names ("Carla, Rodney"), with "+N" when over `max`.
 */
export function formatParticipants(list: Address[], max = 3): string {
  const seen = new Set<string>();
  const unique = list.filter((a) => {
    const k = a.address.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (unique.length === 0) return "";
  if (unique.length === 1) return displayName(unique[0]!);
  const names = unique.slice(0, max).map(firstName);
  const extra = unique.length - max;
  return extra > 0 ? `${names.join(", ")} +${extra}` : names.join(", ");
}

/** "Name <address>" for recipient fields. */
export function formatAddress(addr: Address): string {
  return addr.name.trim() ? `${addr.name.trim()} <${addr.address}>` : addr.address;
}

/** Recipients line: "发给 我、Carla". */
export function formatRecipients(to: Address[], selfAddresses: string[] = []): string {
  const selves = new Set(selfAddresses.map((s) => s.toLowerCase()));
  const names = to.map((a) => (selves.has(a.address.toLowerCase()) ? "我" : firstName(a)));
  return names.length ? `发给 ${names.join("、")}` : "";
}

export function pluralize(n: number, one: string, many = /[\u4e00-\u9fff]/.test(one) ? one : `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

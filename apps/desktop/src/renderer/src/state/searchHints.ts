export type SearchHint = { token: string; description: string };

const OPERATORS: SearchHint[] = [
  { token: "from:", description: "发件人" },
  { token: "to:", description: "收件人" },
  { token: "cc:", description: "抄送人" },
  { token: "subject:", description: "主题中包含的关键词" },
  { token: "has:attachment", description: "包含附件" },
  { token: "is:unread", description: "仅未读邮件" },
  { token: "is:pinned", description: "仅星标邮件" },
  { token: "in:", description: "收件箱、已发送、草稿、归档、已删除" },
  { token: "before:", description: "早于指定日期，YYYY-MM-DD" },
  { token: "after:", description: "晚于指定日期，YYYY-MM-DD" },
  { token: "account:", description: "指定账户" },
];

/** Operator suggestions for the word being typed. Empty input shows them all. */
export function searchHints(input: string): SearchHint[] {
  const last = input.split(/\s+/).pop() ?? "";
  if (last === "") return OPERATORS;
  const word = last.toLowerCase();
  if (word.includes(":") && OPERATORS.some((o) => o.token === word)) return [];
  return OPERATORS.filter((o) => o.token.startsWith(word) && o.token !== word);
}

/** Replaces the word being typed with the chosen operator. */
export function applyHint(input: string, hint: SearchHint): string {
  const head = input.replace(/\S*$/, "");
  return `${head}${hint.token}`;
}

import type { JSX } from "react";
import { Building2, KeyRound, Mail, Mailbox, MessageSquare, Server } from "lucide-react";
import type { ProviderId } from "./providers";

export type MarkId = ProviderId;

/** Quiet monochrome marks: simple glyphs that tell the rows apart, not brand logos. */
export function ProviderMark({ id }: { id: MarkId }): JSX.Element {
  switch (id) {
    case "exmail":
    case "exchange":
      return <Building2 size={18} strokeWidth={1.5} />;
    case "qq": return <MessageSquare size={18} strokeWidth={1.5} />;
    case "netease-163":
    case "netease-126":
      return <Mail size={18} strokeWidth={1.5} />;
    case "microsoft": return <Mailbox size={18} strokeWidth={1.5} />;
    case "gmail": return <KeyRound size={18} strokeWidth={1.5} />;
    default: return <Server size={18} strokeWidth={1.5} />;
  }
}

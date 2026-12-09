import { logger } from "../../log";
import type { Store } from "../../store";
import type { MessageLocation } from "../../store/types";
import type { AccountId, FolderId, MailboxRole } from "../../types";
import type { ActionError, ActionReport } from "../actions";
import type { EwsClient } from "./client";

const log = logger("mail.ews.actions");

const staysPut = (l: MessageLocation): boolean => l.folderRole === "sent" || l.folderRole === "drafts";

function report(errors: ActionError[]): ActionReport {
  return { ok: errors.length === 0, errors, failedMessageIds: [...new Set(errors.map((e) => e.messageRowId))] };
}

function failAll(locs: MessageLocation[], op: string, message: string): ActionReport {
  return report(locs.map((l) => ({ op, messageRowId: l.messageRowId, folderPath: l.folderPath, uid: l.uid, message })));
}

/**
 * Executes thread actions against an Exchange EWS server, matching the exact ServerActions contract.
 * Uses `MessageLocation.gmMsgid` as the EWS ItemId and `Folder.path` as the EWS FolderId.
 */
export class EwsServerActions {
  constructor(
    private readonly store: Store,
    private readonly accountId: AccountId,
    private readonly getClient: () => Promise<EwsClient>,
  ) {}

  async setSeen(locs: MessageLocation[], seen: boolean): Promise<ActionReport> {
    return this.#withIds(locs, "setSeen", (c, ids) => c.setRead(ids, seen));
  }

  async setFlagged(locs: MessageLocation[], flagged: boolean): Promise<ActionReport> {
    return this.#withIds(locs, "setFlagged", (c, ids) => c.setFlagged(ids, flagged));
  }

  async setAnswered(_locs: MessageLocation[]): Promise<ActionReport> {
    // Exchange tracks PR_LAST_VERB_EXECUTED automatically on reply; no extra EWS write needed.
    return { ok: true, errors: [], failedMessageIds: [] };
  }

  async archive(locs: MessageLocation[]): Promise<ActionReport> {
    const targets = locs.filter((l) => !staysPut(l) && l.folderRole !== "archive");
    if (targets.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    return this.#moveToRole(targets, "archive", "archive");
  }

  async trash(locs: MessageLocation[]): Promise<ActionReport> {
    const targets = locs.filter((l) => l.folderRole !== "trash");
    if (targets.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    return this.#moveToRole(targets, "trash", "trash");
  }

  async deleteForever(locs: MessageLocation[]): Promise<ActionReport> {
    return this.#withIds(locs, "deleteForever", (c, ids) => c.deleteItems(ids, true));
  }

  async spam(locs: MessageLocation[]): Promise<ActionReport> {
    const targets = locs.filter((l) => l.folderRole !== "spam");
    if (targets.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    return this.#moveToRole(targets, "spam", "spam");
  }

  async unspam(locs: MessageLocation[]): Promise<ActionReport> {
    return this.moveToInbox(locs);
  }

  async moveToInbox(locs: MessageLocation[]): Promise<ActionReport> {
    const targets = locs.filter((l) => !staysPut(l) && l.folderRole !== "inbox");
    if (targets.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    return this.#moveToRole(targets, "inbox", "moveToInbox");
  }

  async moveToFolder(locs: MessageLocation[], folderId: FolderId): Promise<ActionReport> {
    const folder = this.store.getFolder(folderId);
    if (!folder) return failAll(locs, "moveToFolder", "That folder no longer exists.");
    if (folder.role === "trash" || folder.role === "spam") return this.#moveToRole(locs, folder.role, folder.role);
    if (folder.role === "archive") return this.archive(locs);
    if (folder.role === "inbox") return this.moveToInbox(locs);
    const targets = locs.filter((l) => !staysPut(l) && l.folderId !== folder.id);
    if (targets.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    return this.#move(targets, folder.id, folder.path, "moveToFolder");
  }

  async #moveToRole(locs: MessageLocation[], role: MailboxRole, op: string): Promise<ActionReport> {
    let folder = this.store.getFolderByRole(this.accountId, role);
    if (!folder && role === "archive") {
      try {
        const client = await this.getClient();
        const created = await client.createFolder("Archive");
        folder = this.store.upsertFolder(this.accountId, { path: created.id, name: created.name, role: "archive" });
      } catch (error) {
        const message = (error as Error).message;
        log.warn("could not create Exchange Archive folder", { reason: message });
        return failAll(locs, op, message);
      }
    }
    if (!folder) return failAll(locs, op, `This Exchange account has no ${role} folder.`);
    return this.#move(locs, folder.id, folder.path, op);
  }

  async #move(locs: MessageLocation[], targetFolderId: FolderId, targetEwsFolderId: string, op: string): Promise<ActionReport> {
    const withId = locs.filter((l): l is MessageLocation & { gmMsgid: string } => typeof l.gmMsgid === "string" && l.gmMsgid.length > 0);
    if (withId.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    try {
      const client = await this.getClient();
      const movedMap = await client.moveItems(withId.map((l) => l.gmMsgid), targetEwsFolderId);
      const succeeded = withId.filter((l) => movedMap.has(l.gmMsgid));
      const errors: ActionError[] = [];
      // Exchange assigns a new ItemId when an item moves folders; relocate only items that actually moved.
      if (succeeded.length > 0) {
        let nextUid = this.store.allocateUids(targetFolderId, succeeded.length);
        for (const loc of succeeded) {
          this.store.relocateMessage(loc.messageRowId, targetFolderId, nextUid++, movedMap.get(loc.gmMsgid)!);
        }
      }
      for (const loc of withId) {
        if (!movedMap.has(loc.gmMsgid)) {
          errors.push({ op, messageRowId: loc.messageRowId, folderPath: loc.folderPath, uid: loc.uid, message: "Exchange did not move this message." });
        }
      }
      return report(errors);
    } catch (error) {
      const message = (error as Error).message;
      log.warn("EWS move failed", { op, reason: message });
      return failAll(locs, op, message);
    }
  }

  async #withIds(locs: MessageLocation[], op: string, fn: (client: EwsClient, ids: string[]) => Promise<void>): Promise<ActionReport> {
    const ids = locs.map((l) => l.gmMsgid).filter((id): id is string => typeof id === "string" && id.length > 0);
    if (ids.length === 0) return { ok: true, errors: [], failedMessageIds: [] };
    try {
      const client = await this.getClient();
      await fn(client, ids);
      return { ok: true, errors: [], failedMessageIds: [] };
    } catch (error) {
      const message = (error as Error).message;
      log.warn("EWS action failed", { op, reason: message });
      return failAll(locs, op, message);
    }
  }
}

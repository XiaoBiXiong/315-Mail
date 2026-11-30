import type { MailboxPushRequest } from "./api-types"

export type MailboxPushWire = Partial<MailboxPushRequest> & {
  ID?: string
  MailboxID?: string
  MailboxAddress?: string
  FromUserID?: string
  FromEmail?: string
  ToUserID?: string
  ToEmail?: string
  Status?: MailboxPushRequest["status"]
  ExpiresAt?: string
  CreatedAt?: string
  Version?: number
}

export function normalizeMailboxPush(item: MailboxPushWire): MailboxPushRequest {
  return {
    id: item.id ?? item.ID ?? "",
    mailboxId: item.mailboxId ?? item.MailboxID ?? "",
    mailboxAddress: item.mailboxAddress ?? item.MailboxAddress ?? "",
    fromUserId: item.fromUserId ?? item.FromUserID ?? "",
    fromEmail: item.fromEmail ?? item.FromEmail ?? "",
    toUserId: item.toUserId ?? item.ToUserID ?? "",
    toEmail: item.toEmail ?? item.ToEmail ?? "",
    status: item.status ?? item.Status ?? "expired",
    expiresAt: item.expiresAt ?? item.ExpiresAt ?? "",
    createdAt: item.createdAt ?? item.CreatedAt ?? "",
    version: item.version ?? item.Version ?? 0,
    keepMessages: item.keepMessages ?? true,
    cooldownUntil: item.cooldownUntil ?? "",
    acceptedAt: item.acceptedAt ?? "",
    cooldownMinutes: item.cooldownMinutes ?? 1,
    note: item.note ?? "",
  }
}

export function mailboxPushActions(item: MailboxPushRequest, userId: string | undefined) {
  if (!userId || !item.id || !["pending", "cooling"].includes(item.status)) return []
  if (item.status === "cooling") {
    return item.fromUserId === userId && Date.parse(item.cooldownUntil || "") > Date.now()
      ? (["cancel"] as const)
      : []
  }
  if (item.toUserId === userId) return ["accept", "reject"] as const
  if (item.fromUserId === userId) return ["cancel"] as const
  return []
}

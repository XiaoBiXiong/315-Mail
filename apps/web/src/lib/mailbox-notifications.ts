export function notificationKind(type: string): "transfer" | "sharing" | null {
  if (type.startsWith("mailbox_push_") || type.startsWith("mailbox_transfer_")) return "transfer"
  if (type.startsWith("mailbox_share_")) return "sharing"
  return null
}

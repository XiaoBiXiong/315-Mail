export type BulkAction =
  "read" | "unread" | "star" | "unstar" | "archive" | "unarchive" | "trash" | "spam" | "delete"

export function mailActionPolicy(folder: string, starredView = false) {
  const archived = folder === "Archive"
  const deleteOnly = ["Drafts", "Sent", "Trash", "Spam"].includes(folder)
  return {
    archived,
    archive: !deleteOnly,
    read: !deleteOnly && !archived,
    star: starredView || (!deleteOnly && !archived),
    move: !deleteOnly && !archived,
    labels: !deleteOnly && !archived,
  }
}

export function mailBulkActions(messages: { folder: string }[], starredView = false): BulkAction[] {
  if (messages.length === 0) return []
  const available = messages.map(({ folder }) => {
    const policy = mailActionPolicy(folder, starredView)
    const actions: BulkAction[] = ["delete"]
    if (policy.read) actions.push("read", "unread")
    if (policy.star) actions.push("star", "unstar")
    if (policy.archive) actions.push(policy.archived ? "unarchive" : "archive")
    if (policy.move) actions.push("trash", "spam")
    return actions
  })
  return available[0].filter((action) => available.every((actions) => actions.includes(action)))
}

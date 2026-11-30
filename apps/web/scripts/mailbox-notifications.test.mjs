import test from "node:test"
import assert from "node:assert/strict"
import { notificationKind } from "../src/lib/mailbox-notifications.ts"

test("transfer and sharing notifications never cross sections", () => {
  for (const type of ["mailbox_push_requested", "mailbox_push_accepted", "mailbox_transfer_confirmed", "mailbox_transfer_failed"]) assert.equal(notificationKind(type), "transfer")
  for (const type of ["mailbox_share_created", "mailbox_share_updated", "mailbox_share_left", "mailbox_share_revoked", "mailbox_share_expiring"]) assert.equal(notificationKind(type), "sharing")
  assert.equal(notificationKind("security_alert"), null)
})

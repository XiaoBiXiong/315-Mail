import test from "node:test"
import assert from "node:assert/strict"
import { normalizeMailboxPush, mailboxPushActions } from "../src/lib/mailbox-push.ts"

const wire = {
  ID: "push_test",
  MailboxID: "mailbox_test",
  MailboxAddress: "extra@example.test",
  FromUserID: "sender",
  FromEmail: "sender@example.test",
  ToUserID: "recipient",
  ToEmail: "recipient@example.test",
  Status: "pending",
  Version: 1,
  CreatedAt: "2026-11-16T00:00:00Z",
  ExpiresAt: "2026-11-17T00:00:00Z",
}

test("v1.3.0 response retains request identity and every display field", () => {
  assert.deepEqual(normalizeMailboxPush(wire), {
    acceptedAt: "",
    cooldownMinutes: 1,
    keepMessages: true,
    cooldownUntil: "",
    note: "",
    id: wire.ID,
    mailboxId: wire.MailboxID,
    mailboxAddress: wire.MailboxAddress,
    fromUserId: wire.FromUserID,
    fromEmail: wire.FromEmail,
    toUserId: wire.ToUserID,
    toEmail: wire.ToEmail,
    status: wire.Status,
    version: wire.Version,
    createdAt: wire.CreatedAt,
    expiresAt: wire.ExpiresAt,
  })
})

test("camelCase API responses remain compatible", () => {
  const item = normalizeMailboxPush(wire)
  assert.deepEqual(normalizeMailboxPush(item), item)
})

test("recipient can accept/reject; sender can only cancel", () => {
  const item = normalizeMailboxPush(wire)
  assert.deepEqual(mailboxPushActions(item, "recipient"), ["accept", "reject"])
  assert.deepEqual(mailboxPushActions(item, "sender"), ["cancel"])
  assert.deepEqual(mailboxPushActions(item, "unrelated"), [])
  assert.deepEqual(mailboxPushActions(item, undefined), [])
})

test("resolved, expired and missing-identity requests offer no actions", () => {
  const item = normalizeMailboxPush(wire)
  for (const status of ["accepted", "rejected", "cancelled", "expired"]) {
    assert.deepEqual(mailboxPushActions({ ...item, status }, "recipient"), [])
  }
  assert.deepEqual(mailboxPushActions({ ...item, id: "" }, "recipient"), [])
  assert.equal(normalizeMailboxPush({}).status, "expired")
})

test("configured options survive normalization", () => {
  const item = normalizeMailboxPush({
    ...wire,
    keepMessages: false,
    cooldownUntil: "2030-01-01T00:00:00Z",
    note: "synthetic",
  })
  assert.equal(item.keepMessages, false)
  assert.equal(item.note, "synthetic")
  assert.equal(item.cooldownUntil, "2030-01-01T00:00:00Z")
})

test("cooling transfers only allow the sender to withdraw before the server deadline", () => {
  const item = {
    ...normalizeMailboxPush(wire),
    status: "cooling",
    cooldownUntil: "2099-01-01T00:00:00Z",
  }
  assert.deepEqual(mailboxPushActions(item, "sender"), ["cancel"])
  assert.deepEqual(mailboxPushActions(item, "recipient"), [])
  assert.deepEqual(
    mailboxPushActions({ ...item, cooldownUntil: "2000-01-01T00:00:00Z" }, "sender"),
    []
  )
  assert.deepEqual(mailboxPushActions({ ...item, status: "failed" }, "sender"), [])
})

import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import ts from "typescript"

const source = readFileSync(new URL("../src/lib/mail-action-policy.ts", import.meta.url), "utf8")
const context = { exports: {} }
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context)
const { mailBulkActions, mailActionPolicy } = context.exports
const actions = (folders, starred = false) => Array.from(mailBulkActions(folders.map(folder => ({ folder })), starred)).sort()

test("restricted folders expose only deletion in ordinary views", () => {
  for (const folder of ["Drafts", "Sent", "Trash", "Spam"]) {
    assert.deepEqual(actions([folder]), ["delete"])
    assert.equal(mailActionPolicy(folder).archive, false)
    assert.equal(mailActionPolicy(folder).read, false)
  }
})
test("archive offers cancel archive and deletion", () => {
  assert.deepEqual(actions(["Archive"]), ["delete", "unarchive"])
})
test("mixed selections use shared actions without moving restricted messages", () => {
  assert.deepEqual(actions(["Inbox", "Sent"]), ["delete"])
  assert.deepEqual(actions(["Archive", "Inbox"]), ["delete"])
  assert.deepEqual(actions([]), [])
  assert.deepEqual(actions(["Sent", "Archive"], true), ["delete", "star", "unstar"])
  assert.equal(actions(["Inbox"]).includes("archive"), true)
})

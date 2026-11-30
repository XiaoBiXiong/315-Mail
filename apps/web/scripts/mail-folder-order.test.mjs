import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import ts from "typescript"

const source = readFileSync(new URL("../src/lib/mail-folder-order.ts", import.meta.url), "utf8")
const pureSource = source.slice(source.indexOf("export function applyMailFolderOrder"))
const code = ts.transpileModule(pureSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const context = { exports: {} }
vm.runInNewContext(code, context)
const { applyMailFolderOrder, mergeMailFolderOrder } = context.exports
const sort = (names, order) => Array.from(applyMailFolderOrder(names, order, (x) => x))

test("one account order applies to different and transferred mailboxes by name", () => {
  const owner = ["folder:Sent", "custom:工作", "starred", "folder:Inbox"]
  assert.deepEqual(sort(["folder:Inbox", "folder:Sent", "starred"], owner), ["folder:Sent", "starred", "folder:Inbox"])
  assert.deepEqual(sort(["folder:Inbox", "custom:工作", "starred", "folder:Sent"], owner), owner)
  const recipient = ["starred", "folder:Inbox", "folder:Sent"]
  assert.deepEqual(sort(["folder:Inbox", "custom:工作", "starred", "folder:Sent"], recipient), [...recipient, "custom:工作"])
})

test("editing a limited mailbox keeps the order of absent folders and permissions do not reveal items", () => {
  const saved = ["folder:Sent", "custom:工作", "starred", "folder:Inbox", "scheduled"]
  const merged = Array.from(mergeMailFolderOrder(saved, ["folder:Inbox", "starred", "folder:Sent"]))
  assert.deepEqual(merged, ["folder:Inbox", "custom:工作", "starred", "folder:Sent", "scheduled"])
  assert.deepEqual(sort(["folder:Inbox"], merged), ["folder:Inbox"])
})

test("new folders append, removed folders do not appear, empty account order restores defaults", () => {
  const visible = ["folder:Inbox", "starred", "custom:新文件夹"]
  assert.deepEqual(sort(visible, ["custom:已删除", "starred", "folder:Inbox"]), ["starred", "folder:Inbox", "custom:新文件夹"])
  assert.deepEqual(sort(visible, []), visible)
})

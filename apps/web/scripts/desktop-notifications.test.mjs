import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import ts from "typescript"

const source = readFileSync(new URL("../src/lib/desktop-notifications.ts", import.meta.url), "utf8")
function load(permission, storage) {
  const context = { exports: {}, window: { Notification: {} }, Notification: { permission }, localStorage: storage }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context)
  return context.exports
}
test("notifications require browser consent and support explicit opt-out", () => {
  const values = new Map()
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  for (const permission of ["default", "denied"]) assert.equal(load(permission, storage).desktopNotificationsEnabled(), false)
  const api = load("granted", storage)
  assert.equal(api.desktopNotificationsEnabled(), true)
  api.setNotificationPreference(false)
  assert.equal(api.desktopNotificationsEnabled(), false)
  assert.equal(load("granted", storage).desktopNotificationsEnabled(), false)
  api.setNotificationPreference(true)
  assert.equal(api.desktopNotificationsEnabled(), true)
})
test("notification opt-out works even when storage is blocked", () => {
  const denied = () => { throw new Error("blocked storage") }
  const api = load("granted", { getItem: denied, setItem: denied })
  api.setNotificationPreference(false)
  assert.equal(api.desktopNotificationsEnabled(), false)
})

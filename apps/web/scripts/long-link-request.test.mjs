import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import test from "node:test"
import ts from "typescript"

const source = fs.readFileSync(new URL("../src/lib/long-link-request.ts", import.meta.url), "utf8")
function load(fetch) {
  const exports = {}
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(code, { exports, fetch })
  return exports
}
test("passwordless reads keep site verification cookies for all public endpoints", async () => {
  const calls = []
  const lib = load(async (url, init) => {
    calls.push({ url, init })
    return new Response("{}", { status: 200 })
  })
  for (const path of ["/api/public/long-link", "/api/public/long-link/messages/1", "/api/public/long-link/attachments/1"]) {
    await lib.fetchLongLink(path, { headers: { "X-Mailbox-Link": "synthetic" } })
  }
  assert.equal(calls.length, 3)
  for (const { init } of calls) {
    assert.equal(init.credentials, "same-origin")
    assert.equal(init.cache, "no-store")
    assert.equal(init.referrerPolicy, "no-referrer")
  }
})
test("site gate 401 never becomes a mailbox password prompt", async () => {
  for (const [headers, expected] of [[{}, 401], [{ "X-Long-Link-Error": "password_required" }, 460]]) {
    const lib = load(async () => new Response("{}", { status: 401, headers }))
    await assert.rejects(lib.fetchLongLink("/api/public/long-link", {}), (error) => error.status === expected)
  }
})

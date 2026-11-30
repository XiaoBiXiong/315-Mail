import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import assert from "node:assert/strict"

test("primitive checker rejects tags split across lines", () => {
  const root = mkdtempSync(join(tmpdir(), "mail315-shadcn-"))
  try {
    mkdirSync(join(root, "src"))
    writeFileSync(join(root, "src", "sample.tsx"), "export const sample = <button\n type='button'>test</button>\n")
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./check-shadcn.mjs", import.meta.url))], { cwd: root, encoding: "utf8" })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /sample.tsx:1/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

import assert from "node:assert/strict"
import test from "node:test"
import * as React from "react"
import { sourceLoader } from "./i18n-test-loader.mjs"

async function render(user, pathname) {
  let prefetched = 0
  let mailLoaded = 0
  const mocks = {
    react: { ...React, useEffect: (effect) => effect() },
    "@tanstack/react-query": { useQueryClient: () => ({ prefetchQuery: async () => prefetched++ }) },
    "@/hooks/use-me": { useMe: () => ({ data: { user } }) },
    "@/lib/mail-queries": { mailboxListQuery: { queryKey: ["mailboxes"] } },
    "@/components/auth-guard": { AuthGuard: () => null },
    "@/components/auth-states": { AuthLoading: () => null },
    get "@/pages/mail"() { mailLoaded++; return {} },
  }
  const load = sourceLoader({ window: { location: { pathname } }, moduleMocks: mocks })
  const { PrivateShell } = load("src/components/private-shell.tsx")
  PrivateShell()
  await Promise.resolve()
  await Promise.resolve()
  return { prefetched, mailLoaded }
}

test("anonymous and unresolved sessions do not fetch mailbox data or the mail page", async () => {
  assert.deepEqual(await render(null, "/"), { prefetched: 0, mailLoaded: 0 })
  assert.deepEqual(await render(undefined, "/"), { prefetched: 0, mailLoaded: 0 })
})
test("confirmed sessions retain the root mailbox prefetch", async () => {
  assert.deepEqual(await render({ id: "fixture-user" }, "/"), { prefetched: 1, mailLoaded: 1 })
})
test("profile visits do not initiate the mailbox prefetch", async () => {
  assert.deepEqual(await render({ id: "fixture-user" }, "/profile"), { prefetched: 0, mailLoaded: 0 })
})

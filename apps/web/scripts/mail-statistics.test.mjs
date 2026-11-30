import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { sourceLoader } from "./i18n-test-loader.mjs"

const empty = {
  totalMessages: 0, unreadMessages: 0, starredMessages: 0,
  attachmentCount: 0, attachmentBytes: 0, storageBytes: 0,
  totalStorageBytes: 0, totalStorageUsedBytes: 0, byFolder: [],
}

function render(language, overrides = {}) {
  const load = sourceLoader({ window: {
    localStorage: { getItem: () => language },
    navigator: { language },
  } })
  const { MailStatistics } = load("src/components/mail-statistics.tsx")
  return renderToStaticMarkup(React.createElement(MailStatistics, {
    stats: { ...empty, ...overrides }, folderLabel: (name) => name,
  }))
}

test("empty mailbox renders localized empty state without invalid ratios", () => {
  for (const [language, label] of [["zh-CN", "暂无邮件数据"], ["zh-TW", "暫無郵件資料"], ["en", "No message data"]]) {
    const html = render(language)
    assert.ok(html.includes(label))
    assert.ok(!html.includes("NaN"))
    assert.ok(!html.includes("Infinity"))
    assert.ok(html.includes('stroke-dasharray="0 100"'))
  }
})

test("statistics use message counts and escape folder names", () => {
  const html = render("en", {
    totalMessages: 10, unreadMessages: 2, storageBytes: 2048,
    totalStorageUsedBytes: 2048, totalStorageBytes: 1024,
    byFolder: [{ folder: '<img src=x onerror=alert(1)>', role: "inbox", count: 10, unread: 2, bytes: 2048 }],
  })
  assert.ok(html.includes('stroke-dasharray="80 100"'))
  assert.ok(html.includes("width:100%"))
  assert.ok(!html.includes("width:200%"))
  assert.ok(html.includes("&lt;img"))
  assert.ok(!html.includes("<img"))
})

test("storage summaries show usage independently of the account quota in every language", () => {
  for (const language of ["zh-CN", "zh-TW", "en"]) {
    const usage = { storageBytes: 90, totalStorageUsedBytes: 92160, attachmentBytes: 8192, attachmentCount: 2 }
    const unlimited = render(language, usage)
    for (const totalStorageBytes of [1, 102400, 1048576]) {
      assert.equal(render(language, { ...usage, totalStorageBytes }), unlimited)
    }
  }
})

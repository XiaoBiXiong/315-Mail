import assert from "node:assert/strict"
import test from "node:test"
import { sourceLoader } from "./i18n-test-loader.mjs"

function setup(storageFails = false) {
  return sourceLoader({
    lazyLanguageData: true,
    window: {
      navigator: { language: "zh-CN" },
      localStorage: {
        getItem() { if (storageFails) throw Error("blocked"); return null },
        setItem() { if (storageFails) throw Error("blocked") },
      },
      dispatchEvent() {},
    },
    CustomEvent: class { constructor(type) { this.type = type } },
  })("src/lib/language.tsx")
}

test("simplified Chinese renders without downloading the full dictionary", async () => {
  const language = setup()
  const initial = Object.keys(language.exactTranslations).length
  assert.ok(initial < 20)
  await language.ensureLanguageData("zh-CN")
  assert.equal(Object.keys(language.exactTranslations).length, initial)
  assert.equal(language.uiText("收件箱", undefined, "zh-CN"), "收件箱")
  assert.equal(language.uiText("超级管理员", undefined, "zh-CN"), "管理")
})

test("other languages share one asynchronous load and preserve translations", async () => {
  const language = setup()
  const first = language.ensureLanguageData("en")
  assert.equal(first, language.ensureLanguageData("zh-TW"))
  await first
  assert.ok(Object.keys(language.exactTranslations).length > 2000)
  assert.equal(language.uiText("收件箱", undefined, "en"), "Inbox")
  assert.equal(language.uiText("{0} 项", [1], "en"), "1 item")
  assert.match(language.uiText("收件箱", undefined, "zh-TW"), /收件/)
  assert.equal(language.uiText("收件箱", undefined, "zh-CN"), "收件箱")
})

test("language loading works when browser storage is unavailable", async () => {
  const language = setup(true)
  await language.ensureLanguageData("en")
  language.setStoredLanguage("en")
  assert.equal(language.getInitialLanguage(), "en")
  assert.equal(language.uiText("收件箱"), "Inbox")
})

import test from "node:test"
import assert from "node:assert/strict"
import { sourceLoader } from "./i18n-test-loader.mjs"

test("safe mailbox errors survive API wrapping before translations load", () => {
  const load = sourceLoader({ lazyLanguageData: true })
  const { ApiError, errorMessage } = load("src/lib/ui-errors.ts")
  const error = new ApiError(409, "该邮箱地址已被占用")
  assert.equal(error.message, "该邮箱已注册，请更换创建")
  assert.equal(errorMessage(error), "该邮箱已注册，请更换创建")
  assert.equal(errorMessage(new ApiError(409, "mailbox retention has expired")), "邮箱保留期已结束，无法恢复")
  assert.equal(errorMessage(new ApiError(500, "private SQL detail")), "操作未完成，请稍后重试")
})

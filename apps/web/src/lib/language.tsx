import chineseOverrides from "./language-zh-cn.json"
import type { Translation } from "./language-data"
import * as React from "react"

export type Language = "zh-CN" | "zh-TW" | "en"

export const LANGUAGE_STORAGE_KEY = "lanqin:language"

export const languageOptions: {
  value: Language
  label: string
  shortLabel: string
  htmlLang: string
}[] = [
  { value: "zh-CN", label: "简体中文", shortLabel: "简", htmlLang: "zh-CN" },
  { value: "zh-TW", label: "繁體中文", shortLabel: "繁", htmlLang: "zh-TW" },
  { value: "en", label: "English", shortLabel: "EN", htmlLang: "en" },
]

let sessionLanguage: Language | undefined

const languageValues = new Set(languageOptions.map((item) => item.value))

export function getInitialLanguage(): Language {
  if (typeof window === "undefined") return "zh-CN"
  let stored: string | null = null
  try {
    stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
  } catch {
    /* Storage may be unavailable. */
  }
  if (sessionLanguage) return sessionLanguage
  if (stored && languageValues.has(stored as Language)) return stored as Language
  const browserLanguage = window.navigator.language.toLowerCase()
  if (
    browserLanguage.startsWith("zh-tw") ||
    browserLanguage.startsWith("zh-hk") ||
    browserLanguage.startsWith("zh-mo")
  )
    return "zh-TW"
  if (browserLanguage.startsWith("en")) return "en"
  return "zh-CN"
}

export function setStoredLanguage(language: Language) {
  sessionLanguage = language
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    /* Keep the current session language. */
  }
  window.dispatchEvent(new CustomEvent("lanqin:language", { detail: language }))
}

export function useLanguage() {
  const [language, setLanguageState] = React.useState<Language>(getInitialLanguage)
  React.useEffect(() => {
    function sync(event: Event) {
      if (event.type === "storage") sessionLanguage = undefined
      const next = getInitialLanguage()
      void ensureLanguageData(next)
        .then(() => setLanguageState(next))
        .catch(() => undefined)
    }
    window.addEventListener("storage", sync)
    window.addEventListener("lanqin:language", sync)
    return () => {
      window.removeEventListener("storage", sync)
      window.removeEventListener("lanqin:language", sync)
    }
  }, [])
  const setLanguage = React.useCallback((nextLanguage: Language) => {
    void ensureLanguageData(nextLanguage)
      .then(() => {
        setStoredLanguage(nextLanguage)
        setLanguageState(nextLanguage)
      })
      .catch(() => undefined)
  }, [])
  return [language, setLanguage] as const
}

export const exactTranslations: Record<string, Translation> = Object.fromEntries(
  Object.entries(chineseOverrides).map(([key, value]) => [
    key,
    { "zh-CN": value, "zh-TW": key, en: key },
  ])
)
const templateTranslations: typeof import("./language-data").templateTranslations = []
let languageDataReady = false
let languageDataPending: Promise<void> | undefined

export function installTranslations(data: typeof import("./language-data")) {
  Object.assign(exactTranslations, data.exactTranslations)
  templateTranslations.splice(0, templateTranslations.length, ...data.templateTranslations)
  languageDataReady = true
}

export function ensureLanguageData(language: Language): Promise<void> {
  if (language === "zh-CN" || languageDataReady) return Promise.resolve()
  if (!languageDataPending) {
    languageDataPending = import("./language-data")
      .then(installTranslations)
      .catch((error: unknown) => {
        languageDataPending = undefined
        throw error
      })
  }
  return languageDataPending
}

export function translateUiText(value: string, language: Language): string {
  if (!value) return value
  if (Object.prototype.hasOwnProperty.call(exactTranslations, value))
    return exactTranslations[value][language] ?? value
  if (language === "zh-CN") return value
  const match = value.match(/^(\s*)([\s\S]*?)(\s*)$/)
  const leading = match?.[1] || ""
  const text = match?.[2] || value
  const trailing = match?.[3] || ""
  if (!text) return value
  const translated = translateCore(text, language)
  return `${leading}${translated}${trailing}`
}

function translateCore(text: string, language: Exclude<Language, "zh-CN">): string {
  const exact = Object.prototype.hasOwnProperty.call(exactTranslations, text)
    ? exactTranslations[text]
    : undefined
  if (exact) return exact[language]
  for (const rule of templateTranslations) {
    if (rule.pattern.test(text)) return text.replace(rule.pattern, rule[language])
  }
  return text
}

// UI messages retain their source and arguments until render, so open notices
// follow language changes without translating user-provided parameter values.
export type UiMessage = {
  key: string
  values?: readonly UiValue[]
  lines?: readonly UiText[]
}
export type UiText = string | UiMessage
export type UiValue = string | number | undefined | null | { date: string } | UiMessage

export function uiMessage(key: string, values?: readonly UiValue[]): UiMessage {
  return { key, values }
}

export function uiText(
  value: UiText,
  values?: readonly UiValue[],
  language = getInitialLanguage()
): string {
  if (typeof value !== "string" && value.lines)
    return value.lines.map((line) => uiText(line, undefined, language)).join("\n")
  const source = typeof value === "string" ? value : value.key
  const parameters = typeof value === "string" ? values : value.values
  let translated = translateUiText(source, language)
  const entry = Object.prototype.hasOwnProperty.call(exactTranslations, source)
    ? exactTranslations[source]
    : undefined
  if (language === "en" && entry?.enOne && parameters) {
    const count = parameters[entry.pluralIndex ?? 0]
    if (typeof count === "number" && new Intl.PluralRules(language).select(count) === "one")
      translated = entry.enOne
  }
  return parameters
    ? translated.replace(/\{(\d+)\}/g, (match, index: string) => {
        if (!(Number(index) in parameters)) return match
        const parameter = parameters[Number(index)]
        if (typeof parameter === "number") return new Intl.NumberFormat(language).format(parameter)
        if (parameter && typeof parameter === "object") {
          if ("key" in parameter) return uiText(parameter, undefined, language)
          const date = new Date(parameter.date)
          return Number.isNaN(date.getTime())
            ? ""
            : new Intl.DateTimeFormat(language, {
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              }).format(date)
        }
        return String(parameter ?? "")
      })
    : translated
}

export function LanguageDomSync() {
  const [language] = useLanguage()
  React.useEffect(() => {
    document.documentElement.lang = language
  }, [language])
  return null
}

export function UiLabel({ text }: { text: UiText }) {
  const [language] = useLanguage()
  return <>{uiText(text, undefined, language)}</>
}

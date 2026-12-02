import * as React from "react"
import { ArrowLeft, Copy, Download, Image, Mail, RefreshCw } from "lucide-react"
import { useLocation } from "react-router-dom"
import { uiText, useLanguage } from "@/lib/language"
import { MailHtmlFrame } from "@/components/mail-html-frame"
import { LanguageSelector } from "@/components/language-selector"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { useToast } from "@/hooks/use-toast"
import type { Attachment } from "@/lib/api-types"

type Message = {
  id: string
  subject: string
  from: string
  fromName?: string
  receivedAt: string
  snippet?: string
  bodyText?: string
  bodyHtml?: string
  attachments?: Attachment[]
}
type Inbox = {
  address: string
  expiresAt: string
  items: Message[]
  total: number
  version: number
}
import { LinkError, fetchLongLink } from "@/lib/long-link-request"

export function LongLinkPage() {
  const [language] = useLanguage()
  const location = useLocation()
  const token = location.hash.slice(1)
  const { toast } = useToast()
  const [password, setPassword] = React.useState("")
  const [credential, setCredential] = React.useState("")
  const [inbox, setInbox] = React.useState<Inbox | null>(null)
  const [message, setMessage] = React.useState<Message | null>(null)
  const [selected, setSelected] = React.useState("")
  const [page, setPage] = React.useState(1)
  const [reload, setReload] = React.useState(0)
  const [error, setError] = React.useState(0)
  const [loading, setLoading] = React.useState(true)
  const [downloading, setDownloading] = React.useState(false)
  const [imagePermission, setImagePermission] = React.useState("")
  const imageKey = `${token}:${selected}`
  const showImages = imagePermission === imageKey
  const revision = React.useRef(0)
  React.useEffect(() => {
    setInbox(null)
    setMessage(null)
    setSelected("")
    setCredential("")
    setPassword("")
    setPage(1)
    setError(0)
    setImagePermission("")
  }, [token])
  const headers = React.useMemo(
    () => ({ "X-Mailbox-Link": token, "X-Link-Password": encodeURIComponent(credential) }),
    [token, credential]
  )
  React.useEffect(() => {
    const robots = document.createElement("meta")
    robots.name = "robots"
    robots.content = "noindex,nofollow,noarchive"
    const referrer = document.createElement("meta")
    referrer.name = "referrer"
    referrer.content = "no-referrer"
    document.head.append(robots, referrer)
    return () => {
      robots.remove()
      referrer.remove()
    }
  }, [])
  React.useEffect(() => {
    let stopped = false
    let timer: number | undefined
    let controller: AbortController | undefined
    const ownRevision = ++revision.current
    async function load() {
      if (stopped) return
      if (document.hidden) {
        timer = window.setTimeout(() => void load(), 5000)
        return
      }
      controller = new AbortController()
      const timeout = window.setTimeout(() => controller?.abort(), 15000)
      try {
        if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new LinkError(404)
        const res = await fetchLongLink(`/api/public/long-link?page=${page}`, {
          headers,
          signal: controller.signal,

          cache: "no-store",
          referrerPolicy: "no-referrer",
        })
        if (!res.ok) throw new LinkError(res.status)
        const value: Inbox = await res.json()
        let detail: Message | null = null
        if (selected) {
          const response = await fetchLongLink(
            `/api/public/long-link/messages/${encodeURIComponent(selected)}`,
            {
              headers,
              signal: controller.signal,

              cache: "no-store",
              referrerPolicy: "no-referrer",
            }
          ).catch((error: unknown) => {
            if (error instanceof LinkError && error.status === 404) return null
            throw error
          })
          if (response) detail = (await response.json()) as Message
        }
        if (stopped || revision.current !== ownRevision) return
        setInbox(value)
        setMessage(detail)
        setError(0)
        if (selected && !detail) setSelected("")
      } catch (e) {
        if (stopped || revision.current !== ownRevision) return
        const status = e instanceof LinkError ? e.status : 503
        setError(status)
        setInbox(null)
        setMessage(null)
        if (status === 460 || status === 401 || status === 403 || status === 404) return
      } finally {
        window.clearTimeout(timeout)
        if (!stopped) setLoading(false)
      }
      if (!stopped) timer = window.setTimeout(() => void load(), 5000)
    }
    setLoading(true)
    setMessage(null)
    void load()
    return () => {
      stopped = true
      controller?.abort()
      window.clearTimeout(timer)
      revision.current = ownRevision + 1
    }
  }, [token, headers, page, selected, reload])
  React.useEffect(() => {
    if (!inbox?.expiresAt) return
    const remaining = new Date(inbox.expiresAt).getTime() - Date.now()
    const timer = window.setTimeout(
      () => {
        if (new Date(inbox.expiresAt).getTime() <= Date.now()) {
          setInbox(null)
          setMessage(null)
          setError(404)
        }
        setReload((v) => v + 1)
      },
      Math.min(Math.max(remaining, 0), 2147483647)
    )
    return () => window.clearTimeout(timer)
  }, [inbox?.expiresAt])
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast({ title: uiText("已复制") })
    } catch {
      toast({ title: uiText("复制失败，请手动复制"), variant: "destructive" })
    }
  }
  async function download(att: Attachment) {
    setDownloading(true)
    const current = revision.current
    try {
      const res = await fetchLongLink(
        `/api/public/long-link/attachments/${encodeURIComponent(att.id)}`,
        {
          headers,

          cache: "no-store",
          referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(120000),
        }
      )
      if (!res.ok) throw new LinkError(res.status)
      const blob = await res.blob()
      if (current !== revision.current) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = att.filename
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      toast({ title: uiText("下载失败，请刷新后重试"), variant: "destructive" })
    } finally {
      setDownloading(false)
    }
  }
  const codes = [...new Set((message?.bodyText || "").match(/\b\d{4,8}\b/g) || [])].slice(0, 3)
  return (
    <main
      className="mx-auto min-h-svh w-full max-w-3xl space-y-4 p-3 sm:p-6"
      data-lanqin-i18n-ignore
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Mail className="h-5 w-5 shrink-0" />
          <h1 className="break-all text-base font-semibold">
            {inbox?.address || uiText("长效链接")}
          </h1>
          {inbox && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={uiText("复制邮箱地址")}
              onClick={() => void copy(inbox.address)}
            >
              <Copy className="h-4 w-4" />
            </Button>
          )}
        </div>
        <LanguageSelector />
      </header>
      {error === 460 ? (
        <form
          className="mx-auto max-w-sm space-y-3 py-8"
          onSubmit={(e) => {
            e.preventDefault()
            setCredential(password)
            setReload((v) => v + 1)
          }}
        >
          <Label htmlFor="reader-password">{uiText("请输入正确的访问密码")}</Label>
          <Input
            id="reader-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit">{uiText("打开邮箱")}</Button>
        </form>
      ) : error ? (
        <div className="space-y-3 py-12 text-center">
          <p role="alert">
            {uiText(
              error === 401
                ? "网站验证已过期，请刷新页面后重试"
                : error === 403 || error === 404
                  ? "链接已失效或不可用"
                  : error === 429
                    ? "请求过于频繁，请稍后重试"
                    : "网络连接中断，请重试"
            )}
          </p>
          <Button
            variant="outline"
            onClick={() => (error === 401 ? window.location.reload() : setReload((v) => v + 1))}
          >
            {uiText("重试")}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="outline">{uiText("只读收信 · 每5秒刷新")}</Badge>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setReload((v) => v + 1)}
              aria-label={uiText("刷新")}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
          {selected ? (
            <section className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button size="sm" variant="outline" onClick={() => setSelected("")}>
                  <ArrowLeft className="mr-1 h-4 w-4" />
                  {uiText("返回邮件列表")}
                </Button>
                {message?.bodyHtml && /<img\b|url\s*\(/i.test(message.bodyHtml) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setImagePermission(showImages ? "" : imageKey)}
                    aria-pressed={showImages}
                  >
                    <Image className="mr-1 h-4 w-4" />
                    {uiText(showImages ? "隐藏邮件图片" : "显示邮件图片")}
                  </Button>
                )}
              </div>
              {message && (
                <>
                  <h2 className="break-words text-lg font-semibold">
                    {message.subject || uiText("无主题")}
                  </h2>
                  <p className="break-all text-xs text-muted-foreground">
                    {message.fromName || message.from} ·{" "}
                    {new Date(message.receivedAt).toLocaleString(language)}
                  </p>
                  {codes.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {codes.map((code) => (
                        <Button
                          key={code}
                          size="sm"
                          variant="outline"
                          onClick={() => void copy(code)}
                        >
                          {uiText("复制验证码 {0}", [code])}
                        </Button>
                      ))}
                    </div>
                  )}
                  <div className="min-w-0 overflow-hidden rounded-lg border">
                    <MailHtmlFrame
                      key={`${token}:${message.id}`}
                      bodyHtml={message.bodyHtml}
                      bodyText={message.bodyText}
                      blockRemoteResources
                      allowRemoteImages={showImages}
                    />
                  </div>
                  {message.attachments?.map((att) => (
                    <Button
                      key={att.id}
                      variant="outline"
                      className="h-auto max-w-full whitespace-normal break-all"
                      disabled={downloading}
                      onClick={() => void download(att)}
                    >
                      <Download className="mr-2 h-4 w-4 shrink-0" />
                      {att.filename}
                    </Button>
                  ))}
                </>
              )}
            </section>
          ) : (
            <section className="min-w-0 divide-y rounded-lg border">
              {inbox?.items.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="flex h-auto w-full flex-col items-stretch gap-1 rounded-none p-3 text-left"
                  onClick={() => setSelected(item.id)}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {item.fromName || item.from}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {new Date(item.receivedAt).toLocaleString(language)}
                    </span>
                  </span>
                  <span className="truncate font-medium">{item.subject || uiText("无主题")}</span>
                  <span className="truncate text-xs text-muted-foreground">{item.snippet}</span>
                </Button>
              ))}
              {!inbox?.items.length && (
                <div className="py-16 text-center text-sm text-muted-foreground">
                  {uiText(loading ? "加载中…" : "等待收信")}
                </div>
              )}
            </section>
          )}
          {!selected && (inbox?.total || 0) > 30 && (
            <div className="flex justify-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                {uiText("上一页")}
              </Button>
              <span>{page}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={page * 30 >= (inbox?.total || 0)}
                onClick={() => setPage(page + 1)}
              >
                {uiText("下一页")}
              </Button>
            </div>
          )}
        </>
      )}
    </main>
  )
}

import * as React from "react"
import { Clock3, History, Share2 } from "lucide-react"
import type { MailboxPushRequest, MailboxShare } from "@/lib/api-types"
import { getInitialLanguage, uiText, useLanguage } from "@/lib/language"
import { mailboxPushActions } from "@/lib/mailbox-push"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type HistoryState = {
  loading: boolean
  error: boolean
  retry: () => void
}

function recordDate(value?: string) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) && date.getFullYear() > 1970
    ? date.toLocaleString(getInitialLanguage(), {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—"
}

function HistoryPanel({
  title,
  count,
  controls,
  children,
  loading,
  error,
  retry,
}: HistoryState & {
  title: string
  count: number
  controls?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section
      data-lanqin-i18n-ignore
      className="min-w-0 overflow-hidden rounded-lg border bg-background"
      aria-label={title}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4 sm:px-5">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          {title}
          {!loading && !error && (
            <Badge variant="secondary" className="tabular-nums">
              {count}
            </Badge>
          )}
        </h3>
        {controls}
      </div>
      {error ? (
        <div
          role="alert"
          className="flex min-h-40 flex-col items-center justify-center gap-3 p-5 text-sm"
        >
          <span>{uiText("记录加载失败")}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            {uiText("重试")}
          </Button>
        </div>
      ) : loading ? (
        <div aria-busy="true" className="min-h-24 sm:min-h-40" />
      ) : (
        children
      )}
    </section>
  )
}

function HistoryEmpty({ sharing }: { sharing?: boolean }) {
  const Icon = sharing ? Share2 : History
  return (
    <div className="grid min-h-28 place-items-center p-4 sm:min-h-44 sm:p-6 text-center">
      <div>
        <Icon aria-hidden="true" className="mx-auto mb-3 size-8 text-muted-foreground/60" />
        <div className="text-sm text-muted-foreground">
          {uiText(sharing ? "暂无共享记录" : "暂无转让记录")}
        </div>
      </div>
    </div>
  )
}

function RecordRow({
  address,
  status,
  counterpartLabel,
  counterpart,
  children,
  actions,
  compact = false,
}: {
  address: string
  status: React.ReactNode
  counterpartLabel: string
  counterpart: string
  children: React.ReactNode
  actions?: React.ReactNode
  compact?: boolean
}) {
  const [expanded, setExpanded] = React.useState(false)
  const detailsId = React.useId()
  if (compact)
    return (
      <article className="min-w-0 px-4 py-3 sm:px-5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <span
                className="min-w-0 break-all text-sm font-semibold leading-6"
                data-lanqin-i18n-ignore
              >
                {address}
              </span>
              <span className="shrink-0 pt-0.5">{status}</span>
            </div>
            <div className="flex gap-1.5 text-xs leading-5">
              <span className="shrink-0 text-muted-foreground">{counterpartLabel}</span>
              <span className="min-w-0 break-all" data-lanqin-i18n-ignore>
                {counterpart}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1 lg:shrink-0 [&_button]:h-7 [&_button]:px-2 [&_button]:text-xs">
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded(!expanded)}
            >
              {uiText(expanded ? "收起详情" : "详情")}
            </Button>
            {actions}
          </div>
        </div>
        {expanded && (
          <div
            id={detailsId}
            className="mt-3 space-y-1.5 border-t pt-3 text-xs leading-5 text-muted-foreground"
          >
            {children}
          </div>
        )}
      </article>
    )
  return (
    <article className="min-w-0 px-4 py-4 sm:px-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="break-all text-sm font-semibold leading-6" data-lanqin-i18n-ignore>
            {address}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-1.5 text-sm leading-6">
            <span className="text-muted-foreground">{counterpartLabel}</span>
            <span className="min-w-0 break-all font-medium" data-lanqin-i18n-ignore>
              {counterpart}
            </span>
          </div>
        </div>
        <div className="shrink-0 pt-0.5">{status}</div>
      </div>
      <div className="mt-2 space-y-1.5 text-xs leading-5 text-muted-foreground">{children}</div>
      {actions && <div className="mt-3 flex flex-wrap justify-end gap-2">{actions}</div>}
    </article>
  )
}

type TransferAction = "accept" | "reject" | "cancel"

export function TransferHistory({
  items,
  userId,
  pending,
  onAction,
  ...state
}: HistoryState & {
  items: MailboxPushRequest[]
  userId?: string
  pending: boolean
  onAction: (id: string, action: TransferAction) => void
}) {
  useLanguage()
  const [view, setView] = React.useState("all")
  const [now, setNow] = React.useState(Date.now)
  const cooling = items.some((item) => item.status === "cooling")
  React.useEffect(() => {
    if (!cooling) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [cooling])
  const displayed = items.filter(
    (item) =>
      view === "all" || (view === "sent" ? item.fromUserId === userId : item.toUserId === userId)
  )
  return (
    <HistoryPanel
      {...state}
      title={uiText("转让记录")}
      count={displayed.length}
      controls={
        <div className="flex flex-wrap gap-1" role="group" aria-label={uiText("转让方向")}>
          {(["all", "sent", "received"] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={view === value ? "secondary" : "ghost"}
              aria-pressed={view === value}
              className="h-8 px-3 text-xs"
              onClick={() => setView(value)}
            >
              {uiText(value === "all" ? "全部" : value === "sent" ? "我发起的" : "转让给我")}
            </Button>
          ))}
        </div>
      }
    >
      {displayed.length === 0 ? (
        <HistoryEmpty />
      ) : (
        <div className="divide-y">
          {displayed.map((item) => {
            const sent = item.fromUserId === userId
            const remaining = Math.max(
              0,
              Math.ceil((Date.parse(item.cooldownUntil || "") - now) / 1000)
            )
            const status = {
              pending: "待接受",
              cooling: remaining > 0 ? "冷静期内" : "等待自动交接",
              accepted: "已完成",
              rejected: "已拒绝",
              cancelled: "已撤回",
              expired: "已过期",
              failed: "交接失败",
            } as const
            const actions = mailboxPushActions(item, userId)
            return (
              <RecordRow
                key={item.id}
                address={item.mailboxAddress}
                counterpartLabel={uiText(sent ? "转让给" : "来自")}
                counterpart={sent ? item.toEmail : item.fromEmail}
                status={
                  <Badge
                    variant="secondary"
                    className={cn(
                      "whitespace-nowrap font-normal",
                      item.status === "accepted" &&
                        "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
                      item.status === "cooling" &&
                        "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
                      item.status === "failed" && "bg-destructive/10 text-destructive"
                    )}
                  >
                    {uiText(status[item.status])}
                  </Badge>
                }
                actions={
                  actions.length > 0
                    ? actions.map((action) => (
                        <Button
                          key={action}
                          size="sm"
                          variant={action === "accept" ? "default" : "outline"}
                          disabled={pending}
                          onClick={() => onAction(item.id, action)}
                        >
                          {uiText(
                            action === "accept" ? "接受" : action === "reject" ? "拒绝" : "撤回"
                          )}
                        </Button>
                      ))
                    : undefined
                }
              >
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>{uiText(item.keepMessages === false ? "不保留邮件" : "保留邮件")}</span>
                  <span>{uiText("冷静期 {0} 分钟", [item.cooldownMinutes ?? 1])}</span>
                </div>
                {item.status === "cooling" && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium text-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock3 aria-hidden="true" className="size-3.5" />
                      {uiText("交接时间 {0}", [recordDate(item.cooldownUntil)])}
                    </span>
                    {remaining > 0 && (
                      <span className="tabular-nums">
                        {uiText("剩余 {0}", [
                          `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`,
                        ])}
                      </span>
                    )}
                  </div>
                )}
                {item.status === "failed" && (
                  <div className="text-destructive">{uiText("交接失败，邮箱仍归原持有人")}</div>
                )}
                {item.note && (
                  <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                    <span>{uiText("备注")}：</span>
                    <span data-lanqin-i18n-ignore>{item.note}</span>
                  </div>
                )}
                <div>{uiText("发起时间 {0}", [recordDate(item.createdAt)])}</div>
              </RecordRow>
            )
          })}
        </div>
      )}
    </HistoryPanel>
  )
}

export function SharingHistory({
  items,
  view,
  onViewChange,
  scopeNames,
  onAudit,
  onEdit,
  onRevoke,
  onLeave,
  ...state
}: HistoryState & {
  items: MailboxShare[]
  view: "sent" | "received"
  onViewChange: (value: "sent" | "received") => void
  scopeNames: (share: MailboxShare) => string
  onAudit: (share: MailboxShare) => void
  onEdit: (share: MailboxShare) => void
  onRevoke: (share: MailboxShare) => void
  onLeave: (share: MailboxShare) => void
}) {
  useLanguage()
  return (
    <HistoryPanel
      {...state}
      title={uiText("共享记录")}
      count={items.length}
      controls={
        <div className="flex flex-wrap gap-1" role="group" aria-label={uiText("共享方向")}>
          {(["sent", "received"] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={view === value ? "secondary" : "ghost"}
              aria-pressed={view === value}
              className="h-8 px-3 text-xs"
              onClick={() => onViewChange(value)}
            >
              {uiText(value === "sent" ? "我发起的" : "共享给我")}
            </Button>
          ))}
        </div>
      }
    >
      {items.length === 0 ? (
        <HistoryEmpty sharing />
      ) : (
        <div className="divide-y">
          {items.map((share) => {
            const active = share.status === "active" || share.status === "expiring"
            const labels = {
              active: "生效中",
              expiring: "即将到期",
              expired: "已过期",
              revoked: "已撤销",
              left: view === "sent" ? "对方已退出" : "已退出",
            }
            return (
              <RecordRow
                key={share.id}
                compact
                address={share.mailboxAddress}
                counterpartLabel={uiText(view === "sent" ? "共享给" : "来自")}
                counterpart={view === "sent" ? share.sharedWithEmail : share.ownerEmail}
                status={
                  <Badge
                    variant="secondary"
                    className={cn(
                      "whitespace-nowrap font-normal",
                      share.status === "active" &&
                        "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
                      share.status === "expiring" &&
                        "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
                    )}
                  >
                    {uiText(labels[share.status])}
                  </Badge>
                }
                actions={
                  view === "sent" ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => onAudit(share)}>
                        {uiText("查看审计")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => onEdit(share)}>
                        {uiText(active ? "编辑共享" : "续期或恢复")}
                      </Button>
                      {share.status !== "revoked" && share.status !== "left" && (
                        <Button size="sm" variant="outline" onClick={() => onRevoke(share)}>
                          {uiText("撤销共享")}
                        </Button>
                      )}
                    </>
                  ) : active ? (
                    <Button size="sm" variant="outline" onClick={() => onLeave(share)}>
                      {uiText("退出共享")}
                    </Button>
                  ) : undefined
                }
              >
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>{uiText(share.scope === "all" ? "全部内容" : "自定义范围")}</span>
                  <span>{uiText(share.allowAttachments ? "可下载附件" : "仅正文")}</span>
                </div>
                {share.scope === "custom" && (
                  <div className="break-words [overflow-wrap:anywhere]" data-lanqin-i18n-ignore>
                    {scopeNames(share)}
                  </div>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <span>
                    {share.expiresAt
                      ? uiText("{0} 到期", [recordDate(share.expiresAt)])
                      : uiText("永不过期")}
                  </span>
                  {share.lastAccessedAt && (
                    <span>{uiText("最后访问 {0}", [recordDate(share.lastAccessedAt)])}</span>
                  )}
                </div>
                <div>{uiText("创建时间 {0}", [recordDate(share.createdAt)])}</div>
              </RecordRow>
            )
          })}
        </div>
      )}
    </HistoryPanel>
  )
}

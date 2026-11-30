import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowRightLeft, Mail, Search, X } from "lucide-react"
import { api, type Mailbox, type ShareUser } from "@/lib/api"
import { uiText, useLanguage } from "@/lib/language"
import { errorMessage } from "@/lib/ui-errors"
import { useMe } from "@/hooks/use-me"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Textarea } from "@/components/ui/textarea"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export function MailboxTransferForm({
  mailboxes,
  initialMailboxId,
}: {
  mailboxes: Mailbox[]
  initialMailboxId: string
}) {
  useLanguage()
  const me = useMe()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [mailboxId, setMailboxId] = React.useState(initialMailboxId)
  const [search, setSearch] = React.useState("")
  const [query, setQuery] = React.useState("")
  const [recipient, setRecipient] = React.useState<ShareUser | null>(null)
  const [keepMessages, setKeepMessages] = React.useState(true)
  const [unit, setUnit] = React.useState<"minutes" | "hours">("minutes")
  const [duration, setDuration] = React.useState("1")
  const [note, setNote] = React.useState("")
  const durationNumber = Number(duration)
  const maxDuration = unit === "hours" ? 24 : 60
  const validDuration =
    Number.isInteger(durationNumber) && durationNumber >= 1 && durationNumber <= maxDuration
  function changeUnit(next: "minutes" | "hours") {
    if (next === unit) return
    setDuration("1")
    setUnit(next)
  }
  React.useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const users = useQuery({
    queryKey: ["share-users", query],
    queryFn: () => api.shareUsers(query),
    enabled: query.length >= 2 && !recipient,
  })
  const currentMailbox = mailboxes.find((mailbox) => mailbox.id === mailboxId)
  const results = (users.data?.items || []).filter((user) => user.id !== me.data?.user.id)
  const push = useMutation({
    mutationFn: ({ mailboxId: id, toUserId }: { mailboxId: string; toUserId: string }) =>
      api.createConfiguredMailboxTransfer(id, {
        toUserId,
        keepMessages,
        cooldownMinutes: durationNumber * (unit === "hours" ? 60 : 1),
        note: note.trim(),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mailbox-push-requests"] })
      setRecipient(null)
      setSearch("")
      setNote("")
      toast({ title: uiText("转移请求已发起，等待接收方确认") })
    },
  })
  const canSubmit =
    !!currentMailbox &&
    !!recipient &&
    recipient.id !== me.data?.user.id &&
    validDuration &&
    !push.isPending
  return (
    <Card className="rounded-lg shadow-none" data-lanqin-i18n-ignore>
      <CardHeader className="p-4 sm:p-6">
        <CardTitle className="text-lg leading-7">{uiText("发起邮箱转让")}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-0 sm:px-6 sm:pb-6">
        <form
          className="space-y-3 sm:space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSubmit && recipient) push.mutate({ mailboxId, toUserId: recipient.id })
          }}
        >
          <div className="grid gap-3 sm:gap-5">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="transfer-mailbox">{uiText("选择要转让的邮箱")}</Label>
              <Select
                value={currentMailbox?.id || ""}
                disabled={push.isPending}
                onValueChange={(id) => {
                  setMailboxId(id)
                  push.reset()
                }}
              >
                <SelectTrigger id="transfer-mailbox" className="min-w-0 [&>span]:truncate">
                  <SelectValue placeholder={uiText("选择邮箱")} />
                </SelectTrigger>
                <SelectContent>
                  {mailboxes.map((mailbox) => (
                    <SelectItem key={mailbox.id} value={mailbox.id}>
                      {mailbox.address}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="transfer-recipient">{uiText("选择接收方")}</Label>
              {recipient ? (
                <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-muted/30 p-3">
                  <div className="min-w-0">
                    <div className="break-all text-sm font-medium">
                      {recipient.displayName || recipient.email}
                    </div>
                    <div className="break-all text-xs text-muted-foreground">{recipient.email}</div>
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0"
                    disabled={push.isPending}
                    aria-label={uiText("清除接收方")}
                    onClick={() => {
                      setRecipient(null)
                      setSearch("")
                      push.reset()
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
                    <Input
                      id="transfer-recipient"
                      autoComplete="off"
                      className="pl-9"
                      value={search}
                      placeholder={uiText("搜索用户名")}
                      onChange={(event) => {
                        setSearch(event.target.value)
                        push.reset()
                      }}
                    />
                  </div>
                  {search.trim().length >= 2 && query === search.trim() && (
                    <div
                      className="max-h-56 overflow-y-auto rounded-md border p-1"
                      aria-live="polite"
                    >
                      {users.isFetching ? (
                        <div className="p-3 text-sm text-muted-foreground">
                          {uiText("搜索中...")}
                        </div>
                      ) : users.isError ? (
                        <div role="alert" className="p-3 text-sm text-destructive">
                          {uiText(errorMessage(users.error))}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void users.refetch()}
                          >
                            {uiText("重试")}
                          </Button>
                        </div>
                      ) : results.length === 0 ? (
                        <div className="p-3 text-sm text-muted-foreground">
                          {uiText("未找到匹配的站内用户")}
                        </div>
                      ) : (
                        results.map((user) => (
                          <Button
                            key={user.id}
                            type="button"
                            variant="ghost"
                            className="h-auto w-full justify-start gap-3 px-3 py-2 text-left"
                            onClick={() => {
                              setRecipient(user)
                              push.reset()
                            }}
                          >
                            <Mail className="size-4 shrink-0" />
                            <span className="min-w-0">
                              <span className="block truncate font-medium">
                                {user.displayName || user.email}
                              </span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {user.email}
                              </span>
                            </span>
                          </Button>
                        ))
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="space-y-3">
            <Label id="transfer-type-label">{uiText("转让类型")}</Label>
            <RadioGroup
              aria-labelledby="transfer-type-label"
              value={keepMessages ? "keep" : "discard"}
              onValueChange={(value) => setKeepMessages(value === "keep")}
              disabled={push.isPending}
              className="flex flex-wrap gap-x-6 gap-y-3"
            >
              <div className="flex items-start gap-2">
                <RadioGroupItem id="transfer-keep" value="keep" className="mt-0.5 shrink-0" />
                <Label
                  htmlFor="transfer-keep"
                  className="cursor-pointer text-sm font-normal leading-5"
                >
                  {uiText("保留邮件")}
                </Label>
              </div>
              <div className="flex items-start gap-2">
                <RadioGroupItem id="transfer-discard" value="discard" className="mt-0.5 shrink-0" />
                <Label
                  htmlFor="transfer-discard"
                  className="cursor-pointer text-sm font-normal leading-5"
                >
                  {uiText("不保留邮件")}
                </Label>
              </div>
            </RadioGroup>
          </div>
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
              <Label htmlFor="transfer-duration">{uiText("冷静期")}</Label>
              <span className="text-muted-foreground">
                {uiText("对方接受后计时，期满自动交接，期间可撤回")}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Input
                id="transfer-duration"
                type="number"
                inputMode="numeric"
                min={1}
                max={maxDuration}
                step={1}
                required
                value={duration}
                disabled={push.isPending}
                aria-invalid={!validDuration}
                aria-describedby={!validDuration ? "transfer-duration-help" : undefined}
                onChange={(event) => setDuration(event.target.value)}
                className="h-10 w-20 shrink-0 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <div
                role="group"
                aria-label={uiText("冷静期单位")}
                className="flex h-10 shrink-0 items-center rounded-md border p-1"
              >
                <Button
                  type="button"
                  variant={unit === "minutes" ? "default" : "ghost"}
                  size="sm"
                  className="h-8 px-3"
                  aria-pressed={unit === "minutes"}
                  disabled={push.isPending}
                  onClick={() => changeUnit("minutes")}
                >
                  {uiText("分钟")}
                </Button>
                <Button
                  type="button"
                  variant={unit === "hours" ? "default" : "ghost"}
                  size="sm"
                  className="h-8 px-3"
                  aria-pressed={unit === "hours"}
                  disabled={push.isPending}
                  onClick={() => changeUnit("hours")}
                >
                  {uiText("小时")}
                </Button>
              </div>
            </div>
            {!validDuration && (
              <div id="transfer-duration-help" role="alert" className="text-sm text-destructive">
                {uiText("请输入 1–{0} 之间的整数", [maxDuration])}
              </div>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="transfer-note">{uiText("备注（可选）")}</Label>
            <Textarea
              id="transfer-note"
              value={note}
              maxLength={500}
              disabled={push.isPending}
              onChange={(event) => setNote(event.target.value)}
              placeholder={uiText("转让原因...")}
              className="min-h-20 resize-y"
            />
          </div>
          {push.isError && (
            <div role="alert" className="text-sm text-destructive">
              {uiText(errorMessage(push.error))}
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" className="h-10 w-full" disabled={!canSubmit}>
              <ArrowRightLeft className="size-4" />
              {push.isPending ? uiText("提交中...") : uiText("发起转让请求")}
            </Button>
          </div>
          {(!currentMailbox || !recipient) && (
            <div className="text-xs text-muted-foreground">
              {uiText("请选择要转让的邮箱，并从搜索结果中选择接收方。")}
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  )
}

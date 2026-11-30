import { useSendQueueState } from "@/hooks/use-send-queue-state"
import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { RotateCcw } from "lucide-react"
import { api, type SendQueueItem } from "@/lib/api"
import { uiText, uiMessage, useLanguage } from "@/lib/language"
import { errorMessage } from "@/lib/ui-errors"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"

function isPendingCountdown(item: SendQueueItem) {
  const delay = Date.parse(item.nextAttemptAt || "") - Date.parse(item.createdAt)
  return (
    item.source === "webmail" &&
    item.status === "queued" &&
    item.attemptCount === 0 &&
    delay >= 9000 &&
    delay <= 11000
  )
}

export function SendCountdown({
  enabled,
  canUndo,
  mailboxId,
}: {
  enabled: boolean
  canUndo: boolean
  mailboxId?: string
}) {
  useLanguage()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [now, setNow] = React.useState(Date.now)
  const query = useSendQueueState(mailboxId, enabled)
  const items = (query.data?.items || []).filter(isPendingCountdown)
  const active = items.length > 0
  React.useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [active])
  const action = useMutation({
    onMutate: async ({ id }: { id: string; undo: boolean }) => {
      const key = ["send-queue-state", mailboxId]
      await qc.cancelQueries({ queryKey: key })
      const before = qc.getQueryData<NonNullable<typeof query.data>>(key)
      if (before)
        qc.setQueryData(key, {
          ...before,
          queued: Math.max(0, before.queued - 1),
          items: before.items.filter((item) => item.id !== id),
        })
      return { before }
    },

    mutationFn: async ({ id, undo }: { id: string; undo: boolean }) => {
      if (undo) return api.undoSendQueue(id)
      await api.sendQueueNow(id)
      return null
    },
    onSuccess: async (result) => {
      if (result)
        toast({
          title: result.draftRestored ? "已撤回并保存到草稿箱" : "已撤回，原邮件保留在已发送中",
        })
      await Promise.all(
        ["send-queue-state", "send-queue", "messages", "folders", "mail-stats"].map((key) =>
          qc.invalidateQueries({ queryKey: [key] })
        )
      )
    },
    onError: (error, _variables, context) => {
      if (context?.before) qc.setQueryData(["send-queue-state", mailboxId], context.before)
      toast({ title: "操作未完成", description: errorMessage(error) })
      void qc.invalidateQueries({ queryKey: ["send-queue-state"] })
    },
  })
  if (!enabled || !active) return null
  const serverNow = query.data?.serverTime
    ? Date.parse(query.data.serverTime) + Math.max(0, now - query.data.receivedAt)
    : now
  return (
    <div
      className="fixed right-3 top-3 z-[90] flex w-[calc(100%-1.5rem)] max-w-md flex-col gap-2 sm:right-5 sm:top-5 sm:w-auto"
      aria-label={uiText("待发送邮件")}
    >
      {items.map((item) => {
        const seconds = Math.max(
          0,
          Math.ceil((Date.parse(item.nextAttemptAt || "") - serverNow) / 1000)
        )
        const busy = action.isPending && action.variables?.id === item.id
        return (
          <div
            key={item.id}
            className="flex items-center gap-3 rounded-lg border bg-background px-4 py-3 shadow-md"
            data-send-countdown={item.id}
          >
            <RotateCcw className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-sm" role="status">
              {seconds > 0
                ? uiText(uiMessage("邮件将在 {0} 秒后发送", [seconds]))
                : uiText("正在提交发送…")}
            </span>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={busy || seconds === 0}
                onClick={() => action.mutate({ id: item.id, undo: false })}
              >
                {uiText("立即发送")}
              </Button>
              {canUndo && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={busy || seconds === 0}
                  onClick={() => action.mutate({ id: item.id, undo: true })}
                >
                  {uiText("撤回")}
                </Button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

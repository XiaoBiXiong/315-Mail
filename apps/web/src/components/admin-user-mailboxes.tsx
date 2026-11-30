import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Mailbox, Trash2 } from "lucide-react"
import { api, type AdminUser } from "@/lib/api"
import { uiText, uiMessage, useLanguage } from "@/lib/language"
import { hasPermission } from "@/lib/permissions"
import { formatDateTime } from "@/lib/utils"
import { errorMessage } from "@/lib/ui-errors"
import { useMe } from "@/hooks/use-me"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ConfirmDialog } from "@/components/confirm-dialog"

export function UserMailboxCell({ user }: { user: AdminUser }) {
  useLanguage()
  const me = useMe()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [open, setOpen] = React.useState(false)
  const [selected, setSelected] = React.useState<string[]>([])
  const [removed, setRemoved] = React.useState<string[]>([])
  const [confirm, setConfirm] = React.useState(false)
  const details = (user.mailboxDetails || []).filter((x) => !removed.includes(x.id))
  const deletable = details.filter((x) => x.status !== "released")
  const addresses = user.mailboxDetails ? details.map((x) => x.address) : user.mailboxes || []
  const chosen = deletable.filter((x) => selected.includes(x.id))
  const canDelete = hasPermission(me.data?.user, "admin.mailboxes.delete")
  React.useEffect(() => {
    if (!open) return
    const refresh = () => {
      void qc.invalidateQueries({ queryKey: ["admin", "users"] })
    }
    refresh()
    const timer = window.setInterval(refresh, 15000)
    return () => window.clearInterval(timer)
  }, [open, qc])
  const remove = useMutation({
    mutationFn: async (items: typeof details) => {
      for (const item of items) {
        await api.deleteMailbox(item.id)
        setRemoved((ids) => [...ids, item.id])
        setSelected((ids) => ids.filter((id) => id !== item.id))
      }
    },
    onSuccess: () => {
      setConfirm(false)
      toast({ title: "邮箱已删除" })
    },
    onError: (e) => {
      setConfirm(false)
      toast({ title: "删除失败", description: errorMessage(e) })
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["admin"] })
      qc.invalidateQueries({ queryKey: ["mailboxes"] })
      qc.invalidateQueries({ queryKey: ["me"] })
    },
  })
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!remove.isPending) {
            setOpen(next)
            setSelected([])
          }
        }}
      >
        <DialogTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-8 max-w-[min(20rem,100%)] gap-2 px-2.5 font-normal shadow-none"
            aria-label={uiText("绑定邮箱（{0}）", [addresses.length])}
          >
            <Mailbox className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 truncate">{addresses[0] || uiText("未绑定")}</span>
            {addresses.length > 1 && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                +{addresses.length - 1}
              </span>
            )}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{uiText("绑定邮箱（{0}）", [addresses.length])}</DialogTitle>
          </DialogHeader>
          {canDelete && details.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label={uiText("全选邮箱")}
                  disabled={remove.isPending || deletable.length === 0}
                  checked={
                    deletable.length > 0 && chosen.length === deletable.length
                      ? true
                      : chosen.length > 0
                        ? "indeterminate"
                        : false
                  }
                  onCheckedChange={(checked) =>
                    setSelected(checked === true ? deletable.map((x) => x.id) : [])
                  }
                />
                <span>{uiText("已选择 {0} 个", [chosen.length])}</span>
              </div>
              <Button
                size="sm"
                variant="destructive"
                disabled={!chosen.length || remove.isPending}
                onClick={() => setConfirm(true)}
              >
                <Trash2 className="mr-1 h-3.5 w-3.5" />
                {uiText("删除")}
              </Button>
            </div>
          )}
          <div className="max-h-[60vh] overflow-y-auto rounded-lg border">
            {details.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 border-b px-3 py-2.5 last:border-0"
              >
                {canDelete && (
                  <Checkbox
                    aria-label={uiText("选择邮箱 {0}", [item.address])}
                    checked={item.status !== "released" && selected.includes(item.id)}
                    disabled={remove.isPending || item.status === "released"}
                    onCheckedChange={(checked) =>
                      setSelected((ids) =>
                        checked === true
                          ? [...ids.filter((id) => id !== item.id), item.id]
                          : ids.filter((id) => id !== item.id)
                      )
                    }
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-5">
                    <span className="break-all">{item.address}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {uiText("注册时间：{0}", [formatDateTime(item.createdAt)])}
                  </div>
                </div>
                {item.status === "released" && (
                  <Badge
                    variant="outline"
                    className="shrink-0 border-amber-200 bg-amber-50 font-normal text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300"
                  >
                    {uiText("释放中")}
                  </Badge>
                )}
                {item.status === "disabled" && (
                  <Badge variant="secondary" className="shrink-0 font-normal">
                    {uiText("已停用")}
                  </Badge>
                )}
              </div>
            ))}
            {!user.mailboxDetails &&
              addresses.map((address) => (
                <div key={address} className="break-all border-b p-3 text-sm last:border-0">
                  {address}
                </div>
              ))}
            {!addresses.length && (
              <div className="p-4 text-sm text-muted-foreground">{uiText("暂无邮箱账号")}</div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        title={uiText("删除邮箱？")}
        description={uiMessage("将删除 {0} 和其中邮件。", [
          chosen.map((x) => x.address).join("\n"),
        ])}
        confirmText="删除邮箱"
        destructive
        pending={remove.isPending}
        onOpenChange={(next) => {
          if (!remove.isPending) setConfirm(next)
        }}
        onConfirm={() => {
          if (canDelete && chosen.length && !remove.isPending) remove.mutate(chosen)
        }}
      />
    </>
  )
}

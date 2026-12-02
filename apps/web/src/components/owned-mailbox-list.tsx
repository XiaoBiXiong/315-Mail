import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowUpDown,
  Copy,
  CircleCheck,
  Mail,
  MoreHorizontal,
  PauseCircle,
  PencilLine,
  Pin,
  PlayCircle,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Share2,
  Link2,
} from "lucide-react"
import {
  api,
  type Mailbox,
  type MailboxManagementItem,
  type MailboxManagementUpdate,
} from "@/lib/api"
import { uiText, useLanguage } from "@/lib/language"
import { errorMessage } from "@/lib/ui-errors"
import { cn, formatDateTime } from "@/lib/utils"
import { useToast } from "@/hooks/use-toast"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type OwnedMailboxListProps = {
  mailboxes: Mailbox[]
  loading: boolean
  loadError: string
  onReload: () => void
  mailboxQuota?: { used: number; limit: number }
  selectedMailboxId: string
  canManage: boolean
  canTransfer: boolean
  onSelect: (id: string) => void
  onTransfer: (id: string) => void
  onShare: (id: string) => void
  onLongLink: (id: string) => void
  onCopy: (text: string) => void
  onOpen: (id: string) => void
}

type MailboxAction =
  | { type: "update"; id: string; update: MailboxManagementUpdate }
  | { type: "release" | "restore"; id: string }

export function OwnedMailboxList({
  mailboxes,
  loading,
  loadError,
  onReload,
  mailboxQuota,
  selectedMailboxId,
  canManage,
  canTransfer,
  onSelect,
  onTransfer,
  onShare,
  onLongLink,
  onCopy,
  onOpen,
}: OwnedMailboxListProps) {
  useLanguage()
  const qc = useQueryClient()
  const { toast } = useToast()
  const management = useQuery({
    queryKey: ["mailbox-management"],
    queryFn: api.mailboxManagement,
    enabled: canManage,
    refetchInterval: 30000,
  })
  const [search, setSearch] = React.useState("")
  const [domain, setDomain] = React.useState("all")
  const [group, setGroup] = React.useState("all")
  const [editingNote, setEditingNote] = React.useState<MailboxManagementItem | null>(null)
  const [note, setNote] = React.useState("")
  const [releasing, setReleasing] = React.useState<MailboxManagementItem | null>(null)
  const [organizing, setOrganizing] = React.useState<MailboxManagementItem[] | null>(null)
  const [savingOrder, setSavingOrder] = React.useState(false)
  const metadata = new Map((management.data?.items || []).map((item) => [item.id, item]))
  const active = mailboxes.filter((item) => !metadata.get(item.id)?.releasedAt)
  const released = (management.data?.items || []).filter((item) => !!item.releasedAt)
  const groups = Array.from(
    new Set(
      (management.data?.items || [])
        .filter((item) => !item.releasedAt)
        .map((item) => item.groupName)
        .filter(Boolean)
    )
  ).sort()
  const domains = Array.from(new Set(active.map((item) => item.address.split("@")[1]))).sort()
  const retentionHours = (management.data?.retentionDays || 2) * 24
  const busy = savingOrder
  const toolsReady = canManage && management.isSuccess
  const sorted = [...active].sort((a, b) => {
    const left = metadata.get(a.id)
    const right = metadata.get(b.id)
    return (
      Number(!!right?.pinned) - Number(!!left?.pinned) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.address.localeCompare(b.address)
    )
  })
  const filtered = sorted.filter((item) => {
    const meta = metadata.get(item.id)
    return (
      (domain === "all" || item.address.endsWith("@" + domain)) &&
      (group === "all" ||
        (group === "ungrouped" ? !meta?.groupName : meta?.groupName === group.slice(2))) &&
      [item.address, item.displayName, meta?.note || ""]
        .join(" ")
        .toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase())
    )
  })
  async function refresh() {
    await Promise.all(
      [
        "mailbox-management",
        "mailbox-shares",
        "share-folders",
        "share-labels",
        "mailboxes",
        "me",
        "mail-stats",
        "folders",
        "messages",
        "mailbox-push-requests",
      ].map((key) => qc.invalidateQueries({ queryKey: [key] }))
    )
  }
  const mutation = useMutation({
    mutationFn: (action: MailboxAction) =>
      action.type === "update"
        ? api.updateMailboxManagement(action.id, action.update)
        : action.type === "release"
          ? api.releaseOwnedMailbox(action.id)
          : api.restoreOwnedMailbox(action.id),
    onSuccess: async (_, action) => {
      setEditingNote(null)
      setReleasing(null)
      await refresh()
      toast({
        title:
          action.type === "release"
            ? uiText("邮箱已进入保留期")
            : action.type === "restore"
              ? uiText("邮箱已恢复")
              : uiText("已保存"),
      })
    },
    onError: (error) => toast({ title: uiText("操作失败"), description: errorMessage(error) }),
  })
  const pending = busy || mutation.isPending
  function openOrganizer() {
    setOrganizing(
      sorted.map(
        (item, index) =>
          metadata.get(item.id) || {
            id: item.id,
            address: item.address,
            note: "",
            groupName: "",
            pinned: false,
            receivingPaused: false,
            sortOrder: index,
          }
      )
    )
  }
  async function saveOrganizer() {
    if (!organizing) return
    setSavingOrder(true)
    try {
      for (const [index, item] of organizing.entries()) {
        const old = metadata.get(item.id)
        if (item.groupName.trim() !== (old?.groupName || "") || index !== (old?.sortOrder || 0))
          await api.updateMailboxManagement(item.id, {
            groupName: item.groupName.trim(),
            sortOrder: index,
          })
      }
      setOrganizing(null)
      await refresh()
      toast({ title: uiText("已保存") })
    } catch (error) {
      await refresh()
      toast({ title: uiText("操作失败"), description: errorMessage(error) })
    } finally {
      setSavingOrder(false)
    }
  }
  return (
    <>
      <Card className="overflow-hidden rounded-lg shadow-none">
        <CardHeader className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="flex min-h-8 items-center gap-2.5 text-lg leading-7">
              {uiText("我的邮箱")}
              <Badge
                variant="secondary"
                className="h-6 min-w-6 justify-center rounded-full px-2 text-xs tabular-nums"
              >
                {active.length}
              </Badge>
            </CardTitle>
            <div className="flex flex-wrap items-center gap-3">
              {mailboxQuota && (
                <span className="text-sm text-muted-foreground">
                  {uiText("已拥有 {0} 个", [mailboxQuota.used])} ·{" "}
                  {mailboxQuota.limit > 0
                    ? uiText("上限 {0} 个", [mailboxQuota.limit])
                    : uiText("不限数量")}
                </span>
              )}
              {canManage && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openOrganizer}
                  disabled={!toolsReady || pending}
                >
                  <ArrowUpDown className="size-4" />
                  {uiText("分组与排序")}
                </Button>
              )}
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Select value={domain} onValueChange={setDomain}>
              <SelectTrigger aria-label={uiText("按域名筛选")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{uiText("全部域名")}</SelectItem>
                {domains.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={group} onValueChange={setGroup}>
              <SelectTrigger aria-label={uiText("按分组筛选")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{uiText("全部分组")}</SelectItem>
                <SelectItem value="ungrouped">{uiText("未分组")}</SelectItem>
                {groups.map((item) => (
                  <SelectItem key={item} value={"g:" + item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input
                className="pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label={uiText("搜索邮箱地址或备注")}
                placeholder={uiText("搜索邮箱地址或备注")}
              />
            </div>
          </div>
          {management.isError && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            >
              <span>{errorMessage(management.error)}</span>
              <Button variant="outline" size="sm" onClick={() => void management.refetch()}>
                {uiText("重试")}
              </Button>
            </div>
          )}
        </CardHeader>
        <div className="divide-y border-t">
          {loading ? (
            <div role="status" className="p-8 text-center text-sm text-muted-foreground">
              {uiText("加载中...")}
            </div>
          ) : loadError ? (
            <div role="alert" className="flex items-center justify-center gap-3 p-8 text-sm">
              <span>{uiText(loadError)}</span>
              <Button variant="outline" onClick={onReload}>
                {uiText("重试")}
              </Button>
            </div>
          ) : (
            filtered.map((item) => {
              const meta = metadata.get(item.id) || {
                id: item.id,
                address: item.address,
                note: "",
                groupName: "",
                pinned: false,
                receivingPaused: false,
                sortOrder: 0,
              }
              return (
                <div
                  key={item.id}
                  data-mailbox-row={item.id}
                  className="flex min-w-0 flex-col gap-3 p-4 transition-colors hover:bg-muted/30 xl:flex-row xl:items-center xl:justify-between"
                >
                  <div className="flex min-w-0 items-center gap-4">
                    <Avatar className="size-10 shrink-0">
                      <AvatarFallback className="bg-foreground text-background">
                        <Mail className="size-5" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className="break-all text-base font-semibold">{item.address}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 shrink-0 text-muted-foreground"
                          aria-label={uiText("复制邮箱地址 {0}", [item.address])}
                          onClick={() => onCopy(item.address)}
                        >
                          <Copy className="size-3.5" />
                        </Button>
                        {meta.groupName && (
                          <Badge variant="secondary" className="max-w-full break-all font-normal">
                            {meta.groupName}
                          </Badge>
                        )}
                        {meta.receivingPaused && (
                          <Badge variant="outline" className="text-amber-700">
                            {uiText("已暂停收信")}
                          </Badge>
                        )}
                      </div>
                      {meta.note && (
                        <div className="mt-0.5 break-words text-sm text-muted-foreground">
                          {meta.note}
                        </div>
                      )}
                      {item.createdAt && (
                        <div className="mt-0.5 break-words text-xs text-muted-foreground">
                          {uiText("创建于 {0}", [formatDateTime(item.createdAt)])}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-nowrap items-center justify-start gap-1.5 sm:justify-end [&>button]:shrink-0 xl:shrink-0">
                    {toolsReady && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className={cn("size-8", meta.pinned && "bg-accent text-primary")}
                        aria-label={uiText(meta.pinned ? "取消置顶" : "置顶邮箱")}
                        title={uiText(meta.pinned ? "取消置顶" : "置顶邮箱")}
                        disabled={pending}
                        onClick={() =>
                          mutation.mutate({
                            type: "update",
                            id: item.id,
                            update: { pinned: !meta.pinned },
                          })
                        }
                      >
                        <Pin className={cn("size-3.5", meta.pinned && "fill-current")} />
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      className="size-8 p-0 text-sm sm:h-8 sm:w-auto sm:px-2"
                      aria-label={uiText("设为默认邮箱")}
                      title={uiText("设为默认邮箱")}
                      disabled={selectedMailboxId === item.id || pending}
                      onClick={() => onSelect(item.id)}
                    >
                      <CircleCheck className="size-4 sm:hidden" />
                      <span className="hidden sm:inline">{uiText("设为默认邮箱")}</span>
                    </Button>

                    <Button
                      variant="outline"
                      className="h-8 px-2 text-sm"
                      disabled={pending}
                      onClick={() => onOpen(item.id)}
                    >
                      {uiText("进入邮箱")}
                    </Button>
                    {canManage && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="size-8"
                            disabled={!toolsReady || pending}
                            aria-label={uiText("更多邮箱操作 {0}", [item.address])}
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => {
                              setEditingNote(meta)
                              setNote(meta.note)
                            }}
                          >
                            <PencilLine className="size-4" />
                            {uiText("设置备注")}
                          </DropdownMenuItem>
                          {canTransfer && (
                            <>
                              <DropdownMenuItem onSelect={() => onTransfer(item.id)}>
                                <UserPlus className="size-4" />
                                {uiText("邮箱转让")}
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => onShare(item.id)}>
                                <Share2 className="size-4" />
                                {uiText("邮箱共享")}
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => onLongLink(item.id)}>
                                <Link2 className="size-4" />
                                {uiText("长效链接")}
                              </DropdownMenuItem>
                            </>
                          )}
                          <DropdownMenuItem
                            onSelect={() =>
                              mutation.mutate({
                                type: "update",
                                id: item.id,
                                update: { receivingPaused: !meta.receivingPaused },
                              })
                            }
                          >
                            {meta.receivingPaused ? (
                              <PlayCircle className="size-4" />
                            ) : (
                              <PauseCircle className="size-4" />
                            )}
                            {uiText(meta.receivingPaused ? "恢复收信" : "暂停收信")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => setReleasing(meta)}
                          >
                            <Trash2 className="size-4" />
                            {uiText("释放邮箱")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>
              )
            })
          )}
          {!loading && !loadError && filtered.length === 0 && (
            <div className="grid min-h-36 place-items-center p-6 text-center text-sm text-muted-foreground">
              <div>
                {uiText(active.length ? "没有匹配的邮箱" : "暂无邮箱账号")}
                {active.length > 0 && (
                  <Button
                    variant="ghost"
                    className="ml-2"
                    onClick={() => {
                      setSearch("")
                      setDomain("all")
                      setGroup("all")
                    }}
                  >
                    {uiText("清除筛选")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>
      {released.length > 0 && (
        <Card className="overflow-hidden rounded-lg shadow-none">
          <CardHeader className="p-4">
            <CardTitle className="flex min-h-8 items-center gap-2.5 text-lg leading-7">
              {uiText("待释放邮箱")}
              <Badge
                variant="secondary"
                className="h-6 min-w-6 justify-center rounded-full px-2 text-xs tabular-nums"
              >
                {released.length}
              </Badge>
            </CardTitle>
          </CardHeader>
          <div className="divide-y border-t">
            {released.map((item) => (
              <div
                key={item.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <div className="break-all text-base font-semibold">{item.address}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {item.releaseExpiresAt
                      ? uiText("将于 {0} 永久释放", [formatDateTime(item.releaseExpiresAt)])
                      : uiText("邮箱处于保留期")}
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    pending ||
                    !item.releaseExpiresAt ||
                    Date.parse(item.releaseExpiresAt) <=
                      Date.parse(management.data?.serverTime || "")
                  }
                  onClick={() => mutation.mutate({ type: "restore", id: item.id })}
                >
                  <RotateCcw className="size-4" />
                  {uiText("恢复邮箱")}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Dialog
        open={!!editingNote}
        onOpenChange={(open) => {
          if (!open && !pending) setEditingNote(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{uiText("设置备注")}</DialogTitle>
          </DialogHeader>
          <div className="break-all text-sm">{editingNote?.address}</div>
          <Label htmlFor="mailbox-note">{uiText("备注")}</Label>
          <Input
            id="mailbox-note"
            autoFocus
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setEditingNote(null)}>
              {uiText("取消")}
            </Button>
            <Button
              disabled={pending}
              onClick={() =>
                editingNote &&
                mutation.mutate({
                  type: "update",
                  id: editingNote.id,
                  update: { note: note.trim() },
                })
              }
            >
              {uiText("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!releasing}
        onOpenChange={(open) => {
          if (!open && !pending) setReleasing(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{uiText("释放邮箱")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1 text-sm leading-6">
            <div>{uiText("确定释放邮箱{0}？", [releasing?.address || ""])}</div>
            <div>
              {uiText("邮箱将进入 {0} 小时保留期，期间停止收发，且保留邮箱地址", [retentionHours])}
            </div>
            <div>{uiText("保留期结束后邮件将永久清理，且释放邮箱地址")}</div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setReleasing(null)}>
              {uiText("取消")}
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() => releasing && mutation.mutate({ type: "release", id: releasing.id })}
            >
              {uiText("确认释放")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={organizing !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setOrganizing(null)
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{uiText("分组与排序")}</DialogTitle>
          </DialogHeader>
          <div className="text-sm">
            {uiText("按注册时间从早到晚排序，置顶优先；相同分组名归为一组。")}
          </div>
          <div className="space-y-3">
            {organizing?.map((item) => (
              <div key={item.id} className="rounded-md border p-3">
                <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 break-all text-sm font-medium">{item.address}</span>
                </div>
                <Input
                  aria-label={uiText("邮箱分组 {0}", [item.address])}
                  placeholder={uiText("未分组")}
                  maxLength={60}
                  disabled={pending}
                  value={item.groupName}
                  onChange={(event) =>
                    setOrganizing(
                      (items) =>
                        items?.map((m) =>
                          m.id === item.id ? { ...m, groupName: event.target.value } : m
                        ) || null
                    )
                  }
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setOrganizing(null)}>
              {uiText("取消")}
            </Button>
            <Button disabled={pending} onClick={() => void saveOrganizer()}>
              {uiText("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

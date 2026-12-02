import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Link2, Plus, RefreshCw, Search } from "lucide-react"
import { api, request, type Mailbox } from "@/lib/api"
import { uiText, useLanguage } from "@/lib/language"
import { hasPermission } from "@/lib/permissions"
import { useMe } from "@/hooks/use-me"
import { useToast } from "@/hooks/use-toast"
import { errorMessage } from "@/lib/ui-errors"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ConfirmDialog } from "@/components/confirm-dialog"

type LongLink = {
  id: string
  mailboxId: string
  address: string
  ownerId: string
  name: string
  createdAt: string
  expiresAt: string
  revokedAt: string
  lastAccessedAt: string
  includeHistory: boolean
  allowAttachments: boolean
  hasPassword: boolean
  status: string
  version: number
  token?: string
  recoverable: boolean
}
type LinkList = { items: LongLink[]; total: number; today: number }
type CreateResult = { items: LongLink[]; failures: { mailboxId: string; error: string }[] }
const statusLabels: Record<string, string> = {
  active: "有效",
  expired: "已过期",
  revoked: "已撤销",
  unavailable: "邮箱不可用",
  restricted: "权限已停用",
}
function localDate(value: string) {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
function linkURL(token: string) {
  return `${window.location.origin}/long-link#${token}`
}

export function LongLinksPanel({
  admin = false,
  initialMailboxId,
  onClearMailbox,
}: {
  admin?: boolean
  initialMailboxId?: string
  onClearMailbox?: () => void
}) {
  const [language] = useLanguage()
  const { data: me } = useMe()
  const user = me?.user
  const { toast } = useToast()
  const qc = useQueryClient()
  const base = admin ? "/api/admin/long-links" : "/api/me/long-links"
  const [page, setPage] = React.useState(1)
  const [open, setOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<LongLink | null>(null)
  const [revoke, setRevoke] = React.useState<LongLink | null>(null)
  const [selected, setSelected] = React.useState<string[]>([])
  const [name, setName] = React.useState("")
  const [expiry, setExpiry] = React.useState("")
  const [permanent, setPermanent] = React.useState(false)
  const [history, setHistory] = React.useState(false)
  const [attachments, setAttachments] = React.useState(false)
  const [password, setPassword] = React.useState("")
  const [changePassword, setChangePassword] = React.useState(false)
  const [mode, setMode] = React.useState("random")
  const [domainId, setDomainId] = React.useState("")
  const [ownerId, setOwnerId] = React.useState("")
  const [count, setCount] = React.useState("")
  const [addresses, setAddresses] = React.useState("")
  const canNew = admin && hasPermission(user, "admin.mailboxes.create")
  const options = useQuery({
    queryKey: ["long-link-options"],
    queryFn: () =>
      request<{ domains: { id: string; name: string }[]; owners: { id: string; email: string }[] }>(
        "/api/admin/long-links/options"
      ),
    enabled: open && !editing && canNew,
  })
  React.useEffect(() => {
    if (open && !editing && !domainId && options.data?.domains.length)
      setDomainId(options.data.domains[0].id)
  }, [open, editing, domainId, options.data])
  const effectiveMode = admin && canNew ? mode : "existing"
  const [filter, setFilter] = React.useState("")
  const [legacy, setLegacy] = React.useState<LongLink | null>(null)
  const [linkToken, setLinkToken] = React.useState("")
  const [linkBusy, setLinkBusy] = React.useState("")
  const [created, setCreated] = React.useState<CreateResult | null>(null)
  const canView = !admin || hasPermission(user, "admin.long_links.view")
  const canCreate = admin
    ? hasPermission(user, "admin.long_links.batch")
    : hasPermission(user, "mail.long_links.create") && hasPermission(user, "mail.long_links.use")
  const canManage = admin ? hasPermission(user, "admin.long_links.manage") : canCreate
  const list = useQuery({
    queryKey: ["long-links", base, page, initialMailboxId],
    queryFn: () =>
      request<LinkList>(
        `${base}?page=${page}${admin && initialMailboxId ? "&mailboxId=" + encodeURIComponent(initialMailboxId) : ""}`
      ),
    enabled: !!user && canView,
    refetchInterval: 30000,
  })
  const mailboxes = useQuery({
    queryKey: ["long-link-mailboxes", admin, filter],
    queryFn: () =>
      admin
        ? request<{ items: Mailbox[] }>(
            `/api/admin/long-links/mailboxes?q=${encodeURIComponent(filter)}`
          )
        : api.myOwnedMailboxes(),
    enabled: open && !editing && canCreate && effectiveMode === "existing",
  })
  const choices = (mailboxes.data?.items || []).filter(
    (m) =>
      m.status === "active" && (admin || m.address.toLowerCase().includes(filter.toLowerCase()))
  )
  const refresh = () => qc.invalidateQueries({ queryKey: ["long-links"] })
  const mutation = useMutation({
    mutationFn: () => {
      const date = permanent ? "" : new Date(expiry).toISOString()
      const payload = {
        mailboxIds: effectiveMode === "existing" ? selected : [],
        mode: editing ? "existing" : effectiveMode,
        domainId,
        ownerId: ownerId || user?.id,
        count: Number(count),
        addresses: addresses
          .split(/\r?\n/)
          .map((v) => v.trim())
          .filter(Boolean),
        name,
        expiresAt: date,
        includeHistory: history,
        allowAttachments: attachments,
        ...(editing && !changePassword ? {} : { password }),
        version: editing?.version || 0,
      }
      return request<CreateResult>(editing ? `${base}/${editing.id}` : base, {
        method: "POST",
        body: JSON.stringify(payload),
      })
    },
    onSuccess: (result) => {
      if (!editing) setCreated(result)
      setOpen(false)
      setPassword("")
      void refresh()
      void qc.invalidateQueries({ queryKey: ["admin"] })
      void qc.invalidateQueries({ queryKey: ["mailboxes"] })
      void qc.invalidateQueries({ queryKey: ["me"] })
      toast({ title: uiText(editing ? "已保存" : "生成完成") })
    },
    onError: (error) =>
      toast({
        title: uiText("操作失败"),
        description: uiText(errorMessage(error)),
        variant: "destructive",
      }),
  })
  const revokeMutation = useMutation({
    mutationFn: (id: string) => request(`${base}/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setRevoke(null)
      void refresh()
    },
    onError: (error) =>
      toast({
        title: uiText("操作失败"),
        description: uiText(errorMessage(error)),
        variant: "destructive",
      }),
  })
  function start(link: LongLink | null) {
    setEditing(link)
    setSelected(initialMailboxId ? [initialMailboxId] : [])
    setFilter("")
    setMode("random")
    setDomainId(options.data?.domains[0]?.id || "")
    setOwnerId("")
    setCount("")
    setAddresses("")
    setName(link?.name || "")
    setExpiry(localDate(link?.expiresAt || new Date(Date.now() + 86400_000).toISOString()))
    setPermanent(link ? !link.expiresAt : admin || hasPermission(user, "mail.long_links.permanent"))
    setHistory(link ? link.includeHistory : true)
    setAttachments(link ? link.allowAttachments : hasPermission(user, "mail.attachments.download"))
    setPassword("")
    setChangePassword(false)
    setOpen(true)
  }
  async function showLink(link: LongLink) {
    if (!link.recoverable) {
      setLegacy(link)
      return
    }
    setLinkBusy(link.id)
    try {
      const value = await request<{ token: string }>(`${base}/${link.id}/url`)
      setLinkToken(value.token)
    } catch (error) {
      toast({
        title: uiText("操作失败"),
        description: uiText(errorMessage(error)),
        variant: "destructive",
      })
    } finally {
      setLinkBusy("")
    }
  }
  const rotate = useMutation({
    mutationFn: (link: LongLink) =>
      request<LongLink>(`${base}/${link.id}/rotate`, {
        method: "POST",
        body: JSON.stringify({ version: link.version }),
      }),
    onSuccess: (value) => {
      setLegacy(null)
      setLinkToken(value.token!)
      void refresh()
    },
    onError: (error) =>
      toast({
        title: uiText("操作失败"),
        description: uiText(errorMessage(error)),
        variant: "destructive",
      }),
  })
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast({ title: uiText("已复制") })
    } catch {
      toast({ title: uiText("复制失败，请手动复制"), variant: "destructive" })
    }
  }
  const dateText = (value: string) =>
    value ? new Date(value).toLocaleString(language) : uiText("永久")
  return (
    <section className="min-w-0 space-y-3" data-lanqin-i18n-ignore>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Link2 className="h-4 w-4" />
          <h2 className="font-semibold">{uiText(admin ? "长效管理" : "长效链接")}</h2>
          {!admin && (
            <Badge variant="outline">
              {uiText("今日生成 {0} / {1}", [
                list.data?.today || 0,
                user?.limits.longLinksPerDay || uiText("不限"),
              ])}
            </Badge>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            aria-label={uiText("刷新")}
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
          {canCreate && (
            <Button size="sm" onClick={() => start(null)}>
              <Plus className="mr-1 h-4 w-4" />
              {uiText(admin ? "批量生成" : "创建链接")}
            </Button>
          )}
        </div>
      </div>
      {!admin && (
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          <span>{uiText("有效链接上限：{0}", [user?.limits.maxLongLinks || uiText("不限")])}</span>
          <span>
            {uiText(user?.limits.longLinkMaxDays ? "最长有效期：{0} 天" : "最长有效期：不限", [
              user?.limits.longLinkMaxDays || "",
            ])}
          </span>
        </div>
      )}
      {admin && initialMailboxId && onClearMailbox && (
        <Button size="sm" variant="outline" onClick={onClearMailbox}>
          {uiText("显示全部链接")}
        </Button>
      )}
      {list.isError && <p role="alert">{uiText("加载失败，请重试")}</p>}
      {list.isLoading && <p className="text-sm text-muted-foreground">{uiText("加载中…")}</p>}
      {canView && list.data?.items.length === 0 && (
        <div className="rounded-lg border py-10 text-center text-sm text-muted-foreground">
          {uiText("暂无长效链接")}
        </div>
      )}
      {list.data?.items.map((link) => (
        <div
          key={link.id}
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-medium">{link.name || link.address}</span>
              <Badge variant="outline">{uiText(statusLabels[link.status] || "不可用")}</Badge>
              {link.hasPassword && <Badge variant="secondary">{uiText("密码保护")}</Badge>}
            </div>
            <div className="break-all text-xs text-muted-foreground">
              {link.name ? link.address + " · " : ""}
              {uiText("到期：{0}", [dateText(link.expiresAt)])}
            </div>
            <div className="text-xs text-muted-foreground">
              {uiText("最近访问：{0}", [
                link.lastAccessedAt ? dateText(link.lastAccessedAt) : uiText("暂无"),
              ])}
            </div>
          </div>
          <div className="flex shrink-0 gap-1">
            {canManage && link.status === "active" && (
              <Button variant="outline" size="sm" onClick={() => start(link)}>
                {uiText("编辑")}
              </Button>
            )}
            {(!admin || canManage) && link.status === "active" && (
              <Button
                variant="outline"
                size="sm"
                disabled={linkBusy === link.id}
                onClick={() => void showLink(link)}
              >
                {uiText("链接")}
              </Button>
            )}
            {(!admin || canManage) && !link.revokedAt && (
              <Button variant="outline" size="sm" onClick={() => setRevoke(link)}>
                {uiText("撤销")}
              </Button>
            )}
          </div>
        </div>
      ))}
      {(list.data?.total || 0) > 50 && (
        <div className="flex items-center justify-center gap-3">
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
            disabled={page * 50 >= (list.data?.total || 0)}
            onClick={() => setPage(page + 1)}
          >
            {uiText("下一页")}
          </Button>
        </div>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!mutation.isPending) setOpen(value)
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90svh] overflow-y-auto sm:max-w-xl"
          data-lanqin-i18n-ignore
        >
          <DialogHeader>
            <DialogTitle>
              {uiText(editing ? "编辑长效链接" : admin ? "批量生成长效链接" : "创建长效链接")}
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              mutation.mutate()
            }}
          >
            {!editing && canNew && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label>{uiText("生成方式")}</Label>
                  <Select value={effectiveMode} onValueChange={setMode}>
                    <SelectTrigger aria-label={uiText("生成方式")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="random">{uiText("随机新建邮箱")}</SelectItem>
                      <SelectItem value="custom">{uiText("自定义新邮箱")}</SelectItem>
                      <SelectItem value="existing">{uiText("使用已有邮箱")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {effectiveMode !== "existing" && (
                  <>
                    <div className="space-y-1">
                      <Label>{uiText("邮箱域名")}</Label>
                      <Select value={domainId} onValueChange={setDomainId}>
                        <SelectTrigger aria-label={uiText("邮箱域名")}>
                          <SelectValue placeholder={uiText("选择域名")} />
                        </SelectTrigger>
                        <SelectContent>
                          {options.data?.domains.map((d) => (
                            <SelectItem value={d.id} key={d.id}>
                              {d.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label>{uiText("所属用户")}</Label>
                      <Select value={ownerId || user?.id} onValueChange={setOwnerId}>
                        <SelectTrigger aria-label={uiText("所属用户")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {options.data?.owners.map((o) => (
                            <SelectItem value={o.id} key={o.id}>
                              {o.email}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {effectiveMode === "random" ? (
                      <div className="space-y-1">
                        <Label htmlFor="link-count">{uiText("生成数量（1-100）")}</Label>
                        <Input
                          id="link-count"
                          type="number"
                          min={1}
                          max={100}
                          required
                          value={count}
                          onChange={(e) => setCount(e.target.value)}
                        />
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Label htmlFor="link-addresses">
                          {uiText("邮箱前缀或完整地址（每行一个）")}
                        </Label>
                        <Textarea
                          id="link-addresses"
                          rows={5}
                          required
                          value={addresses}
                          onChange={(e) => setAddresses(e.target.value)}
                        />
                      </div>
                    )}
                    {options.isError && <p role="alert">{uiText("加载失败，请重试")}</p>}
                  </>
                )}
              </div>
            )}
            {!editing && effectiveMode === "existing" && (
              <div className="space-y-2">
                <Label htmlFor="link-search">{uiText("选择邮箱")}</Label>
                <div className="flex items-center gap-2">
                  <Search className="h-4 w-4" />
                  <Input
                    id="link-search"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={uiText("搜索邮箱")}
                  />
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border p-2">
                  {choices.map((m) => (
                    <label
                      key={m.id}
                      className="flex cursor-pointer items-center gap-2 p-1 text-sm"
                    >
                      <Checkbox
                        checked={selected.includes(m.id)}
                        onCheckedChange={(yes) =>
                          setSelected(
                            yes
                              ? admin
                                ? [...selected, m.id]
                                : [m.id]
                              : selected.filter((id) => id !== m.id)
                          )
                        }
                      />
                      <span className="break-all">{m.address}</span>
                    </label>
                  ))}
                  {mailboxes.isError && <p role="alert">{uiText("加载失败，请重试")}</p>}
                  {!mailboxes.isLoading && choices.length === 0 && <p>{uiText("没有可用邮箱")}</p>}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>{uiText("已选择 {0} 个", [selected.length])}</span>
                  {admin && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        type="button"
                        onClick={() => setSelected(choices.slice(0, 100).map((m) => m.id))}
                      >
                        {uiText("选择结果")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={() => setSelected([])}
                      >
                        {uiText("清空选择")}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="link-name">{uiText("链接备注")}</Label>
              <Input
                id="link-name"
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="link-expiry">{uiText("到期时间")}</Label>
              <div className="flex flex-wrap gap-1">
                {[1, 7, 30].map((days) => (
                  <Button
                    key={days}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setPermanent(false)
                      setExpiry(localDate(new Date(Date.now() + days * 86400_000).toISOString()))
                    }}
                  >
                    {uiText("{0} 天", [days])}
                  </Button>
                ))}
                {(admin || hasPermission(user, "mail.long_links.permanent")) && (
                  <Button
                    type="button"
                    variant={permanent ? "default" : "outline"}
                    size="sm"
                    onClick={() => setPermanent(true)}
                  >
                    {uiText("永久")}
                  </Button>
                )}
              </div>
              {!permanent && (
                <Input
                  id="link-expiry"
                  type="datetime-local"
                  required
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={history} onCheckedChange={(v) => setHistory(!!v)} />
              {uiText("包含历史收件箱邮件")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={attachments} onCheckedChange={(v) => setAttachments(!!v)} />
              {uiText("允许下载附件")}
            </label>
            {editing && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={changePassword}
                  onCheckedChange={(v) => setChangePassword(!!v)}
                />
                {uiText("修改访问密码（留空移除）")}
              </label>
            )}
            {(!editing || changePassword) && (
              <div className="space-y-1">
                <Label htmlFor="link-password">{uiText("访问密码（可选）")}</Label>
                <Input
                  id="link-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}
            <div className="rounded-md bg-muted p-2 text-xs">
              {uiText(
                "转让完成、释放或删除邮箱后，旧链接永久失效。批量生成按邮箱所有者额度逐项检查。"
              )}
            </div>
            <DialogFooter>
              <Button
                type="submit"
                disabled={
                  mutation.isPending ||
                  (!editing &&
                    (effectiveMode === "existing"
                      ? !selected.length || selected.length > 100
                      : !domainId ||
                        options.isLoading ||
                        (effectiveMode === "random"
                          ? Number(count) < 1 ||
                            Number(count) > 100 ||
                            !Number.isInteger(Number(count))
                          : !addresses.trim() ||
                            addresses.split(/\r?\n/).filter((v) => v.trim()).length > 100)))
                }
              >
                {uiText(mutation.isPending ? "处理中…" : editing ? "保存" : "生成链接")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!created}
        onOpenChange={(v) => {
          if (!v) setCreated(null)
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90svh] overflow-y-auto sm:max-w-xl"
          data-lanqin-i18n-ignore
        >
          <DialogHeader>
            <DialogTitle>{uiText("生成结果")}</DialogTitle>
          </DialogHeader>
          <Label htmlFor="generated-links">
            {uiText("请复制保存，也可稍后通过“链接”按钮查看")}
          </Label>
          <Textarea
            id="generated-links"
            readOnly
            rows={8}
            value={(created?.items || []).map((l) => linkURL(l.token!)).join("\n")}
          />
          {!!created?.items.length && (
            <Button
              onClick={() => void copy(created.items.map((l) => linkURL(l.token!)).join("\n"))}
            >
              <Copy className="mr-2 h-4 w-4" />
              {uiText("复制全部")}
            </Button>
          )}
          {created?.failures.map((f, i) => (
            <p key={i} className="break-all text-sm text-destructive">
              {f.mailboxId}：{uiText(f.error)}
            </p>
          ))}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!linkToken}
        onOpenChange={(v) => {
          if (!v) setLinkToken("")
        }}
      >
        <DialogContent aria-describedby={undefined} data-lanqin-i18n-ignore>
          <DialogHeader>
            <DialogTitle>{uiText("链接")}</DialogTitle>
          </DialogHeader>
          <Textarea
            readOnly
            value={linkToken ? linkURL(linkToken) : ""}
            aria-label={uiText("长效链接")}
            rows={3}
          />
          <Button onClick={() => void copy(linkURL(linkToken))}>{uiText("复制链接")}</Button>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!legacy}
        onOpenChange={(v) => {
          if (!v) setLegacy(null)
        }}
        title={uiText("重新生成链接？")}
        description={uiText("旧版本未保存完整链接。重新生成会让旧链接失效，并计入今日生成次数。")}
        confirmText={uiText("重新生成")}
        pending={rotate.isPending}
        onConfirm={() => {
          if (legacy) rotate.mutate(legacy)
        }}
      />
      <ConfirmDialog
        open={!!revoke}
        onOpenChange={(v) => {
          if (!v) setRevoke(null)
        }}
        title={uiText("撤销长效链接？")}
        description={uiText("撤销后无法恢复，已经下载的内容不受影响。")}
        confirmText={uiText("撤销")}
        destructive
        onConfirm={() => {
          if (revoke) revokeMutation.mutate(revoke.id)
        }}
      />
    </section>
  )
}

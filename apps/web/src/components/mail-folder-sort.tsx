import * as React from "react"
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { uiText, useLanguage } from "@/lib/language"
import { applyMailFolderOrder } from "@/lib/mail-folder-order"
import { cn } from "@/lib/utils"

export type SortableMailItem = { key: string; label: string; icon: React.ReactNode }

export function MailFolderSortDialog({
  items,
  title = "邮件夹排序",
  defaultItems,
  onSave,
  onClose,
}: {
  title?: string
  items: SortableMailItem[]
  defaultItems: SortableMailItem[]
  onSave: (keys: string[]) => Promise<boolean>
  onClose: () => void
}) {
  useLanguage()
  const [keys, setKeys] = React.useState(() => items.map((item) => item.key))
  const [saving, setSaving] = React.useState(false)
  const [resetDefault, setResetDefault] = React.useState(false)
  const [active, setActive] = React.useState("")
  const [error, setError] = React.useState(false)
  const [announcement, setAnnouncement] = React.useState("")
  const list = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef<{ key: string; pointer: number; original: string[] } | null>(null)
  const visible = applyMailFolderOrder(items, keys, (item) => item.key)
  function move(key: string, target: string) {
    setResetDefault(false)
    setKeys((current) => {
      const from = current.indexOf(key),
        to = current.indexOf(target)
      if (from < 0 || to < 0 || from === to) return current
      const next = [...current]
      next.splice(from, 1)
      next.splice(to, 0, key)
      return next
    })
  }
  function step(key: string, amount: number) {
    const index = visible.findIndex((item) => item.key === key)
    const target = visible[index + amount]
    if (target) move(key, target.key)
  }
  function stop(cancel = false) {
    if (cancel && drag.current) setKeys(drag.current.original)
    drag.current = null
    setActive("")
    setAnnouncement(cancel ? uiText("已取消拖动") : uiText("顺序已调整"))
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (saving) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (saving) event.preventDefault()
        }}
        aria-describedby={undefined}
        data-lanqin-i18n-ignore
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-md flex-col gap-4 rounded-lg p-4 sm:p-6"
      >
        <DialogHeader>
          <DialogTitle>{uiText(title)}</DialogTitle>
        </DialogHeader>
        <div
          ref={list}
          role="list"
          className="min-h-0 overflow-y-auto overscroll-contain rounded-md border p-1"
          data-folder-sort-list
          onPointerMove={(event) => {
            if (drag.current?.pointer !== event.pointerId || !list.current) return
            const bounds = list.current.getBoundingClientRect()
            if (event.clientY < bounds.top + 36) list.current.scrollTop -= 12
            if (event.clientY > bounds.bottom - 36) list.current.scrollTop += 12
            const target = document
              .elementFromPoint(event.clientX, event.clientY)
              ?.closest<HTMLElement>("[data-folder-sort-key]")
            if (target && list.current.contains(target) && target.dataset.folderSortKey)
              move(drag.current.key, target.dataset.folderSortKey)
          }}
          onPointerUp={() => stop()}
          onPointerCancel={() => stop(true)}
          onLostPointerCapture={() => {
            if (drag.current) stop(true)
          }}
        >
          {visible.map((item, index) => (
            <div
              key={item.key}
              role="listitem"
              data-folder-sort-key={item.key}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-md px-1 py-1",
                active === item.key && "bg-accent ring-1 ring-inset ring-border"
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={saving}
                className="h-10 w-10 shrink-0 touch-none cursor-grab active:cursor-grabbing"
                aria-label={uiText("拖动排序：{0}", [item.label])}
                title={uiText("拖动或使用上下方向键排序")}
                onPointerDown={(event) => {
                  if (event.button !== 0 || !event.isPrimary) return
                  event.preventDefault()
                  event.currentTarget.focus()
                  list.current?.setPointerCapture(event.pointerId)
                  drag.current = { key: item.key, pointer: event.pointerId, original: [...keys] }
                  setActive(item.key)
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault()
                    step(item.key, event.key === "ArrowUp" ? -1 : 1)
                  }
                  if (event.key === "Escape" && drag.current) {
                    event.preventDefault()
                    event.stopPropagation()
                    stop(true)
                  }
                }}
              >
                <GripVertical className="h-4 w-4 text-muted-foreground" />
              </Button>
              <span className="shrink-0">{item.icon}</span>
              <span className="min-w-0 flex-1 truncate text-sm" title={item.label}>
                {item.label}
              </span>
              <div className="flex shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-9 w-8"
                  disabled={saving || index === 0}
                  aria-label={uiText("上移：{0}", [item.label])}
                  onClick={() => step(item.key, -1)}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-9 w-8"
                  disabled={saving || index === visible.length - 1}
                  aria-label={uiText("下移：{0}", [item.label])}
                  onClick={() => step(item.key, 1)}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
        <span className="sr-only" role="status">
          {announcement}
        </span>
        {error && (
          <div role="alert" className="text-sm text-destructive">
            {uiText("排序保存失败，请重试")}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => {
              setResetDefault(true)
              setKeys(defaultItems.map((item) => item.key))
            }}
          >
            <RotateCcw className="h-4 w-4" />
            {uiText("恢复默认")}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onClose}>
              {uiText("取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || !!active}
              onClick={async () => {
                setSaving(true)
                setError(false)
                const ok = await onSave(resetDefault ? [] : visible.map((item) => item.key))
                setSaving(false)
                if (ok) onClose()
                else setError(true)
              }}
            >
              {uiText("保存")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

import { Archive, ArchiveRestore, Star, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { uiText, useLanguage as useUiLanguage } from "@/lib/language"
import { cn } from "@/lib/utils"
import { mailActionPolicy } from "@/lib/mail-action-policy"

export function MailRowActions({
  folder,
  starredView = false,
  starred,
  onArchive,
  onDelete,
  onStar,
  className,
}: {
  folder: string
  starredView?: boolean
  starred: boolean
  onArchive: () => void
  onDelete: () => void
  onStar: () => void
  className?: string
}) {
  useUiLanguage()

  const policy = mailActionPolicy(folder, starredView)
  const archived = policy.archived

  return (
    <div className={cn("flex shrink-0 items-center gap-0.5", className)}>
      {policy.archive && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={archived ? uiText("取消归档") : uiText("归档")}
          title={archived ? uiText("取消归档") : uiText("归档")}
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation()
            onArchive()
          }}
        >
          {archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={uiText("删除")}
        title={uiText("删除")}
        className="h-7 w-7 text-muted-foreground hover:text-destructive"
        onClick={(event) => {
          event.stopPropagation()
          onDelete()
        }}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      {policy.star && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={starred ? uiText("取消星标") : uiText("添加星标")}
          title={starred ? uiText("取消星标") : uiText("添加星标")}
          className="h-7 w-7 text-muted-foreground hover:text-yellow-500"
          onClick={(event) => {
            event.stopPropagation()
            onStar()
          }}
        >
          <Star className={cn("h-4 w-4", starred && "fill-yellow-400 text-yellow-500")} />
        </Button>
      )}
    </div>
  )
}

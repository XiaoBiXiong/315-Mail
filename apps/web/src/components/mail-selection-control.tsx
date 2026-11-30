import { ListChecks, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { uiText, useLanguage } from "@/lib/language"

export function MailSelectionControl({
  selecting,
  allSelected,
  someSelected,
  disabled,
  onToggle,
  onSelectAll,
}: {
  selecting: boolean
  allSelected: boolean
  someSelected: boolean
  disabled: boolean
  onToggle: () => void
  onSelectAll: (checked: boolean) => void
}) {
  useLanguage()

  return (
    <div className="flex shrink-0 items-center gap-2">
      {selecting && (
        <Checkbox
          aria-label={uiText("选择当前页邮件")}
          checked={allSelected ? true : someSelected ? "indeterminate" : false}
          disabled={disabled}
          onCheckedChange={(value) => onSelectAll(value === true)}
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground"
        aria-label={uiText(selecting ? "取消选择" : "选择邮件")}
        title={uiText(selecting ? "取消选择" : "选择邮件")}
        disabled={disabled && !selecting}
        onClick={onToggle}
      >
        {selecting ? <X className="size-4" /> : <ListChecks className="size-4" />}
      </Button>
    </div>
  )
}

import * as React from "react"
import type { MailboxApplyOptions } from "@/lib/api"
import { uiText, useLanguage } from "@/lib/language"
import { errorMessage } from "@/lib/ui-errors"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export function MailboxCreateForm({
  options,
  pending,
  onApply,
}: {
  options: MailboxApplyOptions
  pending: boolean
  onApply: (payload: { domainId: string; localPart: string; displayName: string }) => Promise<void>
}) {
  useLanguage()
  const [domainId, setDomainId] = React.useState(options.domains[0]?.id || "")
  const [localPart, setLocalPart] = React.useState("")
  const [failure, setFailure] = React.useState<unknown>(null)
  const selected = options.domains.some((domain) => domain.id === domainId)
    ? domainId
    : options.domains[0]?.id || ""
  return (
    <Card className="rounded-lg shadow-none" data-lanqin-i18n-ignore>
      <CardHeader className="p-4">
        <CardTitle className="flex min-h-8 items-center gap-2.5 text-lg leading-7">
          {uiText("创建新邮箱")}
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-0">
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (pending || !localPart.trim() || !selected) return
            setFailure(null)
            try {
              await onApply({ domainId: selected, localPart: localPart.trim(), displayName: "" })
              setLocalPart("")
            } catch (error) {
              setFailure(error)
            }
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
            <Input
              className="h-11 text-base"
              aria-label={uiText("邮箱前缀")}
              placeholder={uiText("输入邮箱地址前缀")}
              value={localPart}
              disabled={pending}
              required
              onChange={(e) => setLocalPart(e.target.value)}
            />
            <Select value={selected} disabled={pending} onValueChange={setDomainId}>
              <SelectTrigger className="h-11 text-base" aria-label={uiText("域名后缀")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.domains.map((domain) => (
                  <SelectItem key={domain.id} value={domain.id}>
                    {domain.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              className="h-11 px-6 text-base"
              disabled={pending || !localPart.trim() || !selected}
            >
              {uiText(pending ? "申请中..." : "创建")}
            </Button>
          </div>
          {failure != null && (
            <div role="alert" className="text-sm text-destructive">
              {uiText(errorMessage(failure))}
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  )
}

import * as React from "react"
import { Button } from "@/components/ui/button"
import { useLanguage, uiText } from "@/lib/language"
import type MailBodyComposer from "./mail-body-composer"

type Composer = typeof MailBodyComposer
let pending: Promise<Composer> | undefined

function loadComposer() {
  pending ??= import("./mail-body-composer")
    .then((module) => module.default)
    .catch((error: unknown) => {
      pending = undefined
      throw error
    })
  return pending
}

export function MailComposerLoader(props: React.ComponentProps<Composer>) {
  useLanguage()
  const [Component, setComponent] = React.useState<Composer | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [attempt, setAttempt] = React.useState(0)
  React.useEffect(() => {
    let active = true
    loadComposer().then(
      (loaded) => {
        if (active) setComponent(() => loaded)
      },
      () => {
        if (active) setFailed(true)
      }
    )
    return () => {
      active = false
    }
  }, [attempt])
  if (Component) return <Component {...props} />
  return (
    <div role="status" className="min-h-40 p-4 text-sm text-muted-foreground">
      {failed ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setFailed(false)
            setAttempt((value) => value + 1)
          }}
        >
          {uiText("重试")}
        </Button>
      ) : (
        uiText("加载中")
      )}
    </div>
  )
}

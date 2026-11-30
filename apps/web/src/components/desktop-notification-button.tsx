import * as React from "react"
import { Bell, BellOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { uiText, useLanguage } from "@/lib/language"
import { preferenceEnabled, setNotificationPreference } from "@/lib/desktop-notifications"

export function DesktopNotificationButton() {
  useLanguage()
  const { toast } = useToast()
  const [enabled, setEnabled] = React.useState(preferenceEnabled)
  const [permission, setPermission] = React.useState<NotificationPermission>(() =>
    "Notification" in window ? Notification.permission : "denied"
  )
  const [pending, setPending] = React.useState(false)
  React.useEffect(() => {
    const refresh = () => {
      if ("Notification" in window) setPermission(Notification.permission)
      setEnabled(preferenceEnabled())
    }
    window.addEventListener("focus", refresh)
    window.addEventListener("storage", refresh)
    return () => {
      window.removeEventListener("focus", refresh)
      window.removeEventListener("storage", refresh)
    }
  }, [])

  if (!("Notification" in window)) return null
  const active = permission === "granted" && enabled
  const label = active ? uiText("关闭桌面通知") : uiText("开启桌面通知")
  async function toggle() {
    setPending(true)
    try {
      const current = Notification.permission
      const next = current === "default" ? await Notification.requestPermission() : current
      setPermission(next)
      if (next !== "granted") {
        toast({ title: uiText("请在浏览器设置中允许通知") })
        return
      }
      const nextEnabled = current === "granted" ? !preferenceEnabled() : true
      setNotificationPreference(nextEnabled)
      setEnabled(nextEnabled)
    } catch {
      toast({ title: uiText("无法开启桌面通知") })
    } finally {
      setPending(false)
    }
  }
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={pending}
      onClick={() => void toggle()}
    >
      {active ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
    </Button>
  )
}

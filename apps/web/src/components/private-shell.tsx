import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import { AuthGuard } from "@/components/auth-guard"
import { AuthLoading } from "@/components/auth-states"
import { useMe } from "@/hooks/use-me"
import { mailboxListQuery } from "@/lib/mail-queries"

const ProtectedLayout = React.lazy(() =>
  import("@/components/protected-layout").then((module) => ({ default: module.ProtectedLayout }))
)

export function PrivateShell() {
  const me = useMe()
  const queryClient = useQueryClient()
  React.useEffect(() => {
    if (!me.data?.user) return
    const pathname = window.location.pathname.replace(/\/$/, "") || "/"
    if (/^\/(?:mail(?:\/starred)?)?$/.test(pathname)) {
      void queryClient.prefetchQuery(mailboxListQuery)
      void import("@/pages/mail").catch(() => undefined)
    } else if (pathname === "/profile") {
      void import("@/pages/profile").catch(() => undefined)
    } else if (pathname === "/admin") {
      void import("@/pages/admin").catch(() => undefined)
    }
  }, [me.data?.user, queryClient])
  return (
    <AuthGuard>
      <React.Suspense fallback={<AuthLoading />}>
        <ProtectedLayout />
      </React.Suspense>
    </AuthGuard>
  )
}

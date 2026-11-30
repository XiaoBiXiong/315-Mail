import { ApiError, errorMessage } from "@/lib/ui-errors"
import React from "react"
import { Navigate, useLocation } from "react-router-dom"
import { useMe } from "@/hooks/use-me"
import { AuthLoading, AuthError } from "@/components/auth-states"

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const me = useMe()
  const location = useLocation()

  if (me.isLoading) return <AuthLoading />
  const sessionRejected = me.error instanceof ApiError && [401, 403].includes(me.error.status)
  if (me.isError && !sessionRejected && !me.data?.user)
    return <AuthError message={errorMessage(me.error)} onRetry={() => me.refetch()} />
  if (sessionRejected || !me.data?.user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    )
  }

  return <>{children}</>
}

import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"

export function useProfileMenuOrder(userId: string) {
  const qc = useQueryClient()
  const queryKey = ["profile-menu-order", userId]
  const query = useQuery({
    queryKey,
    queryFn: api.profileOrder,
    enabled: !!userId,
    refetchInterval: 30000,
  })
  const [pending, setPending] = React.useState(false)
  const busy = React.useRef(false)
  async function save(keys: string[]) {
    if (!userId || !query.isSuccess || busy.current) return false
    busy.current = true
    setPending(true)
    try {
      await qc.cancelQueries({ queryKey })
      const result = await api.saveProfileOrder(keys)
      qc.setQueryData(queryKey, result)
      return true
    } catch {
      return false
    } finally {
      busy.current = false
      setPending(false)
    }
  }
  return {
    order: query.data?.order || [],
    save,
    pending,
    ready: query.isSuccess,
    failed: query.isError,
    retry: query.refetch,
  }
}

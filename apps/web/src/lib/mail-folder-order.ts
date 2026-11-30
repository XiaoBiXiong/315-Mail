import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"

export function useMailFolderOrder(userId: string) {
  const qc = useQueryClient()
  const queryKey = ["mail-folder-order", userId]
  const query = useQuery({
    queryKey,
    queryFn: api.folderOrder,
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
      const result = await api.saveFolderOrder(keys)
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

export function applyMailFolderOrder<T>(
  items: T[],
  order: string[],
  key: (item: T) => string
): T[] {
  const positions = new Map(order.map((id, index) => [id, index]))
  return [...items].sort(
    (a, b) => (positions.get(key(a)) ?? order.length) - (positions.get(key(b)) ?? order.length)
  )
}

export function mergeMailFolderOrder(order: string[], visibleKeys: string[]) {
  const visible = new Set(visibleKeys)
  const next = [...visibleKeys]
  return [
    ...order
      .map((key) => (visible.has(key) ? next.shift() : key))
      .filter((key): key is string => !!key),
    ...next,
  ]
}

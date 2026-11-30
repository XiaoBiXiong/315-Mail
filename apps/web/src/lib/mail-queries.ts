import {
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
  type QueryKey,
  type InfiniteData,
} from "@tanstack/react-query"
import { api, type ListResponse, type MailMessage } from "@/lib/api"
import { ApiError } from "@/lib/ui-errors"

export function retryMailRead(failureCount: number, error: Error) {
  if (failureCount > 0) return false
  if (error instanceof ApiError) return [502, 503, 504].includes(error.status)
  return error.message === "网络请求失败"
}

export const mailboxListQuery = queryOptions({
  queryKey: ["mailboxes", "mine"],
  queryFn: api.myMailboxes,
  retry: retryMailRead,
})

export async function refreshMailFirstPage(
  client: QueryClient,
  key: QueryKey,
  fetchPage: () => Promise<ListResponse<MailMessage>>,
  signal: AbortSignal
) {
  const before = client.getQueryState<InfiniteData<ListResponse<MailMessage>>>(key)
  if (!before?.data?.pages.length || before.fetchStatus !== "idle") return
  const next = await fetchPage()
  const current = client.getQueryState<InfiniteData<ListResponse<MailMessage>>>(key)
  if (
    signal.aborted ||
    !current ||
    current.fetchStatus !== "idle" ||
    current.data !== before.data ||
    current.dataUpdatedAt !== before.dataUpdatedAt ||
    current.isInvalidated !== before.isInvalidated
  )
    return
  if (JSON.stringify(before.data.pages[0]) === JSON.stringify(next)) return
  if (before.data.pages.length === 1) {
    client.setQueryData(key, { ...before.data, pages: [next] })
  } else {
    await client.invalidateQueries({ queryKey: key, exact: true })
  }
}

export function mailMessagesQuery(
  mailboxId: string,
  view: string,
  folder: string,
  labelId: string,
  search: string,
  pageSize: number
) {
  return infiniteQueryOptions({
    queryKey: ["messages", mailboxId, view, folder, labelId, search, pageSize],
    queryFn: ({ pageParam, signal }) => {
      if (view === "starred")
        return api.starredMessages(search, pageParam, mailboxId, pageSize, signal)
      if (view === "label")
        return api.labelMessages(labelId, search, pageParam, mailboxId, pageSize, signal)
      return api.messages(folder, search, pageParam, mailboxId, pageSize, signal)
    },
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor || undefined,
    retry: retryMailRead,
    staleTime: 10_000,
  })
}

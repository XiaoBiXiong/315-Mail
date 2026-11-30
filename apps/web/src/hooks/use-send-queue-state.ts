import { useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"

export function useSendQueueState(mailboxId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["send-queue-state", mailboxId],
    enabled,
    queryFn: async () => ({ ...(await api.sendQueueState(mailboxId)), receivedAt: Date.now() }),
    refetchInterval: (query) =>
      query.state.data && query.state.data.queued + query.state.data.sending > 0 ? 1000 : 15000,
    refetchIntervalInBackground: true,
  })
}

import { useQuery, type UseQueryOptions } from "@tanstack/react-query"
import { api } from "@/lib/api"
import type { User } from "@/lib/api"
import { retryMailRead } from "@/lib/mail-queries"

type MeResponse = { user: User }

export function useMe(
  options?: Omit<UseQueryOptions<MeResponse, Error, MeResponse, ["me"]>, "queryKey" | "queryFn">
) {
  return useQuery({
    queryKey: ["me"],
    queryFn: api.me,
    retry: retryMailRead,
    ...options,
  })
}

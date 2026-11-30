import { useSendQueueState } from "@/hooks/use-send-queue-state"
import { SendCountdown } from "@/components/send-countdown"
import { MailRowActions } from "@/components/mail-row-actions"
import { MailSelectionControl } from "@/components/mail-selection-control"
import { DesktopNotificationButton } from "@/components/desktop-notification-button"
import { desktopNotificationsEnabled } from "@/lib/desktop-notifications"
import { mailActionPolicy, mailBulkActions, type BulkAction } from "@/lib/mail-action-policy"
import {
  uiMessage,
  type UiText,
  getInitialLanguage,
  uiText,
  useLanguage as useUiLanguage,
  Language,
  useLanguage,
} from "@/lib/language"
import { errorMessage } from "@/lib/ui-errors"
import {
  mailboxListQuery,
  mailMessagesQuery,
  refreshMailFirstPage,
  retryMailRead,
} from "@/lib/mail-queries"
import { LanguageSelector } from "@/components/language-selector"
import * as React from "react"
import DOMPurify from "dompurify"
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useNavigate, useSearchParams } from "react-router-dom"
import type { ImperativePanelHandle } from "react-resizable-panels"
import {
  Archive,
  ArrowLeft,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Clock3,
  Copy,
  Ellipsis,
  FileText,
  Forward,
  History,
  Inbox,
  Mail,
  MailCheck,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  PencilLine,
  Plus,
  RefreshCcw,
  Reply,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react"
import {
  api,
  ExternalImapAccount,
  ListResponse,
  Mailbox,
  MailFolder,
  MailLabel,
  MailMessage,
  SendPayload,
  DraftPayload,
  ScheduledSend,
  SendQueueItem,
  SendQueueAuditEvent,
  SendQueueStatus,
  PermissionLimits,
} from "@/lib/api"
import {
  cn,
  decodeMimeHeader,
  formatBytes,
  formatDate,
  formatDateTime,
  generateLabelColor,
} from "@/lib/utils"
import { applyTheme, getInitialTheme } from "@/lib/theme"
import { MailFolderSortDialog } from "@/components/mail-folder-sort"
import {
  applyMailFolderOrder,
  mergeMailFolderOrder,
  useMailFolderOrder,
} from "@/lib/mail-folder-order"
import { useDisplayMode } from "@/lib/display-mode"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { Label } from "@/components/ui/label"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { ConfirmDialog } from "@/components/confirm-dialog"
import {
  htmlComposerValue,
  htmlContainsMeaningfulContent,
  plainTextComposerValue,
  plainTextToHtml,
  quotedComposerValue,
  withPrefix,
  type ComposerValue,
} from "@/components/mail-content"
import {
  defaultScheduledSendValue,
  scheduledSendPresets,
  toDateTimeLocalValue,
} from "@/components/mail-schedule-utils"
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar"
import { MailHtmlFrame } from "@/components/mail-html-frame"
import { MailAttachment } from "@/components/mail-attachment"
import { useMe } from "@/hooks/use-me"
import { useIsMobile } from "@/hooks/use-mobile"
import { useToast } from "@/hooks/use-toast"
import { hasPermission } from "@/lib/permissions"

import { MailComposerLoader } from "@/components/mail-composer-loader"

const folderIcons: Record<string, React.ReactNode> = {
  inbox: <Inbox className="h-4 w-4" />,
  sent: <Send className="h-4 w-4" />,
  drafts: <FileText className="h-4 w-4" />,
  archive: <Archive className="h-4 w-4" />,
  spam: <Trash2 className="h-4 w-4" />,
  trash: <Trash2 className="h-4 w-4" />,
}
const folderLabels: Record<string, string> = {
  Inbox: "收件箱",
  Sent: "已发送",
  Drafts: "草稿箱",
  Archive: "归档列表",
  Spam: "垃圾邮件",
  Trash: "回收站",
}

type ComposeDraft = {
  key: string
  id?: string
  mailboxId?: string
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  text?: string
  html?: string
  files?: File[]
  isDraft?: boolean
}
type MailFilter = "all" | "unread" | "starred" | "attachments"
type MailView = "folder" | "starred" | "label" | "scheduled" | "sendQueue" | "external"
type MailListResponse = { items?: MailMessage[]; nextCursor?: string; totalCount?: number }
type MailPageSize = 20 | 30 | 50
type PendingConfirm = {
  title: UiText
  description?: UiText
  confirmText: string
  onConfirm: () => void
}
type MailNotificationState = { latestId: string; latestReceivedAt: string }
type ComposeSendIntent = {
  title: string
  description: UiText
  confirmText: string
  onConfirm: () => void
}
type MessageContextMenuState = { message: MailMessage; x: number; y: number }
type SidebarContextMenuState = { item: MailMenuItem; x: number; y: number }
type FolderDropTarget = { key: string; edge: "before" | "after" | "end" }

const MAIL_PAGE_SIZE_KEY = "lanqin:mail-page-size"

function getInitialMailPageSize(): MailPageSize {
  const stored = Number(localStorage.getItem(MAIL_PAGE_SIZE_KEY))
  return stored === 20 || stored === 50 ? stored : 30
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<unknown>
) {
  let nextIndex = 0
  let hasError = false
  let firstError: unknown
  const workerCount = Math.min(Math.max(1, limit), items.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (!hasError) {
      const index = nextIndex++
      if (index >= items.length) return
      try {
        await task(items[index], index)
      } catch (error) {
        hasError = true
        firstError = error
      }
    }
  })
  await Promise.all(workers)
  if (hasError) throw firstError
}

type MailMenuItem =
  | {
      type: "starred"
      key: string
      label: string
      icon: React.ReactNode
      count: number
      order: number
    }
  | {
      type: "scheduled"
      key: string
      label: string
      icon: React.ReactNode
      count: number
      order: number
    }
  | {
      type: "sendQueue"
      key: string
      label: string
      icon: React.ReactNode
      count: number
      order: number
    }
  | {
      type: "folder"
      key: string
      folderId: string
      folderName: string
      label: string
      icon: React.ReactNode
      count: number
      custom: boolean
      order: number
    }

const filterLabels: Record<MailFilter, string> = {
  all: "全部邮件",
  unread: "未读邮件",
  starred: "星标邮件",
  attachments: "有附件",
}

export function MailPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const navigate = useNavigate()
  const [urlParams, setURLParams] = useSearchParams()
  const deepLinkMailboxId = urlParams.get("mailboxId") || ""
  const deepLinkMessageId = urlParams.get("messageId") || ""
  const me = useMe()
  const [folder, setFolder] = React.useState("Inbox")
  const [mailView, setMailView] = React.useState<MailView>("folder")
  const [selectedLabelId, setSelectedLabelId] = React.useState("")
  const [query, setQuery] = React.useState("")
  const [messagePageIndex, setMessagePageIndex] = React.useState(0)
  const [messagePageSize, setMessagePageSize] = React.useState<MailPageSize>(getInitialMailPageSize)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [compactSelectedIds, setCompactSelectedIds] = React.useState<string[]>([])
  const [selectionMode, setSelectionMode] = React.useState(false)
  const [composeOpen, setComposeOpen] = React.useState(false)
  const [composeDraft, setComposeDraft] = React.useState<ComposeDraft | undefined>()
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false)
  const [mailFilter, setMailFilter] = React.useState<MailFilter>("all")
  const [selectedMailboxId, setSelectedMailboxId] = React.useState(
    () => localStorage.getItem("lanqin:selected-mailbox") || ""
  )
  const [selectedExternalAccountId, setSelectedExternalAccountId] = React.useState("")
  const [expandedExternalAccountIds, setExpandedExternalAccountIds] = React.useState<string[]>([])
  const [externalFolder, setExternalFolder] = React.useState("INBOX")
  const [darkMode, setDarkMode] = React.useState(getInitialTheme)
  const [language] = useLanguage()
  const [displayMode] = useDisplayMode()
  const isMobile = useIsMobile()
  const [refreshing, setRefreshing] = React.useState(false)
  const [listAutoRefreshing, setListAutoRefreshing] = React.useState(false)
  const [lastAutoRefreshAt, setLastAutoRefreshAt] = React.useState<Date | null>(null)
  const [bulkPending, setBulkPending] = React.useState(false)
  const [pendingConfirm, setPendingConfirm] = React.useState<PendingConfirm | null>(null)
  const [cancelingScheduledId, setCancelingScheduledId] = React.useState("")
  const [sendQueueStatus, setSendQueueStatus] = React.useState<SendQueueStatus | "all">("all")
  const [sendQueueMessageId, setSendQueueMessageId] = React.useState("")
  const [sendQueueRecipient, setSendQueueRecipient] = React.useState("")
  const [sendQueueFrom, setSendQueueFrom] = React.useState("")
  const [sendQueueTo, setSendQueueTo] = React.useState("")
  const [sendQueueAuditId, setSendQueueAuditId] = React.useState("")
  const [sendQueuePendingId, setSendQueuePendingId] = React.useState("")
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false)
  const [labelEditMode, setLabelEditMode] = React.useState(false)
  const [newLabelEditing, setNewLabelEditing] = React.useState(false)
  const [messageContextMenu, setMessageContextMenu] =
    React.useState<MessageContextMenuState | null>(null)
  const [sidebarContextMenu, setSidebarContextMenu] =
    React.useState<SidebarContextMenuState | null>(null)
  const [folderSortOpen, setFolderSortOpen] = React.useState(false)
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [draggingFolderId, setDraggingFolderId] = React.useState("")
  const [folderDropTarget, setFolderDropTarget] = React.useState<FolderDropTarget | null>(null)
  const sidebarPanelRef = React.useRef<ImperativePanelHandle>(null)
  const themeMountedRef = React.useRef(false)
  const mailNotifyStateRef = React.useRef<Record<string, MailNotificationState>>({})
  const mailAudioContextRef = React.useRef<AudioContext | null>(null)
  const user = me.data?.user
  const canAccessMail = hasPermission(user, "mail.access")
  const canReadMail = hasPermission(user, "mail.messages.read")
  const canSendMail = hasPermission(user, "mail.messages.send")
  const canManageDrafts = hasPermission(user, "mail.messages.drafts")
  const canScheduleMail = hasPermission(user, "mail.messages.schedule")
  const canOrganizeMail = hasPermission(user, "mail.messages.organize")
  const canManageLabels = hasPermission(user, "mail.labels.manage")
  const hasAttachmentPermission = hasPermission(user, "mail.attachments.download")
  const canManageSignatures = hasPermission(user, "mail.signatures.manage")
  const publicSettings = useQuery({ queryKey: ["public-settings"], queryFn: api.publicSettings })
  const externalImapEnabled = publicSettings.data?.externalImapEnabled ?? false

  const mailboxList = useQuery({
    ...mailboxListQuery,
    enabled: canAccessMail,
  })
  const externalMailAccounts = useQuery({
    queryKey: ["mail-external-accounts"],
    queryFn: api.externalMailAccounts,
    enabled: canAccessMail && canReadMail && externalImapEnabled,
  })
  const selectedExternalAccount = React.useMemo(
    () =>
      externalImapEnabled
        ? externalMailAccounts.data?.items.find((item) => item.id === selectedExternalAccountId)
        : undefined,
    [externalImapEnabled, externalMailAccounts.data?.items, selectedExternalAccountId]
  )
  const externalFolders = useQuery({
    queryKey: ["mail-external-folders", selectedExternalAccountId],
    queryFn: () => api.externalFolders(selectedExternalAccountId),
    enabled: !!selectedExternalAccountId && canReadMail && externalImapEnabled,
  })
  const externalMessagesStoredLocally = selectedExternalAccount?.storageMode === "local"
  const selectedMailbox = React.useMemo(() => {
    const items = mailboxList.data?.items || []
    return items.find((item) => item.id === selectedMailboxId) || items[0]
  }, [mailboxList.data?.items, selectedMailboxId])
  const activeMailboxId = selectedMailbox?.id || ""
  const folderPreloadTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  React.useEffect(() => {
    return () => {
      if (folderPreloadTimer.current) clearTimeout(folderPreloadTimer.current)
    }
  }, [activeMailboxId, canReadMail])
  const selectedMailboxOwned = selectedMailbox?.access !== "read"
  const canDownloadAttachments =
    hasAttachmentPermission &&
    (selectedMailboxOwned || selectedMailbox?.shareAllowsAttachments !== false)
  const canSendSelectedMailbox = canSendMail && selectedMailboxOwned
  const canManageSelectedDrafts = canManageDrafts && selectedMailboxOwned
  const canScheduleSelectedMailbox = canScheduleMail && selectedMailboxOwned
  const canOrganizeSelectedMailbox = canOrganizeMail && selectedMailboxOwned
  const canManageSelectedLabels = canManageLabels && selectedMailboxOwned
  const restrictedSharedMailbox =
    selectedMailbox?.access === "read" && selectedMailbox.shareScope === "custom"
  const hasMailboxes = (mailboxList.data?.items.length || 0) > 0
  const folders = useQuery({
    queryKey: ["folders", activeMailboxId],
    queryFn: () => api.folders(activeMailboxId),
    enabled: !!activeMailboxId && canReadMail,
    retry: retryMailRead,
  })
  const labels = useQuery({
    queryKey: ["labels", activeMailboxId],
    queryFn: () => api.labels(activeMailboxId),
    enabled: !!activeMailboxId && (canReadMail || canManageLabels),
    retry: retryMailRead,
  })
  const sharedSelectionReady =
    !restrictedSharedMailbox ||
    mailView === "external" ||
    (mailView === "folder" && !!folders.data?.items.some((item) => item.name === folder)) ||
    (mailView === "label" && !!labels.data?.items.some((item) => item.id === selectedLabelId)) ||
    (mailView === "starred" && !!selectedMailbox?.shareIncludesStarred)
  const mailStats = useQuery({
    queryKey: ["mail-stats", activeMailboxId],
    queryFn: () => api.mailStats(activeMailboxId),
    enabled: !!activeMailboxId && selectedMailboxOwned && hasPermission(user, "mail.stats.view"),
  })
  const canViewSendQueue = canReadMail && selectedMailboxOwned
  const sendQueueAudit = useQuery({
    queryKey: ["send-queue-audit", sendQueueAuditId],
    queryFn: () => api.sendQueueAudit(sendQueueAuditId),
    enabled: mailView === "sendQueue" && !!sendQueueAuditId && canViewSendQueue,
  })
  const mailRefreshInterval = publicSettings.data?.mailAutoRefresh
    ? Math.max(publicSettings.data.mailRefreshMs || 30000, 5000)
    : false
  const isPlainInboxView = mailView === "folder" && folder === "Inbox" && query.trim() === ""
  React.useEffect(() => {
    if (externalImapEnabled) return
    setSelectedExternalAccountId("")
    setExpandedExternalAccountIds([])
    if (mailView === "external") setMailView("folder")
  }, [externalImapEnabled, mailView])
  React.useEffect(() => {
    const ids = new Set((externalMailAccounts.data?.items || []).map((item) => item.id))
    setExpandedExternalAccountIds((current) => {
      const next = current.filter((id) => ids.has(id))
      return next.length === current.length ? current : next
    })
  }, [externalMailAccounts.data?.items])
  React.useEffect(() => {
    if (!restrictedSharedMailbox || !folders.isSuccess || !labels.isSuccess) return
    if (mailView === "folder" && folders.data.items.some((item) => item.name === folder)) return
    if (mailView === "label" && labels.data.items.some((item) => item.id === selectedLabelId))
      return
    if (mailView === "starred" && selectedMailbox?.shareIncludesStarred) return
    const firstFolder = folders.data.items[0]
    if (firstFolder) {
      setMailView("folder")
      setFolder(firstFolder.name)
      setSelectedLabelId("")
    } else if (labels.data.items[0]) {
      setMailView("label")
      setSelectedLabelId(labels.data.items[0].id)
    } else if (selectedMailbox?.shareIncludesStarred) {
      setMailView("starred")
      setSelectedLabelId("")
    }
    setSelectedId(null)
  }, [
    folder,
    folders.data?.items,
    folders.isSuccess,
    labels.data?.items,
    labels.isSuccess,
    mailView,
    restrictedSharedMailbox,
    selectedLabelId,
    selectedMailbox?.shareIncludesStarred,
  ])
  const inboxProbe = useInfiniteQuery({
    ...mailMessagesQuery(activeMailboxId, "folder", "Inbox", "", "", messagePageSize),
    enabled:
      !!activeMailboxId &&
      canReadMail &&
      !isPlainInboxView &&
      (!restrictedSharedMailbox || !!folders.data?.items.some((item) => item.name === "Inbox")),
    refetchInterval: mailRefreshInterval,
    refetchIntervalInBackground: true,
  })
  const messages = useInfiniteQuery({
    ...mailMessagesQuery(
      activeMailboxId,
      mailView,
      folder,
      selectedLabelId,
      query,
      messagePageSize
    ),
    enabled:
      !!activeMailboxId &&
      canReadMail &&
      sharedSelectionReady &&
      mailView !== "scheduled" &&
      mailView !== "sendQueue" &&
      mailView !== "external" &&
      (mailView !== "label" || !!selectedLabelId),
  })
  const externalMessages = useInfiniteQuery({
    retry: retryMailRead,
    queryKey: [
      "external-messages",
      selectedExternalAccountId,
      externalFolder,
      query,
      messagePageSize,
    ],
    queryFn: ({ pageParam }) =>
      api.externalMessages(
        selectedExternalAccountId,
        externalFolder,
        typeof pageParam === "string" ? pageParam : "",
        query,
        messagePageSize
      ),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor || undefined,
    enabled:
      !!selectedExternalAccountId && canReadMail && mailView === "external" && externalImapEnabled,
  })
  const currentMessages = mailView === "external" ? externalMessages : messages
  const loadQueueBadges =
    !currentMessages.isPending || mailView === "scheduled" || mailView === "sendQueue"
  const scheduledSends = useQuery({
    queryKey: ["scheduled-sends", activeMailboxId],
    queryFn: () => api.scheduledSends(activeMailboxId),
    enabled: !!activeMailboxId && canScheduleSelectedMailbox && loadQueueBadges,
    retry: retryMailRead,
    refetchInterval: mailView === "scheduled" ? 30000 : false,
  })
  const sendQueueState = useSendQueueState(
    activeMailboxId,
    !!activeMailboxId && canViewSendQueue && loadQueueBadges
  )
  const sendQueue = useQuery({
    queryKey: [
      "send-queue",
      activeMailboxId,
      sendQueueStatus,
      sendQueueMessageId,
      sendQueueRecipient,
      sendQueueFrom,
      sendQueueTo,
    ],
    queryFn: () =>
      api.sendQueue({
        mailboxId: activeMailboxId,
        status: sendQueueStatus,
        messageId: sendQueueMessageId.trim(),
        recipient: sendQueueRecipient.trim(),
        from: datetimeLocalToISO(sendQueueFrom),
        to: datetimeLocalToISO(sendQueueTo),
      }),
    enabled: !!activeMailboxId && canViewSendQueue && loadQueueBadges,
    retry: retryMailRead,
    refetchInterval: mailView === "sendQueue" ? 15000 : false,
  })
  React.useEffect(() => {
    setMessagePageIndex(0)
    setCompactSelectedIds([])
    setSelectionMode(false)
  }, [
    activeMailboxId,
    externalFolder,
    folder,
    mailFilter,
    mailView,
    messagePageSize,
    query,
    selectedExternalAccountId,
    selectedLabelId,
  ])
  const detail = useQuery({
    queryKey: ["message", selectedId, mailView, selectedExternalAccountId],
    queryFn: () =>
      mailView === "external"
        ? api.externalMessage(selectedExternalAccountId, selectedId!)
        : api.message(selectedId!, { markRead: false }),
    enabled:
      !!selectedId &&
      canReadMail &&
      (mailView !== "external" || (!!selectedExternalAccountId && externalImapEnabled)),
  })
  const thread = useQuery({
    queryKey: ["message-thread", selectedId],
    queryFn: () => api.messageThread(selectedId!),
    enabled: !!selectedId && mailView !== "external" && !!detail.data?.threadId,
  })
  const notificationItems = isPlainInboxView
    ? messages.data?.pages[0]?.items
    : inboxProbe.data?.pages[0]?.items
  const autoRefreshing = Boolean(
    publicSettings.data?.mailAutoRefresh && (listAutoRefreshing || inboxProbe.isRefetching)
  )
  function updateCachedMessage(id: string, patch: Partial<MailMessage>) {
    qc.setQueryData(["message", id], (current: MailMessage | undefined) =>
      current ? { ...current, ...patch } : current
    )
    qc.setQueriesData(
      { queryKey: ["messages"] },
      (current: InfiniteData<MailListResponse> | undefined) => {
        if (!current?.pages) return current
        return {
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            items: (page.items || []).map((message) =>
              message.id === id ? { ...message, ...patch } : message
            ),
          })),
        }
      }
    )
    qc.setQueriesData(
      { queryKey: ["external-messages"] },
      (current: InfiniteData<MailListResponse> | undefined) => {
        if (!current?.pages) return current
        return {
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            items: (page.items || []).map((message) =>
              message.id === id ? { ...message, ...patch } : message
            ),
          })),
        }
      }
    )
  }
  const star = useMutation({
    mutationFn: ({ id, starred }: { id: string; starred: boolean }) => api.star(id, starred),
    onMutate: ({ id, starred }) => updateCachedMessage(id, { isStarred: starred }),
    onSuccess: async (_, variables) => {
      await qc.invalidateQueries({ queryKey: ["messages"] })
      await qc.invalidateQueries({ queryKey: ["message", variables.id] })
      await qc.invalidateQueries({ queryKey: ["mail-stats"] })
      await qc.invalidateQueries({ queryKey: ["labels"] })
    },
    onError: (error) => toast({ title: "操作失败", description: errorMessage(error) }),
  })
  const markRead = useMutation({
    mutationFn: ({ id, read }: { id: string; read: boolean }) => api.markRead(id, read),
    onMutate: ({ id, read }) => updateCachedMessage(id, { isRead: read }),
    onSuccess: async (_, variables) => {
      await qc.invalidateQueries({ queryKey: ["messages"] })
      await qc.invalidateQueries({ queryKey: ["message", variables.id] })
      await qc.invalidateQueries({ queryKey: ["folders"] })
      await qc.invalidateQueries({ queryKey: ["mail-stats"] })
    },
    onError: (error) => toast({ title: "操作失败", description: errorMessage(error) }),
  })
  const markExternalRead = useMutation({
    mutationFn: ({ id, remoteId, read }: { id: string; remoteId: string; read: boolean }) =>
      externalMessagesStoredLocally
        ? api.markRead(remoteId, read)
        : api.markExternalRead(id, remoteId, read),
    onMutate: ({ remoteId, read }) => updateCachedMessage(remoteId, { isRead: read }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["external-messages"] })
      await qc.invalidateQueries({ queryKey: ["message"] })
      await qc.invalidateQueries({ queryKey: ["mail-external-folders"] })
      await qc.invalidateQueries({ queryKey: ["folders"] })
      await qc.invalidateQueries({ queryKey: ["mail-stats"] })
    },
    onError: (error) => toast({ title: "操作失败", description: errorMessage(error) }),
  })
  const addLabel = useMutation({
    mutationFn: ({ id, label }: { id: string; label: MailLabel }) =>
      api.addLabel(id, { name: label.name, color: label.color }),
    onMutate: async ({ id, label }) => {
      await qc.cancelQueries({ queryKey: ["messages"] })
      if (selectedId) await qc.cancelQueries({ queryKey: ["message", selectedId] })
      const prevMessage = selectedId
        ? qc.getQueryData<MailMessage>(["message", selectedId])
        : undefined
      if (selectedId)
        qc.setQueryData<MailMessage>(["message", selectedId], (current) =>
          current ? { ...current, labels: [...(current.labels || []), label] } : current
        )
      qc.setQueriesData<InfiniteData<MailListResponse>>({ queryKey: ["messages"] }, (current) =>
        current
          ? {
              ...current,
              pages: current.pages.map((page) => ({
                ...page,
                items: (page.items || []).map((m) =>
                  m.id === id ? { ...m, labels: [...(m.labels || []), label] } : m
                ),
              })),
            }
          : current
      )
      return { prevMessage }
    },
    onError: (_error, _vars, context) => {
      if (selectedId && context?.prevMessage)
        qc.setQueryData(["message", selectedId], context.prevMessage)
      qc.invalidateQueries({ queryKey: ["messages"] })
      toast({ title: "添加标签失败" })
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["messages"] })
      qc.invalidateQueries({ queryKey: ["labels"] })
    },
  })
  const removeLabel = useMutation({
    mutationFn: ({ id, labelId }: { id: string; labelId: string }) => api.removeLabel(id, labelId),
    onMutate: async ({ id, labelId }) => {
      await qc.cancelQueries({ queryKey: ["messages"] })
      if (selectedId) await qc.cancelQueries({ queryKey: ["message", selectedId] })
      const prevMessage = selectedId
        ? qc.getQueryData<MailMessage>(["message", selectedId])
        : undefined
      if (selectedId)
        qc.setQueryData<MailMessage>(["message", selectedId], (current) =>
          current
            ? { ...current, labels: (current.labels || []).filter((l) => l.id !== labelId) }
            : current
        )
      qc.setQueriesData<InfiniteData<MailListResponse>>({ queryKey: ["messages"] }, (current) =>
        current
          ? {
              ...current,
              pages: current.pages.map((page) => ({
                ...page,
                items: (page.items || []).map((m) =>
                  m.id === id
                    ? { ...m, labels: (m.labels || []).filter((l) => l.id !== labelId) }
                    : m
                ),
              })),
            }
          : current
      )
      return { prevMessage }
    },
    onError: (_error, _vars, context) => {
      if (selectedId && context?.prevMessage)
        qc.setQueryData(["message", selectedId], context.prevMessage)
      qc.invalidateQueries({ queryKey: ["messages"] })
      toast({ title: "移除标签失败" })
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["messages"] })
      qc.invalidateQueries({ queryKey: ["labels"] })
    },
  })
  const createLabel = useMutation({
    mutationFn: (name: string) => api.createLabel({ mailboxId: activeMailboxId, name }),
    onMutate: async (name) => {
      await qc.cancelQueries({ queryKey: ["labels"] })
      const prevLabels = qc.getQueryData<ListResponse<MailLabel>>(["labels", activeMailboxId])
      const tempLabel: MailLabel = { id: `temp-${Date.now()}`, name, color: "" }
      qc.setQueryData<ListResponse<MailLabel>>(["labels", activeMailboxId], (current) =>
        current
          ? { ...current, items: [...(current.items || []), tempLabel] }
          : { items: [tempLabel] }
      )
      return { prevLabels }
    },
    onError: (_error, _name, context) => {
      if (context?.prevLabels) qc.setQueryData(["labels", activeMailboxId], context.prevLabels)
      toast({ title: "创建标签失败" })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["labels"] }),
  })
  const deleteLabel = useMutation({
    mutationFn: (id: string) => api.deleteLabel(id, activeMailboxId),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["labels"] })
      await qc.cancelQueries({ queryKey: ["messages"] })
      if (selectedId) await qc.cancelQueries({ queryKey: ["message", selectedId] })
      const prevLabels = qc.getQueryData<ListResponse<MailLabel>>(["labels", activeMailboxId])
      const prevMessage = selectedId
        ? qc.getQueryData<MailMessage>(["message", selectedId])
        : undefined
      qc.setQueryData<ListResponse<MailLabel>>(["labels", activeMailboxId], (current) =>
        current ? { ...current, items: (current.items || []).filter((l) => l.id !== id) } : current
      )
      if (selectedId)
        qc.setQueryData<MailMessage>(["message", selectedId], (current) =>
          current
            ? { ...current, labels: (current.labels || []).filter((l) => l.id !== id) }
            : current
        )
      qc.setQueriesData<InfiniteData<MailListResponse>>({ queryKey: ["messages"] }, (current) =>
        current
          ? {
              ...current,
              pages: current.pages.map((page) => ({
                ...page,
                items: (page.items || []).map((m) => ({
                  ...m,
                  labels: (m.labels || []).filter((l) => l.id !== id),
                })),
              })),
            }
          : current
      )
      return { prevLabels, prevMessage }
    },
    onSuccess: (_data, id) => {
      if (mailView === "label" && selectedLabelId === id) {
        setMailView("folder")
        setFolder("Inbox")
        setSelectedLabelId("")
        setSelectedId(null)
      }
    },
    onError: (_error, _id, context) => {
      if (context?.prevLabels) qc.setQueryData(["labels", activeMailboxId], context.prevLabels)
      if (selectedId && context?.prevMessage)
        qc.setQueryData(["message", selectedId], context.prevMessage)
      qc.invalidateQueries({ queryKey: ["messages"] })
      toast({ title: "删除标签失败" })
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["labels"] })
      qc.invalidateQueries({ queryKey: ["messages"] })
    },
  })
  const del = useMutation({
    mutationFn: (id: string) => api.delete(id),
    onSuccess: async () => {
      setSelectedId(null)
      setPendingConfirm(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["messages"] }),
        qc.invalidateQueries({ queryKey: ["folders"] }),
        qc.invalidateQueries({ queryKey: ["mail-stats"] }),
        qc.invalidateQueries({ queryKey: ["labels"] }),
      ])
      toast({ title: "已删除" })
    },
    onError: (error) => toast({ title: "删除失败", description: errorMessage(error) }),
  })
  const move = useMutation({
    mutationFn: ({ id, folder }: { id: string; folder: string }) => api.move(id, folder),
    onSuccess: async () => {
      setSelectedId(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["messages"] }),
        qc.invalidateQueries({ queryKey: ["folders"] }),
        qc.invalidateQueries({ queryKey: ["mail-stats"] }),
        qc.invalidateQueries({ queryKey: ["labels"] }),
      ])
      toast({ title: "已移动" })
    },
  })
  const cancelScheduledSend = useMutation({
    mutationFn: (item: ScheduledSend) => api.cancelScheduledSend(item.id),
    onMutate: (item) => setCancelingScheduledId(item.id),
    onSuccess: async (_, item) => {
      await qc.invalidateQueries({ queryKey: ["scheduled-sends"] })
      toast({ title: item.status === "failed" ? "已移除失败记录" : "已取消定时发送" })
    },
    onError: (error) =>
      toast({
        title: "操作失败",
        description: errorMessage(error),
      }),
    onSettled: () => setCancelingScheduledId(""),
  })
  const createFolder = useMutation({
    mutationFn: (name: string) => api.createFolder({ mailboxId: activeMailboxId, name }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["folders"] })
      setFolderDialogOpen(false)
      openFolder(created.name)
      toast({ title: "文件夹已创建" })
    },
    onError: (error) =>
      toast({
        title: "创建文件夹失败",
        description: errorMessage(error),
      }),
  })
  const deleteFolder = useMutation({
    mutationFn: (item: Extract<MailMenuItem, { type: "folder" }>) =>
      api.deleteFolder(item.folderId, activeMailboxId),
    onSuccess: async (result, item) => {
      setPendingConfirm(null)
      if (mailView === "folder" && folder === item.folderName) {
        setFolder("Inbox")
        setSelectedId(null)
      }
      await refreshMailData()
      toast({
        title: "文件夹已删除",
        description:
          result.moved > 0 ? uiMessage("已将 {0} 封邮件移回收件箱", [result.moved]) : undefined,
      })
    },
    onError: (error) =>
      toast({
        title: "删除文件夹失败",
        description: errorMessage(error),
      }),
  })
  const retrySendQueue = useMutation({
    mutationFn: (item: SendQueueItem) => api.retrySendQueue(item.id),
    onMutate: (item) => setSendQueuePendingId(item.id),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["send-queue"] }),
        qc.invalidateQueries({ queryKey: ["send-queue-audit"] }),
      ])
      toast({ title: "已重新加入发送队列" })
    },
    onError: (error) =>
      toast({
        title: "重试失败",
        description: errorMessage(error),
      }),
    onSettled: () => setSendQueuePendingId(""),
  })
  const cancelSendQueue = useMutation({
    mutationFn: (item: SendQueueItem) => api.cancelSendQueue(item.id),
    onMutate: (item) => setSendQueuePendingId(item.id),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["send-queue"] }),
        qc.invalidateQueries({ queryKey: ["send-queue-audit"] }),
      ])
      toast({ title: "已取消发送任务" })
    },
    onError: (error) =>
      toast({
        title: "取消失败",
        description: errorMessage(error),
      }),
    onSettled: () => setSendQueuePendingId(""),
  })
  const markAllRead = useMutation({
    mutationFn: async (items: MailMessage[]) => {
      const unread = items.filter((message) => !message.isRead)
      await runWithConcurrency(unread, 4, (message) => api.markRead(message.id, true))
      return unread.length
    },
    onSuccess: async (count) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["messages"] }),
        qc.invalidateQueries({ queryKey: ["folders"] }),
        qc.invalidateQueries({ queryKey: ["mail-stats"] }),
        qc.invalidateQueries({ queryKey: ["labels"] }),
      ])
      toast({
        title: count > 0 ? uiMessage("已标记 {0} 封邮件为已读", [count]) : "当前没有未读邮件",
      })
    },
    onError: (error) => toast({ title: "操作失败", description: errorMessage(error) }),
  })

  React.useEffect(() => {
    if (!mailboxList.isSuccess) return
    const items = mailboxList.data?.items || []
    if (items.length === 0) {
      if (selectedMailboxId) {
        setSelectedMailboxId("")
        setSelectedId(null)
      }
      localStorage.removeItem("lanqin:selected-mailbox")
      return
    }
    if (!selectedMailboxId || !items.some((item) => item.id === selectedMailboxId)) {
      setSelectedMailboxId(items[0].id)
    }
  }, [mailboxList.isSuccess, mailboxList.data?.items, selectedMailboxId])

  React.useEffect(() => {
    if (selectedMailboxId) localStorage.setItem("lanqin:selected-mailbox", selectedMailboxId)
    else localStorage.removeItem("lanqin:selected-mailbox")
  }, [selectedMailboxId])

  React.useEffect(() => {
    setSelectedId(null)
    setMailFilter("all")
  }, [mailView])

  React.useEffect(() => {
    if (!deepLinkMailboxId || !deepLinkMessageId || !mailboxList.isSuccess) return
    const target = mailboxList.data?.items.find((item) => item.id === deepLinkMailboxId)
    if (!target) {
      toast({ title: "无法打开邮件", description: "邮件链接无效或当前账号无权访问" })
      const next = new URLSearchParams(urlParams)
      next.delete("mailboxId")
      next.delete("messageId")
      setURLParams(next, { replace: true })
      return
    }
    if (selectedMailboxId !== target.id) {
      setSelectedMailboxId(target.id)
      return
    }
    if (mailView !== "folder" || folder !== "Inbox") {
      setSelectedExternalAccountId("")
      setSelectedLabelId("")
      setMailView("folder")
      setFolder("Inbox")
      setMailFilter("all")
      return
    }
    setSelectedId(deepLinkMessageId)
    const next = new URLSearchParams(urlParams)
    next.delete("mailboxId")
    next.delete("messageId")
    setURLParams(next, { replace: true })
  }, [
    deepLinkMailboxId,
    deepLinkMessageId,
    folder,
    mailView,
    mailboxList.data?.items,
    mailboxList.isSuccess,
    selectedMailboxId,
    setURLParams,
    toast,
    urlParams,
  ])

  React.useEffect(() => {
    setCompactSelectedIds([])
    setSelectionMode(false)
  }, [selectedMailboxId, mailView, folder, selectedLabelId, query, displayMode])

  React.useEffect(() => {
    applyTheme(darkMode, themeMountedRef.current)
    themeMountedRef.current = true
  }, [darkMode])

  React.useEffect(() => {
    const unlock = () => {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioContextCtor && !mailAudioContextRef.current) {
        const ctx = new AudioContextCtor()
        mailAudioContextRef.current = ctx
        if (ctx.state === "suspended") void ctx.resume()
      }
    }
    window.addEventListener("pointerdown", unlock, { once: true })
    window.addEventListener("keydown", unlock, { once: true })
    return () => {
      window.removeEventListener("pointerdown", unlock)
      window.removeEventListener("keydown", unlock)
    }
  }, [])

  React.useEffect(() => {
    if (!activeMailboxId || !notificationItems) return
    const items = notificationItems
    const latest = items[0]
    const nextState = { latestId: latest?.id || "", latestReceivedAt: latest?.receivedAt || "" }
    const prevState = mailNotifyStateRef.current[activeMailboxId]
    if (!prevState) {
      mailNotifyStateRef.current[activeMailboxId] = nextState
      return
    }
    if (nextState.latestReceivedAt < prevState.latestReceivedAt) return
    const newMessages = items.filter(
      (item) => item.receivedAt > prevState.latestReceivedAt && item.id !== prevState.latestId
    )
    mailNotifyStateRef.current[activeMailboxId] = nextState
    if (newMessages.length === 0) return

    void qc.invalidateQueries({ queryKey: ["folders"] })
    void qc.invalidateQueries({ queryKey: ["mail-stats"] })
    void qc.invalidateQueries({ queryKey: ["labels"] })

    const first = newMessages[0]
    const firstSender = senderDisplayName(first)
    const title =
      newMessages.length > 1
        ? uiMessage("收到 {0} 封新邮件", [newMessages.length])
        : uiMessage("新邮件：{0}", [first.subject || uiMessage("(无主题)")])
    const description =
      newMessages.length > 1
        ? uiMessage("{0} 等发来新邮件", [firstSender])
        : uiMessage("{0}", [`${firstSender}${first.snippet ? ` · ${first.snippet}` : ""}`])
    const openFirstMessage = () => {
      setMailView("folder")
      setFolder("Inbox")
      setSelectedId(first.id)
    }
    toast({
      title,
      description,
      onClick: openFirstMessage,
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          openFirstMessage()
        }
      },
      role: "button",
      tabIndex: 0,
    })
    playIncomingMailSound(mailAudioContextRef)
    if (desktopNotificationsEnabled()) {
      const notification = new Notification(uiText(title), {
        body: uiText(description),
        tag: `lanqin-mail-${activeMailboxId}`,
      })
      notification.onclick = () => {
        window.focus()
        openFirstMessage()
        notification.close()
      }
    }
  }, [activeMailboxId, notificationItems, qc, toast])

  React.useEffect(() => {
    const events = new EventSource("/api/events", { withCredentials: true })
    events.addEventListener("sync", () => {
      qc.invalidateQueries({ queryKey: ["send-queue-state"] })
      qc.invalidateQueries({ queryKey: ["send-queue"] })
      qc.invalidateQueries({ queryKey: ["folders"] })
      qc.invalidateQueries({ queryKey: ["mail-stats"] })
      qc.invalidateQueries({ queryKey: ["labels"] })
      qc.invalidateQueries({ queryKey: ["messages", activeMailboxId, "folder", "Inbox"] })
    })
    return () => events.close()
  }, [qc, activeMailboxId])

  React.useEffect(() => {
    if (
      !mailRefreshInterval ||
      !activeMailboxId ||
      !canReadMail ||
      mailView === "scheduled" ||
      mailView === "sendQueue"
    )
      return
    if (mailView === "label" && !selectedLabelId) return
    if (mailView === "external" && (!externalImapEnabled || !selectedExternalAccountId)) return

    let stopped = false
    let inFlight = false
    const controller = new AbortController()
    const probeFirstPage = async () => {
      if (inFlight) return
      inFlight = true
      setListAutoRefreshing(true)
      try {
        const queryKey =
          mailView === "external"
            ? [
                "external-messages",
                selectedExternalAccountId,
                externalFolder,
                query,
                messagePageSize,
              ]
            : [
                "messages",
                activeMailboxId,
                mailView,
                folder,
                selectedLabelId,
                query,
                messagePageSize,
              ]
        await refreshMailFirstPage(
          qc,
          queryKey,
          () =>
            mailView === "external"
              ? api.externalMessages(
                  selectedExternalAccountId,
                  externalFolder,
                  "",
                  query,
                  messagePageSize,
                  controller.signal
                )
              : mailView === "starred"
                ? api.starredMessages(
                    query,
                    "",
                    activeMailboxId,
                    messagePageSize,
                    controller.signal
                  )
                : mailView === "label"
                  ? api.labelMessages(
                      selectedLabelId,
                      query,
                      "",
                      activeMailboxId,
                      messagePageSize,
                      controller.signal
                    )
                  : api.messages(
                      folder,
                      query,
                      "",
                      activeMailboxId,
                      messagePageSize,
                      controller.signal
                    ),
          controller.signal
        )
      } catch {
        // A transient probe failure should not replace the currently displayed mailbox data.
      } finally {
        inFlight = false
        if (!stopped) {
          setLastAutoRefreshAt(new Date())
          window.setTimeout(() => {
            if (!stopped) setListAutoRefreshing(false)
          }, 600)
        }
      }
    }
    const timer = window.setInterval(() => void probeFirstPage(), mailRefreshInterval)
    return () => {
      stopped = true
      controller.abort()
      window.clearInterval(timer)
      setListAutoRefreshing(false)
    }
  }, [
    activeMailboxId,
    canReadMail,
    externalFolder,
    externalImapEnabled,
    folder,
    mailRefreshInterval,
    mailView,
    messagePageSize,
    qc,
    query,
    selectedExternalAccountId,
    selectedLabelId,
  ])

  React.useEffect(() => {
    if (publicSettings.data?.mailAutoRefresh && inboxProbe.dataUpdatedAt > 0 && !isPlainInboxView) {
      setLastAutoRefreshAt(new Date(inboxProbe.dataUpdatedAt))
    }
  }, [inboxProbe.dataUpdatedAt, isPlainInboxView, publicSettings.data?.mailAutoRefresh])

  const selected = detail.data
  const messagePages =
    (mailView === "external" ? externalMessages.data?.pages : messages.data?.pages) || []
  const currentMessagePage = messagePages[messagePageIndex] || messagePages[0]
  const allMessages = currentMessagePage?.items || []
  const messageTotalCount = currentMessagePage?.totalCount
  React.useEffect(() => {
    if (
      messagePageIndex > 0 &&
      currentMessagePage &&
      (currentMessagePage.items?.length || 0) === 0
    ) {
      setMessagePageIndex((page) => Math.max(0, page - 1))
    }
  }, [currentMessagePage, messagePageIndex])
  const visibleMessages = allMessages.filter((message) => {
    if (mailFilter === "unread") return !message.isRead
    if (mailFilter === "starred") return message.isStarred
    if (mailFilter === "attachments") return message.hasAttachments
    return true
  })
  const unreadCount = allMessages.filter((message) => !message.isRead).length
  const starredCount =
    mailStats.data?.starredMessages ?? (mailView === "starred" ? allMessages.length : 0)
  const scheduledItems = scheduledSends.data?.items || []
  const scheduledDraftIds = new Set(
    scheduledItems
      .map((item) => item.draftId)
      .filter((draftId): draftId is string => Boolean(draftId))
  )
  const scheduledCount = scheduledItems.length
  const scheduledQuery = query.trim().toLowerCase()
  const visibleScheduledItems = scheduledQuery
    ? scheduledItems.filter((item) =>
        [item.subject, item.snippet, ...(item.to || [])]
          .join(" ")
          .toLowerCase()
          .includes(scheduledQuery)
      )
    : scheduledItems
  const sendQueueItems = sendQueue.data?.items || []
  const sendQueueCount = (sendQueueState.data?.queued || 0) + (sendQueueState.data?.failed || 0)
  React.useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["send-queue", activeMailboxId] })
  }, [
    sendQueueState.data?.queued,
    sendQueueState.data?.sending,
    sendQueueState.data?.failed,
    activeMailboxId,
    qc,
  ])
  const visibleSendQueueItems = sendQueueItems
  const includeStarredView =
    selectedMailboxOwned ||
    selectedMailbox?.shareScope === "all" ||
    !!selectedMailbox?.shareIncludesStarred
  const personalFolderOrder = useMailFolderOrder(user?.id || "")
  const defaultMailMenuItems = buildMailMenuItems(
    folders.data?.items || [],
    starredCount,
    includeStarredView,
    selectedMailbox?.access === "read" && selectedMailbox.shareScope === "custom",
    canScheduleSelectedMailbox ? scheduledCount : 0,
    canScheduleSelectedMailbox,
    canViewSendQueue ? sendQueueCount : 0,
    canViewSendQueue
  )
  const mailMenuItems = applyMailFolderOrder(
    defaultMailMenuItems,
    personalFolderOrder.order,
    sidebarOrderKey
  )
  const externalAccountItems = externalImapEnabled ? externalMailAccounts.data?.items || [] : []
  const externalFolderItems = externalImapEnabled ? externalFolders.data?.items || [] : []
  const labelItems = labels.data?.items || []
  const selectedLabel = labelItems.find((item) => item.id === selectedLabelId)
  const viewTitle =
    mailView === "external"
      ? `${selectedExternalAccount?.name || uiText("外部邮箱")} · ${folderLabels[externalFolder] ? uiText(folderLabels[externalFolder]) : externalFolder}`
      : mailView === "sendQueue"
        ? uiText("发送队列")
        : mailView === "scheduled"
          ? uiText("待发送")
          : mailView === "starred"
            ? uiText("星标邮件")
            : mailView === "label"
              ? selectedLabel?.name || uiText("标签")
              : folderLabels[folder]
                ? uiText(folderLabels[folder])
                : folder
  const emptyMessage = getEmptyMessage(
    mailView,
    mailView === "external" ? externalFolder : folder,
    allMessages.length
  )
  const visibleMessageIds = visibleMessages.map((message) => message.id)
  const selectedCountOnPage = compactSelectedIds.filter((id) =>
    visibleMessageIds.includes(id)
  ).length
  const compactAllSelected =
    visibleMessageIds.length > 0 && selectedCountOnPage === visibleMessageIds.length
  const compactSomeSelected = selectedCountOnPage > 0 && !compactAllSelected
  const hasPreviousMessagePage = messagePageIndex > 0
  const hasNextMessagePage =
    !!messagePages[messagePageIndex + 1] || !!currentMessagePage?.nextCursor
  const messagePageLoading =
    mailView === "external" ? externalMessages.isFetchingNextPage : messages.isFetchingNextPage
  function toggleSelectionMode() {
    setSelectionMode((current) => !current)
    setCompactSelectedIds([])
  }
  function toggleCompactSelectAll(checked: boolean) {
    setCompactSelectedIds(checked ? visibleMessageIds : [])
  }
  function toggleCompactSelect(messageId: string, checked: boolean) {
    setCompactSelectedIds((ids) =>
      checked ? Array.from(new Set([...ids, messageId])) : ids.filter((id) => id !== messageId)
    )
  }
  function setMailPageSize(size: MailPageSize) {
    localStorage.setItem(MAIL_PAGE_SIZE_KEY, String(size))
    setMessagePageSize(size)
    setMessagePageIndex(0)
    setCompactSelectedIds([])
  }
  function previousMessagePage() {
    if (!hasPreviousMessagePage) return
    setMessagePageIndex((page) => Math.max(0, page - 1))
    setCompactSelectedIds([])
  }
  async function nextMessagePage() {
    if (!hasNextMessagePage || messagePageLoading) return
    const nextIndex = messagePageIndex + 1
    if (messagePages[nextIndex]) {
      setMessagePageIndex(nextIndex)
      setCompactSelectedIds([])
      return
    }
    const result =
      mailView === "external"
        ? await externalMessages.fetchNextPage()
        : await messages.fetchNextPage()
    if (result.data?.pages[nextIndex]) {
      setMessagePageIndex(nextIndex)
      setCompactSelectedIds([])
    }
  }
  async function refreshMailData() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["messages"] }),
      qc.invalidateQueries({ queryKey: ["external-messages"] }),
      qc.invalidateQueries({ queryKey: ["mail-external-folders"] }),
      qc.invalidateQueries({ queryKey: ["mail-external-accounts"] }),
      qc.invalidateQueries({ queryKey: ["folders"] }),
      qc.invalidateQueries({ queryKey: ["mail-stats"] }),
      qc.invalidateQueries({ queryKey: ["labels"] }),
      qc.invalidateQueries({ queryKey: ["scheduled-sends"] }),
      qc.invalidateQueries({ queryKey: ["send-queue"] }),
    ])
  }
  async function runBulkAction(action: BulkAction) {
    if (!canOrganizeSelectedMailbox) return
    const selectedMessages = visibleMessages.filter((message) =>
      compactSelectedIds.includes(message.id)
    )
    if (!mailBulkActions(selectedMessages, mailView === "starred").includes(action)) return
    const ids = compactSelectedIds.filter((id) => visibleMessageIds.includes(id))
    if (ids.length === 0) return
    if (action === "delete") {
      setPendingConfirm({
        title: "删除所选邮件？",
        description: uiMessage("将删除当前选中的 {0} 封邮件，此操作无法从邮件列表中恢复。", [
          ids.length,
        ]),
        confirmText: "删除邮件",
        onConfirm: () => runConfirmedBulkAction("delete", ids),
      })
      return
    }
    await runConfirmedBulkAction(action, ids)
  }
  async function runConfirmedBulkAction(action: BulkAction, ids: string[]) {
    setBulkPending(true)
    try {
      if (action === "read" || action === "unread") {
        const read = action === "read"
        await runWithConcurrency(ids, 4, (id) => api.markRead(id, read))
      } else if (action === "star" || action === "unstar") {
        const starred = action === "star"
        await runWithConcurrency(ids, 4, (id) => api.star(id, starred))
      } else if (action === "delete") {
        await runWithConcurrency(ids, 4, (id) => api.delete(id))
      } else {
        const target =
          action === "unarchive"
            ? "Inbox"
            : action === "archive"
              ? "Archive"
              : action === "trash"
                ? "Trash"
                : "Spam"
        await runWithConcurrency(ids, 4, (id) => api.move(id, target))
      }
      if (selectedId && ids.includes(selectedId)) setSelectedId(null)
      setCompactSelectedIds([])
      setPendingConfirm(null)
      setSelectionMode(false)
      await refreshMailData()
      toast({ title: uiMessage("已处理 {0} 封邮件", [ids.length]) })
    } catch (error) {
      toast({
        title: "批量操作失败",
        description: errorMessage(error),
      })
    } finally {
      setBulkPending(false)
    }
  }
  function confirmDeleteMessage(message: MailMessage) {
    setPendingConfirm({
      title: "删除这封邮件？",
      description: uiMessage("邮件“{0}”将被删除。", [message.subject || uiMessage("无主题")]),
      confirmText: "删除邮件",
      onConfirm: () => del.mutate(message.id),
    })
  }
  function openCompose(draft?: ComposeDraft) {
    if (draft?.isDraft && !canManageSelectedDrafts) return
    if (!draft?.isDraft && !canSendSelectedMailbox) return
    setComposeDraft(draft || { key: `new-${Date.now()}` })
    setComposeOpen(true)
  }
  function openReply(message: MailMessage) {
    if (!canSendSelectedMailbox) return
    openCompose({
      key: `reply-${message.id}-${Date.now()}`,
      to: message.from,
      subject: withPrefix(message.subject, "Re:"),
      ...quoteMessage(message),
    })
  }
  function openForward(message: MailMessage) {
    if (!canSendSelectedMailbox) return
    openCompose({
      key: `forward-${message.id}-${Date.now()}`,
      subject: withPrefix(message.subject, "Fwd:"),
      ...quoteMessage(message),
    })
  }
  async function openDraft(message: MailMessage) {
    if (!canManageSelectedDrafts) return
    if (scheduledDraftIds.has(message.id)) {
      toast({ title: "这封草稿已在待发送队列中", description: "请先取消定时发送，再继续编辑。" })
      openScheduled()
      return
    }
    try {
      const detail = await api.message(message.id, { markRead: false })
      openCompose({
        key: `draft-${detail.id}-${Date.now()}`,
        id: detail.id,
        mailboxId: detail.mailboxId,
        to: detail.to.join(", "),
        cc: detail.cc.join(", "),
        bcc: (detail.bcc || []).join(", "),
        subject: detail.subject === "(无主题)" ? "" : detail.subject,
        text: detail.bodyText || "",
        html: detail.bodyHtml || "",
        files: await attachmentFilesFromMessage(detail),
        isDraft: true,
      })
      setSelectedId(null)
    } catch (error) {
      toast({
        title: "打开草稿失败",
        description: errorMessage(error),
      })
    }
  }
  function switchMailbox(mailboxId: string) {
    setSelectedMailboxId(mailboxId)
    setSelectedExternalAccountId("")
    setFolder("Inbox")
    setMailView("folder")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openFolder(nextFolder: string) {
    setSelectedExternalAccountId("")
    setFolder(nextFolder)
    setMailView("folder")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openStarred() {
    setSelectedExternalAccountId("")
    setMailView("starred")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openScheduled() {
    setSelectedExternalAccountId("")
    setMailView("scheduled")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openMessageContextMenu(event: React.MouseEvent, message: MailMessage) {
    if (mailView === "external") return
    event.preventDefault()
    event.stopPropagation()
    if (message.folder !== "Drafts") setSelectedId(message.id)
    setMessageContextMenu({ message, x: event.clientX, y: event.clientY })
  }
  function closeMessageContextMenu() {
    setMessageContextMenu(null)
  }
  function openSidebarContextMenu(event: React.MouseEvent, item: MailMenuItem) {
    event.preventDefault()
    event.stopPropagation()
    setSidebarContextMenu({ item, x: event.clientX, y: event.clientY })
  }
  function closeSidebarContextMenu() {
    setSidebarContextMenu(null)
  }
  function activateSidebarItem(item: MailMenuItem) {
    cancelFolderPreload()
    if (item.type === "starred") openStarred()
    else if (item.type === "scheduled") openScheduled()
    else if (item.type === "sendQueue") openSendQueue()
    else openFolder(item.folderName)
  }
  function cancelFolderPreload() {
    if (folderPreloadTimer.current) clearTimeout(folderPreloadTimer.current)
    folderPreloadTimer.current = null
  }
  function preloadSidebarItem(item: MailMenuItem) {
    cancelFolderPreload()
    if (!activeMailboxId || !canReadMail || !sharedSelectionReady || draggingFolderId) return
    if (item.type !== "folder" && item.type !== "starred") return
    folderPreloadTimer.current = setTimeout(
      () =>
        void qc.prefetchInfiniteQuery(
          mailMessagesQuery(
            activeMailboxId,
            item.type === "starred" ? "starred" : "folder",
            item.type === "folder" ? item.folderName : folder,
            "",
            query,
            messagePageSize
          )
        ),
      120
    )
  }
  function openExternalFolder(account: ExternalImapAccount, folderName = "INBOX") {
    setSelectedExternalAccountId(account.id)
    setExpandedExternalAccountIds([account.id])
    setExternalFolder(folderName)
    setMailView("external")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function toggleExternalAccount(account: ExternalImapAccount) {
    if (sidebarCollapsed) {
      openExternalFolder(account, "INBOX")
      return
    }
    const expanded = expandedExternalAccountIds.includes(account.id)
    if (expanded) {
      setExpandedExternalAccountIds((items) => items.filter((id) => id !== account.id))
      return
    }
    setExpandedExternalAccountIds([account.id])
    if (selectedExternalAccountId !== account.id || mailView !== "external") {
      openExternalFolder(account, "INBOX")
    }
  }
  async function reorderCustomFolder(draggedId: string, target: FolderDropTarget) {
    const dragged = mailMenuItems.find((item) => item.key === draggedId)
    if (!dragged || !personalFolderOrder.ready || personalFolderOrder.pending) return
    const nextMenu = mailMenuItems.filter((item) => item.key !== draggedId)
    const index =
      target.edge === "end"
        ? nextMenu.length
        : nextMenu.findIndex((item) => item.key === target.key)
    if (index < 0) return
    nextMenu.splice(index + (target.edge === "after" ? 1 : 0), 0, dragged)
    if (
      !(await personalFolderOrder.save(
        mergeMailFolderOrder(personalFolderOrder.order, nextMenu.map(sidebarOrderKey))
      ))
    ) {
      toast({ title: uiText("排序保存失败，请重试"), variant: "destructive" })
    }
  }
  function moveSidebarFolder(item: MailMenuItem, action: "top" | "up" | "down" | "bottom") {
    if (item.type !== "folder" || !item.custom) return
    const currentIndex = mailMenuItems.findIndex((entry) => entry.key === item.key)
    if (currentIndex < 0) return
    if (action === "top") {
      reorderCustomFolder(item.folderId, {
        key: mailMenuItems[0]?.key || "__end__",
        edge: "before",
      })
      return
    }
    if (action === "bottom") {
      reorderCustomFolder(item.folderId, { key: "__end__", edge: "end" })
      return
    }
    const targetIndex = action === "up" ? currentIndex - 1 : currentIndex + 1
    const target = mailMenuItems[targetIndex]
    if (!target) return
    reorderCustomFolder(item.folderId, {
      key: target.key,
      edge: action === "up" ? "before" : "after",
    })
  }
  function confirmDeleteFolder(item: MailMenuItem) {
    if (item.type !== "folder" || !item.custom) return
    setPendingConfirm({
      title: uiMessage("删除文件夹“{0}”？", [item.label]),
      description: "文件夹内的邮件会移回收件箱，不会被删除。",
      confirmText: "删除文件夹",
      onConfirm: () => deleteFolder.mutate(item),
    })
  }
  function handleFolderDragStart(event: React.DragEvent, item: MailMenuItem) {
    if (sidebarCollapsed || !personalFolderOrder.ready || personalFolderOrder.pending) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData("text/plain", item.key)
    setDraggingFolderId(item.key)
  }
  function handleFolderDragOver(event: React.DragEvent, item: MailMenuItem) {
    if (!draggingFolderId || item.key === draggingFolderId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    const rect = event.currentTarget.getBoundingClientRect()
    setFolderDropTarget({
      key: item.key,
      edge: event.clientY < rect.top + rect.height / 2 ? "before" : "after",
    })
  }
  function handleFolderDrop(event: React.DragEvent, item: MailMenuItem) {
    if (!draggingFolderId) return
    event.preventDefault()
    const draggedId = event.dataTransfer.getData("text/plain") || draggingFolderId
    const rect = event.currentTarget.getBoundingClientRect()
    const edge = event.clientY < rect.top + rect.height / 2 ? "before" : "after"
    setDraggingFolderId("")
    setFolderDropTarget(null)
    reorderCustomFolder(draggedId, { key: item.key, edge })
  }
  function handleFolderDropEnd(event: React.DragEvent) {
    if (!draggingFolderId) return
    event.preventDefault()
    const draggedId = event.dataTransfer.getData("text/plain") || draggingFolderId
    setDraggingFolderId("")
    setFolderDropTarget(null)
    reorderCustomFolder(draggedId, { key: "__end__", edge: "end" })
  }
  function clearFolderDragState() {
    setDraggingFolderId("")
    setFolderDropTarget(null)
  }
  function runMessageContextAction(
    action:
      "open" | "reply" | "forward" | "read" | "star" | "archive" | "trash" | "spam" | "delete",
    message: MailMessage
  ) {
    closeMessageContextMenu()
    if (action === "open") {
      openMessage(message.id)
      return
    }
    if (action === "reply") {
      openReply(message)
      return
    }
    if (action === "forward") {
      openForward(message)
      return
    }
    if (action === "read") {
      if (mailView === "external" && selectedExternalAccountId)
        markExternalRead.mutate({
          id: selectedExternalAccountId,
          remoteId: message.id,
          read: !message.isRead,
        })
      else markRead.mutate({ id: message.id, read: !message.isRead })
      return
    }
    if (action === "star") {
      if (mailView === "external" && !externalMessagesStoredLocally) return
      star.mutate({ id: message.id, starred: !message.isStarred })
      return
    }
    if (action === "archive") {
      if (mailView === "external" && !externalMessagesStoredLocally) return
      move.mutate({ id: message.id, folder: message.folder === "Archive" ? "Inbox" : "Archive" })
      return
    }
    if (action === "trash") {
      if (mailView === "external" && !externalMessagesStoredLocally) return
      move.mutate({ id: message.id, folder: "Trash" })
      return
    }
    if (action === "spam") {
      if (mailView === "external" && !externalMessagesStoredLocally) return
      move.mutate({ id: message.id, folder: "Spam" })
      return
    }
    if (mailView === "external" && !externalMessagesStoredLocally) return
    confirmDeleteMessage(message)
  }
  function openSendQueue() {
    setSelectedExternalAccountId("")
    setMailView("sendQueue")
    setSelectedLabelId("")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openMessageSendTimeline(message: MailMessage) {
    if (!message.sendQueueId) return
    setSendQueueAuditId(message.sendQueueId)
  }
  function openLabel(labelId: string) {
    setSelectedExternalAccountId("")
    setSelectedLabelId(labelId)
    setMailView("label")
    setSelectedId(null)
    setMailFilter("all")
    setMobileSidebarOpen(false)
  }
  function openMessage(messageId: string | null) {
    if (!messageId) {
      setSelectedId(null)
      return
    }
    const message = allMessages.find((item) => item.id === messageId)
    if (mailView !== "external" && message?.folder === "Drafts" && canManageSelectedDrafts) {
      void openDraft(message)
      return
    }
    setSelectedId(messageId)
    if (message && !message.isRead && canOrganizeSelectedMailbox) {
      if (mailView === "external" && selectedExternalAccountId)
        markExternalRead.mutate({ id: selectedExternalAccountId, remoteId: message.id, read: true })
      else markRead.mutate({ id: message.id, read: true })
    }
  }
  async function refreshMail() {
    if (refreshing || autoRefreshing) return
    setRefreshing(true)
    try {
      await Promise.all([
        refreshMailData(),
        new Promise((resolve) => window.setTimeout(resolve, 500)),
      ])
      setLastAutoRefreshAt(new Date())
    } finally {
      setRefreshing(false)
    }
  }
  async function copyCurrentMailbox() {
    if (!selectedMailbox?.address) return
    await navigator.clipboard.writeText(selectedMailbox.address)
    toast({ title: "邮箱地址已复制" })
  }
  function openSettings() {
    navigate("/profile")
  }
  const sidebarContent = (
    <Sidebar collapsible="none" className="h-full w-full border-r bg-sidebar">
      <SidebarHeader className={cn("border-b py-3", sidebarCollapsed ? "px-2" : "px-3")}>
        <AccountHeader
          collapsed={sidebarCollapsed}
          name={me.data?.user.displayName || selectedMailbox?.address || "315Mail"}
          email={me.data?.user.username || me.data?.user.email || selectedMailbox?.address}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode((value) => !value)}

          onSettings={openSettings}
        />
        <div className={cn("mt-2 flex gap-2", sidebarCollapsed && "justify-center")}>
          <MailboxSwitcher
            collapsed={sidebarCollapsed}
            mailboxes={mailboxList.data?.items || []}
            selectedMailbox={selectedMailbox}
            onSelect={switchMailbox}
          />
          {!sidebarCollapsed && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0 rounded-md"
              onClick={copyCurrentMailbox}
              disabled={!selectedMailbox}
            >
              <Copy className="h-4 w-4" />
            </Button>
          )}
        </div>
        {canSendSelectedMailbox && (
          <Button
            className={cn("mt-2 h-10 w-full rounded-md text-sm", sidebarCollapsed && "px-0")}
            size={sidebarCollapsed ? "icon" : "default"}
            onClick={() => openCompose()}
            disabled={!selectedMailbox}
          >
            <PencilLine className="h-4 w-4" />
            {!sidebarCollapsed && <span>{uiText("写邮件")}</span>}
          </Button>
        )}
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          {!sidebarCollapsed && (
            <div className="flex items-center justify-between px-2 py-1.5">
              <SidebarGroupLabel className="m-0 p-0">{uiText("邮件夹")}</SidebarGroupLabel>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  title={uiText("邮件夹排序")}
                  aria-label={uiText("邮件夹排序")}
                  disabled={
                    !activeMailboxId ||
                    !user ||
                    folders.isLoading ||
                    !personalFolderOrder.ready ||
                    personalFolderOrder.pending
                  }
                  onClick={() => setFolderSortOpen(true)}
                >
                  <ArrowUpDown className="h-3.5 w-3.5" />
                </Button>
                {canOrganizeSelectedMailbox && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-5 w-5"
                    onClick={() => setFolderDialogOpen(true)}
                    disabled={!activeMailboxId}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          )}
          {personalFolderOrder.failed && !sidebarCollapsed && (
            <Button variant="ghost" size="sm" onClick={() => void personalFolderOrder.retry()}>
              {uiText("排序加载失败，点击重试")}
            </Button>
          )}
          <SidebarGroupContent>
            <SidebarMenu>
              {mailMenuItems.map((item) => (
                <SidebarMenuItem
                  key={item.key}
                  draggable={
                    !sidebarCollapsed && personalFolderOrder.ready && !personalFolderOrder.pending
                  }
                  onDragStart={(event) => handleFolderDragStart(event, item)}
                  onDragOver={(event) => handleFolderDragOver(event, item)}
                  onDragLeave={() => {
                    if (folderDropTarget?.key === item.key) setFolderDropTarget(null)
                  }}
                  onDrop={(event) => handleFolderDrop(event, item)}
                  onDragEnd={clearFolderDragState}
                  onContextMenu={(event) => openSidebarContextMenu(event, item)}
                >
                  <SidebarMenuButton
                    isActive={
                      item.type === "starred"
                        ? mailView === "starred"
                        : item.type === "scheduled"
                          ? mailView === "scheduled"
                          : item.type === "sendQueue"
                            ? mailView === "sendQueue"
                            : mailView === "folder" && folder === item.folderName
                    }
                    className={cn(
                      sidebarCollapsed && "justify-center px-0",
                      "cursor-default",
                      draggingFolderId === item.key && "opacity-50",
                      folderDropTarget?.key === item.key && "bg-accent/60",
                      folderDropTarget?.key === item.key &&
                        folderDropTarget.edge === "before" &&
                        "border-t-2 border-t-primary",
                      folderDropTarget?.key === item.key &&
                        folderDropTarget.edge === "after" &&
                        "border-b-2 border-b-primary"
                    )}
                    onClick={() => activateSidebarItem(item)}
                    onMouseEnter={() => preloadSidebarItem(item)}
                    onFocus={() => preloadSidebarItem(item)}
                    onMouseLeave={cancelFolderPreload}
                    onBlur={cancelFolderPreload}
                  >
                    {item.icon}
                    {!sidebarCollapsed && (
                      <span>
                        {item.type === "folder" && item.custom ? item.label : uiText(item.label)}
                      </span>
                    )}
                    {!sidebarCollapsed && item.count > 0 && (
                      <Badge variant="secondary" className="ml-auto">
                        {uiText("{0}", [item.count])}
                      </Badge>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
              {!sidebarCollapsed && (
                <div
                  className={cn(
                    "mx-2 h-4 rounded-sm border border-dashed border-transparent",
                    folderDropTarget?.edge === "end" && "border-primary bg-accent/60"
                  )}
                  onDragOver={(event) => {
                    if (!draggingFolderId) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "move"
                    setFolderDropTarget({ key: "__end__", edge: "end" })
                  }}
                  onDragLeave={() => {
                    if (folderDropTarget?.edge === "end") setFolderDropTarget(null)
                  }}
                  onDrop={handleFolderDropEnd}
                />
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {externalAccountItems.length > 0 && (
          <SidebarGroup>
            {!sidebarCollapsed && <SidebarGroupLabel>{uiText("外部邮箱")}</SidebarGroupLabel>}
            <SidebarGroupContent>
              <SidebarMenu>
                {externalAccountItems.map((account) => {
                  const expanded = expandedExternalAccountIds.includes(account.id)
                  return (
                    <React.Fragment key={account.id}>
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          isActive={
                            mailView === "external" && selectedExternalAccountId === account.id
                          }
                          size={sidebarCollapsed ? "default" : "lg"}
                          className={cn(sidebarCollapsed && "justify-center px-0")}
                          title={`${externalAccountLabel(account)}${account.name && account.name !== externalAccountLabel(account) ? ` · ${account.name}` : ""}`}
                          onClick={() => toggleExternalAccount(account)}
                        >
                          <Mail className="h-4 w-4" />
                          {!sidebarCollapsed && (
                            <>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">
                                  {externalAccountLabel(account)}
                                </span>
                                <span className="block truncate text-xs font-normal text-muted-foreground">
                                  {externalAccountSubtitle(account)}
                                </span>
                              </span>
                              <ChevronDown
                                className={cn(
                                  "h-4 w-4 text-muted-foreground transition-transform",
                                  expanded && "rotate-180"
                                )}
                              />
                            </>
                          )}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                      {!sidebarCollapsed &&
                        expanded &&
                        externalFolderItems.map((item) => (
                          <SidebarMenuItem key={`${account.id}-${item.name}`}>
                            <SidebarMenuButton
                              isActive={externalFolder === item.name}
                              className="pl-8"
                              onClick={() => openExternalFolder(account, item.name)}
                            >
                              {folderIcons[item.role.toLowerCase()] || (
                                <Inbox className="h-4 w-4" />
                              )}
                              <span>
                                {folderLabels[item.role] || folderLabels[item.name]
                                  ? uiText(folderLabels[item.role] || folderLabels[item.name])
                                  : item.name}
                              </span>
                              {item.unreadCount > 0 && (
                                <Badge variant="secondary" className="ml-auto">
                                  {uiText("{0}", [item.unreadCount])}
                                </Badge>
                              )}
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        ))}
                    </React.Fragment>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {canReadMail && (
          <SidebarGroup>
            {!sidebarCollapsed && (
              <div className="flex items-center justify-between px-2 py-1.5">
                <SidebarGroupLabel className="m-0 p-0">{uiText("标签")}</SidebarGroupLabel>
                {canManageSelectedLabels && (
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      onClick={() => {
                        setNewLabelEditing(true)
                        setLabelEditMode(true)
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                    {labelItems.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-5 w-5"
                        onClick={() => setLabelEditMode((v) => !v)}
                      >
                        {labelEditMode ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Pencil className="h-3 w-3" />
                        )}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            <SidebarGroupContent>
              <SidebarMenu>
                {canReadMail &&
                  labelItems.map((label) => {
                    const colors = generateLabelColor(label.name)
                    return (
                      <SidebarMenuItem key={label.id}>
                        <SidebarMenuButton
                          isActive={
                            !labelEditMode && mailView === "label" && selectedLabelId === label.id
                          }
                          className={cn(sidebarCollapsed && "justify-center px-0")}
                          onClick={() => {
                            if (!labelEditMode) openLabel(label.id)
                          }}
                        >
                          {sidebarCollapsed ? (
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: colors.backgroundColor }}
                            />
                          ) : (
                            <Badge variant="outline" className="gap-1.5 rounded-md font-normal">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: colors.backgroundColor }}
                              />
                              {label.name}
                            </Badge>
                          )}
                          {!sidebarCollapsed && !labelEditMode && !!label.messageCount && (
                            <span className="ml-auto text-[11px] text-muted-foreground">
                              {uiText("{0}", [label.messageCount])}
                            </span>
                          )}
                          {!sidebarCollapsed && labelEditMode && canManageSelectedLabels && (
                            <Button
                              variant="ghost"
                              size="icon"
                              type="button"
                              className="ml-auto flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                              onClick={(e) => {
                                e.stopPropagation()
                                deleteLabel.mutate(label.id)
                              }}
                              disabled={deleteLabel.isPending}
                              aria-label={uiText("删除标签 {0}", [label.name])}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )
                  })}
                {canReadMail &&
                  !sidebarCollapsed &&
                  labels.isSuccess &&
                  labelItems.length === 0 && (
                    <div className="px-2 py-1 text-xs text-muted-foreground">
                      {uiText("暂无标签")}
                    </div>
                  )}
                {canManageSelectedLabels && labelEditMode && newLabelEditing && (
                  <SidebarMenuItem>
                    <NewLabelButton
                      collapsed={sidebarCollapsed}
                      pending={createLabel.isPending}
                      onCreate={(name) => {
                        createLabel.mutate(name)
                        setNewLabelEditing(false)
                      }}
                      editing={newLabelEditing}
                      onEditingChange={setNewLabelEditing}
                    />
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
              {labels.isError && !sidebarCollapsed && (
                <MailLoadFailure
                  title={uiText("标签加载失败")}
                  onRetry={() => void labels.refetch()}
                  retrying={labels.isFetching}
                  compact
                />
              )}
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      {!isMobile && (
        <div className={cn("mt-auto border-t p-2", sidebarCollapsed ? "flex justify-center" : "")}>
          <Button
            type="button"
            variant="ghost"
            size={sidebarCollapsed ? "icon" : "sm"}
            className={cn(!sidebarCollapsed && "w-full justify-start")}
            onClick={toggleSidebar}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
            {!sidebarCollapsed && <span>{uiText("收起侧栏")}</span>}
          </Button>
        </div>
      )}
    </Sidebar>
  )
  function toggleSidebar() {
    if (sidebarCollapsed) {
      sidebarPanelRef.current?.expand(14)
      setSidebarCollapsed(false)
    } else {
      sidebarPanelRef.current?.collapse()
      setSidebarCollapsed(true)
    }
  }

  const sharedSelectionFailed = !sharedSelectionReady && (folders.isError || labels.isError)
  const messageListFailure = currentMessages.isError || sharedSelectionFailed
  const retryMessages = () => {
    if (sharedSelectionFailed) {
      if (folders.isError) void folders.refetch()
      if (labels.isError) void labels.refetch()
      return
    }
    void currentMessages.refetch()
  }
  const messageFailure = messageListFailure ? (
    <MailLoadFailure
      title={uiText("邮件列表加载失败")}
      onRetry={retryMessages}
      retrying={
        currentMessages.isFetching ||
        (sharedSelectionFailed && (folders.isFetching || labels.isFetching))
      }
    />
  ) : null

  const contentView = !canAccessMail ? (
    <PermissionEmptyState
      title={uiText("无邮箱前台权限")}
      description={uiText("当前账号未开启邮箱前台访问权限。")}
      onOpenSettings={openSettings}
    />
  ) : !canReadMail ? (
    <PermissionEmptyState
      title={uiText("无邮件查看权限")}
      description={uiText("当前账号可以访问邮箱前台，但未开启邮件查看权限。")}
      onOpenSettings={openSettings}
    />
  ) : mailboxList.isError && !mailboxList.data ? (
    <MailLoadFailure
      title={uiText("邮箱列表加载失败")}
      onRetry={() => void mailboxList.refetch()}
      retrying={mailboxList.isFetching}
    />
  ) : mailboxList.isSuccess && !hasMailboxes ? (
    <NoMailboxState onOpenSettings={() => navigate("/profile?tab=mailboxes")} />
  ) : mailView === "scheduled" && scheduledSends.isError && !scheduledSends.data ? (
    <MailLoadFailure
      title={uiText("待发送列表加载失败")}
      onRetry={() => void scheduledSends.refetch()}
      retrying={scheduledSends.isFetching}
    />
  ) : mailView === "scheduled" && canScheduleSelectedMailbox ? (
    <ScheduledSendView
      compact={isMobile || displayMode === "compact"}
      items={visibleScheduledItems}
      total={scheduledItems.length}
      loading={scheduledSends.isLoading}
      query={query}
      cancelingId={cancelingScheduledId}
      onCancel={(item) => cancelScheduledSend.mutate(item)}
    />
  ) : mailView === "scheduled" ? (
    <PermissionEmptyState
      title={uiText("无定时发送权限")}
      description={uiText("当前账号不能查看或管理定时发送任务。")}
      onOpenSettings={openSettings}
    />
  ) : mailView === "sendQueue" && sendQueue.isError && !sendQueue.data ? (
    <MailLoadFailure
      title={uiText("发送队列加载失败")}
      onRetry={() => void sendQueue.refetch()}
      retrying={sendQueue.isFetching}
    />
  ) : mailView === "sendQueue" && canViewSendQueue ? (
    <SendQueueView
      mobile={isMobile}
      dense={displayMode === "compact"}
      items={visibleSendQueueItems}
      total={sendQueueItems.length}
      loading={sendQueue.isLoading}
      status={sendQueueStatus}
      messageId={sendQueueMessageId}
      recipient={sendQueueRecipient}
      from={sendQueueFrom}
      to={sendQueueTo}
      pendingId={sendQueuePendingId}
      onStatusChange={setSendQueueStatus}
      onMessageIdChange={setSendQueueMessageId}
      onRecipientChange={setSendQueueRecipient}
      onFromChange={setSendQueueFrom}
      onToChange={setSendQueueTo}
      onClearFilters={() => {
        setSendQueueMessageId("")
        setSendQueueRecipient("")
        setSendQueueFrom("")
        setSendQueueTo("")
        setSendQueueStatus("all")
      }}
      onRetry={(item) => retrySendQueue.mutate(item)}
      onCancel={(item) => cancelSendQueue.mutate(item)}
      onAudit={(item) => setSendQueueAuditId(item.id)}
      canMutate={canSendSelectedMailbox}
    />
  ) : mailView === "sendQueue" ? (
    <PermissionEmptyState
      title={uiText("无发送队列权限")}
      description={uiText("当前账号不能查看发送队列。")}
      onOpenSettings={openSettings}
    />
  ) : isMobile || displayMode === "compact" ? (
    <CompactMailView
      selecting={selectionMode}
      onToggleSelection={toggleSelectionMode}
      starredView={mailView === "starred"}
      title={viewTitle}
      icon={
        mailView === "label" && selectedLabel ? (
          <Badge variant="outline" className="gap-1.5 rounded-md font-normal">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: generateLabelColor(selectedLabel.name).backgroundColor }}
            />
            {selectedLabel.name}
          </Badge>
        ) : undefined
      }
      messages={visibleMessages}
      pageItemCount={allMessages.length}
      total={messageTotalCount}
      selectedIds={compactSelectedIds}
      allSelected={compactAllSelected}
      someSelected={compactSomeSelected}
      loading={mailboxList.isLoading || currentMessages.isLoading}
      loadFailure={messageFailure}
      pageIndex={messagePageIndex}
      pageSize={messagePageSize}
      hasPreviousPage={hasPreviousMessagePage}
      hasNextPage={hasNextMessagePage}
      pageLoading={messagePageLoading}
      onPageSizeChange={setMailPageSize}
      onPreviousPage={previousMessagePage}
      onNextPage={() => void nextMessagePage()}
      emptyMessage={uiText(emptyMessage)}
      selectedId={selectedId}
      selected={selected}
      detailLoading={detail.isLoading}
      threadMessages={thread.data?.items || []}
      labels={labelItems}
      labelPending={addLabel.isPending || removeLabel.isPending}
      onSelect={openMessage}
      onSelectAll={toggleCompactSelectAll}
      onToggleSelected={toggleCompactSelect}
      scheduledDraftIds={scheduledDraftIds}
      onCloseReader={() => setSelectedId(null)}
      onStar={(message) => {
        if (mailView !== "external" || externalMessagesStoredLocally)
          star.mutate({ id: message.id, starred: !message.isStarred })
      }}
      onReply={openReply}
      onForward={openForward}
      onSendTimeline={openMessageSendTimeline}
      onArchive={(message) => {
        if (mailView !== "external" || externalMessagesStoredLocally)
          move.mutate({
            id: message.id,
            folder: message.folder === "Archive" ? "Inbox" : "Archive",
          })
      }}
      onDelete={(message) => {
        if (mailView !== "external" || externalMessagesStoredLocally) confirmDeleteMessage(message)
      }}
      onToggleRead={(message) =>
        mailView === "external" && selectedExternalAccountId
          ? markExternalRead.mutate({
              id: selectedExternalAccountId,
              remoteId: message.id,
              read: !message.isRead,
            })
          : markRead.mutate({ id: message.id, read: !message.isRead })
      }
      onAddLabel={(message, label) => addLabel.mutate({ id: message.id, label })}
      onRemoveLabel={(message, labelId) => removeLabel.mutate({ id: message.id, labelId })}
      bulkPending={bulkPending}
      onBulkAction={runBulkAction}
      onContextMenu={openMessageContextMenu}
      canSend={canSendSelectedMailbox}
      canOrganize={
        canOrganizeSelectedMailbox && (mailView !== "external" || externalMessagesStoredLocally)
      }
      canManageLabels={canManageSelectedLabels && mailView !== "external"}
      canDownloadAttachments={canDownloadAttachments}
      language={language}
    />
  ) : (
    <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1">
      <ResizablePanel defaultSize={32} minSize={24} maxSize={44}>
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
            <div className="flex min-w-0 items-center gap-3">
              {canOrganizeSelectedMailbox && (
                <MailSelectionControl
                  selecting={selectionMode}
                  allSelected={compactAllSelected}
                  someSelected={compactSomeSelected}
                  disabled={bulkPending || visibleMessages.length === 0}
                  onToggle={toggleSelectionMode}
                  onSelectAll={toggleCompactSelectAll}
                />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {mailView === "label" && selectedLabel && (
                    <Badge variant="outline" className="gap-1.5 rounded-md font-normal">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor: generateLabelColor(selectedLabel.name).backgroundColor,
                        }}
                      />
                      {selectedLabel.name}
                    </Badge>
                  )}
                  {mailView !== "label" && viewTitle}
                </div>
                <div className="text-xs text-muted-foreground">
                  {selectedCountOnPage > 0
                    ? uiText("已选 {0} 封", [selectedCountOnPage])
                    : uiText("{0} / {1} 封邮件", [
                        visibleMessages.length,
                        messageTotalCount ?? allMessages.length,
                      ])}
                </div>
              </div>
            </div>
            {selectedCountOnPage > 0 && canOrganizeSelectedMailbox && (
              <BulkActionMenu
                pending={bulkPending}
                messages={visibleMessages.filter((message) =>
                  compactSelectedIds.includes(message.id)
                )}
                starredView={mailView === "starred"}
                onAction={runBulkAction}
              />
            )}
          </div>
          <ScrollArea
            key={`mail-page-${messagePageIndex}`}
            className="min-h-0 min-w-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block"
          >
            {messageFailure}
            {(mailboxList.isLoading || currentMessages.isLoading) && <MailListLoading />}
            {visibleMessages.map((m) => (
              <MessageRow
                key={m.id}
                message={m}
                starredView={mailView === "starred"}
                selecting={selectionMode}
                active={selectedId === m.id}
                checked={compactSelectedIds.includes(m.id)}
                scheduled={scheduledDraftIds.has(m.id)}
                onCheckedChange={(checked) => toggleCompactSelect(m.id, checked)}
                onClick={() =>
                  selectionMode
                    ? toggleCompactSelect(m.id, !compactSelectedIds.includes(m.id))
                    : openMessage(m.id)
                }
                onContextMenu={(event) => openMessageContextMenu(event, m)}
                onStar={() => {
                  if (mailView !== "external" || externalMessagesStoredLocally)
                    star.mutate({ id: m.id, starred: !m.isStarred })
                }}
                onArchive={() =>
                  move.mutate({ id: m.id, folder: m.folder === "Archive" ? "Inbox" : "Archive" })
                }
                onDelete={() => confirmDeleteMessage(m)}
                canOrganize={
                  canOrganizeSelectedMailbox &&
                  (mailView !== "external" || externalMessagesStoredLocally)
                }
              />
            ))}
            {!mailboxList.isLoading &&
              !currentMessages.isLoading &&
              !messageListFailure &&
              visibleMessages.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  {uiText(emptyMessage)}
                </div>
              )}
          </ScrollArea>
          <MailPagination
            pageIndex={messagePageIndex}
            pageSize={messagePageSize}
            itemCount={allMessages.length}
            totalCount={messageTotalCount}
            hasPreviousPage={hasPreviousMessagePage}
            hasNextPage={hasNextMessagePage}
            loading={messagePageLoading}
            onPageSizeChange={setMailPageSize}
            onPreviousPage={previousMessagePage}
            onNextPage={() => void nextMessagePage()}
          />
        </div>
      </ResizablePanel>
      <ResizableHandle withHandle />

      <ResizablePanel defaultSize={68} minSize={44}>
        <section className="h-full min-h-0">
          {!selectedId && (
            <div className="grid h-full place-items-center text-muted-foreground">
              {uiText("选择一封邮件阅读")}
            </div>
          )}
          {detail.isLoading && (
            <div className="space-y-4 p-6">
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-4 w-1/3" />
              <Separator />
              <Skeleton className="h-40 w-full" />
            </div>
          )}
          {selected && (
            <div className="flex h-full min-h-0 flex-col">
              <div className="border-b p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <h2 className="text-xl font-semibold">{selected.subject}</h2>
                  <div className="flex flex-wrap justify-end gap-2">
                    {canSendSelectedMailbox && (
                      <Button variant="outline" size="sm" onClick={() => openReply(selected)}>
                        <Reply className="h-4 w-4" />
                        {uiText("回复")}
                      </Button>
                    )}
                    {canSendSelectedMailbox && (
                      <Button variant="outline" size="sm" onClick={() => openForward(selected)}>
                        <Forward className="h-4 w-4" />
                        {uiText("转发")}
                      </Button>
                    )}
                    {mailView !== "external" && selected.sendQueueId && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openMessageSendTimeline(selected)}
                      >
                        <History className="h-4 w-4" />
                        {uiText("投递时间线")}
                      </Button>
                    )}
                    {(mailView !== "external" || externalMessagesStoredLocally) &&
                      canOrganizeSelectedMailbox &&
                      mailActionPolicy(selected.folder).archive &&
                      (selected.folder === "Archive" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => move.mutate({ id: selected.id, folder: "Inbox" })}
                        >
                          {uiText("取消归档")}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => move.mutate({ id: selected.id, folder: "Archive" })}
                        >
                          {uiText("归档")}
                        </Button>
                      ))}
                    {(mailView !== "external" || externalMessagesStoredLocally) &&
                      canOrganizeSelectedMailbox && (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => confirmDeleteMessage(selected)}
                        >
                          {uiText("删除")}
                        </Button>
                      )}
                  </div>
                </div>
                <MessageMetaPanel
                  message={selected}
                  {...(canManageSelectedLabels && mailActionPolicy(selected.folder).labels
                    ? {
                        availableLabels: labelItems,
                        onAddLabel: (label: MailLabel) =>
                          addLabel.mutate({ id: selected.id, label }),
                        onRemoveLabel: (labelId: string) =>
                          removeLabel.mutate({ id: selected.id, labelId }),
                        labelPending: addLabel.isPending || removeLabel.isPending,
                      }
                    : {})}
                />
              </div>
              <ScrollArea className="min-h-0 min-w-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
                <div className="p-6">
                  <TranslatableMailBody message={selected} language={language} />
                  {selected.attachments && selected.attachments.length > 0 && (
                    <div className="mt-8 rounded-lg border p-4">
                      <div className="mb-3 font-medium">{uiText("附件")}</div>
                      <div className="space-y-2">
                        {selected.attachments.map((a) => (
                          <MailAttachment
                            key={`${selected.id}-${a.id}`}
                            {...a}
                            href={attachmentHref(selected, a.id)}
                            sizeLabel={formatBytes(a.sizeBytes)}
                            allowed={canDownloadAttachments}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </ScrollArea>
            </div>
          )}
        </section>
      </ResizablePanel>
    </ResizablePanelGroup>
  )

  return (
    <div className="h-svh overflow-hidden bg-background">
      <SidebarProvider className="h-full min-h-0 w-full flex-col">
        {isMobile ? (
          <div className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col">
            {!selectedId && (
              <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
                  <SheetTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label={uiText("打开导航")}>
                      <PanelLeftOpen className="h-4 w-4" />
                    </Button>
                  </SheetTrigger>
                  <SheetContent
                    side="left"
                    className="w-[86vw] max-w-80 p-0 [&>button]:hidden"
                    aria-describedby={undefined}
                  >
                    <SheetTitle className="sr-only">{uiText("邮箱导航")}</SheetTitle>
                    <div className="h-svh">{sidebarContent}</div>
                  </SheetContent>
                </Sheet>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={refreshMail}
                  disabled={refreshing || autoRefreshing}
                  className={cn(
                    "transition-all",
                    (refreshing || autoRefreshing) && "bg-primary/5 text-primary"
                  )}
                  title={autoRefreshing ? uiText("自动刷新中") : uiText("刷新邮件")}
                >
                  <RefreshCcw
                    className={cn("h-4 w-4", (refreshing || autoRefreshing) && "animate-spin")}
                  />
                </Button>
                <div className="min-w-0 flex-1 text-sm font-semibold">
                  {mailView === "label" && selectedLabel ? (
                    <Badge variant="outline" className="gap-1.5 rounded-md font-normal">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor: generateLabelColor(selectedLabel.name).backgroundColor,
                        }}
                      />
                      {selectedLabel.name}
                    </Badge>
                  ) : (
                    viewTitle
                  )}
                </div>
                <DesktopNotificationButton />
                {canSendSelectedMailbox && (
                  <Button
                    type="button"
                    size="icon"
                    onClick={() => openCompose()}
                    disabled={!selectedMailbox}
                    aria-label={uiText("写邮件")}
                  >
                    <PencilLine className="h-4 w-4" />
                  </Button>
                )}
                {mailView !== "sendQueue" && (
                  <div className="relative basis-full">
                    <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        mailView === "external"
                          ? uiText("搜索远端邮件")
                          : mailView === "scheduled"
                            ? uiText("搜索待发送")
                            : uiText("搜索邮件")
                      }
                      className="h-10 pl-9"
                    />
                  </div>
                )}
              </header>
            )}
            <section className="flex min-h-0 min-w-0 flex-1 flex-col">{contentView}</section>
          </div>
        ) : (
          <ResizablePanelGroup direction="horizontal" className="h-full min-h-0 w-full">
            <ResizablePanel
              ref={sidebarPanelRef}
              collapsible
              collapsedSize={4}
              defaultSize={15}
              minSize={11}
              maxSize={24}
              onCollapse={() => setSidebarCollapsed(true)}
              onExpand={() => setSidebarCollapsed(false)}
            >
              {sidebarContent}
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={85} minSize={60}>
              <section className="flex h-full min-h-0 flex-col">
                <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b px-5">
                  <div className="flex items-center gap-2">
                    <DesktopNotificationButton />
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={refreshMail}
                      disabled={refreshing || autoRefreshing}
                      className={cn(
                        "transition-all",
                        (refreshing || autoRefreshing) && "bg-primary/5 text-primary"
                      )}
                      title={autoRefreshing ? uiText("自动刷新中") : uiText("刷新邮件")}
                    >
                      <RefreshCcw
                        className={cn("h-4 w-4", (refreshing || autoRefreshing) && "animate-spin")}
                      />
                    </Button>
                    {(publicSettings.data?.mailAutoRefresh || autoRefreshing) && (
                      <div className="hidden min-w-[118px] text-xs text-muted-foreground sm:block">
                        {autoRefreshing
                          ? uiText("自动刷新中...")
                          : lastAutoRefreshAt
                            ? uiText("已刷新 {0}", [
                                lastAutoRefreshAt.toLocaleTimeString(getInitialLanguage(), {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                }),
                              ])
                            : uiText("自动刷新已开启")}
                      </div>
                    )}
                    {mailView !== "scheduled" &&
                      mailView !== "sendQueue" &&
                      (mailView !== "external" || externalMessagesStoredLocally) && (
                        <>
                          {canOrganizeSelectedMailbox &&
                            (mailView !== "folder" || mailActionPolicy(folder).read) && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={
                                  !activeMailboxId || markAllRead.isPending || unreadCount === 0
                                }
                                onClick={() => markAllRead.mutate(allMessages)}
                              >
                                <MailCheck className="h-4 w-4" />
                                {uiText("全部已读")}
                              </Button>
                            )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="outline" size="sm">
                                <SlidersHorizontal className="h-4 w-4" />
                                {uiText(filterLabels[mailFilter])}
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                              {(Object.keys(filterLabels) as MailFilter[]).map((value) => (
                                <DropdownMenuItem key={value} onSelect={() => setMailFilter(value)}>
                                  {uiText(filterLabels[value])}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </>
                      )}
                  </div>
                  {mailView !== "sendQueue" && (
                    <div className="relative w-full max-w-md">
                      <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                      <Input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={
                          mailView === "external"
                            ? uiText("搜索远端邮件")
                            : mailView === "scheduled"
                              ? uiText("搜索待发送")
                              : uiText("搜索邮件")
                        }
                        className="pl-9"
                      />
                    </div>
                  )}
                </header>
                {contentView}
              </section>
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </SidebarProvider>

      <SendCountdown
        enabled={canSendMail && canReadMail}
        canUndo={canManageDrafts}
        mailboxId={activeMailboxId}
      />
      <ComposeDialog
        mailbox={selectedMailbox}
        open={composeOpen}
        draft={composeDraft}
        limits={user?.limits}
        canSend={canSendSelectedMailbox}
        canManageDrafts={canManageSelectedDrafts}
        canSchedule={canScheduleSelectedMailbox}
        canManageSignatures={canManageSignatures && selectedMailboxOwned}
        onOpenChange={(open) => {
          setComposeOpen(open)
          if (!open) setComposeDraft(undefined)
        }}
        onSent={() => {
          setComposeOpen(false)
          setComposeDraft(undefined)
          qc.invalidateQueries({ queryKey: ["messages"] })
          qc.invalidateQueries({ queryKey: ["folders"] })
          qc.invalidateQueries({ queryKey: ["mail-stats"] })
          qc.invalidateQueries({ queryKey: ["labels"] })
          qc.invalidateQueries({ queryKey: ["scheduled-sends"] })
          qc.invalidateQueries({ queryKey: ["send-queue"] })
          qc.invalidateQueries({ queryKey: ["send-queue-state"] })
        }}
      />
      <SendQueueAuditDialog
        open={!!sendQueueAuditId}
        loading={sendQueueAudit.isLoading}
        events={sendQueueAudit.data?.items || []}
        onOpenChange={(open) => {
          if (!open) setSendQueueAuditId("")
        }}
      />
      <MessageContextMenu
        starredView={mailView === "starred"}
        state={messageContextMenu}
        labels={labelItems}
        folders={folders.data?.items || []}
        canSend={canSendSelectedMailbox}
        canOrganize={canOrganizeSelectedMailbox}
        canManageLabels={canManageSelectedLabels}
        labelPending={addLabel.isPending || removeLabel.isPending}
        onClose={closeMessageContextMenu}
        onAction={runMessageContextAction}
        onMoveToFolder={(message, folderName) => {
          closeMessageContextMenu()
          move.mutate({ id: message.id, folder: folderName })
        }}
        onToggleLabel={(message, label) => {
          const active = (message.labels || []).some((item) => item.id === label.id)
          if (active) removeLabel.mutate({ id: message.id, labelId: label.id })
          else addLabel.mutate({ id: message.id, label })
        }}
      />
      <SidebarContextMenu
        state={sidebarContextMenu}
        canOrganize={canOrganizeSelectedMailbox}
        pending={false}
        onClose={closeSidebarContextMenu}
        onOpen={(item) => {
          closeSidebarContextMenu()
          activateSidebarItem(item)
        }}
        onRefresh={() => {
          closeSidebarContextMenu()
          void refreshMail()
        }}
        onCreateFolder={() => {
          closeSidebarContextMenu()
          setFolderDialogOpen(true)
        }}
        onMove={(item, action) => {
          closeSidebarContextMenu()
          moveSidebarFolder(item, action)
        }}
        onDelete={(item) => {
          closeSidebarContextMenu()
          confirmDeleteFolder(item)
        }}
      />
      {folderSortOpen && (
        <MailFolderSortDialog
          key={`${user?.id}:${activeMailboxId}`}
          items={mailMenuItems.map((item) => ({
            key: sidebarOrderKey(item),
            label: item.type === "folder" && item.custom ? item.label : uiText(item.label),
            icon: item.icon,
          }))}
          defaultItems={defaultMailMenuItems.map((item) => ({
            key: sidebarOrderKey(item),
            label: item.label,
            icon: item.icon,
          }))}
          onSave={(keys) =>
            personalFolderOrder.save(
              keys.length ? mergeMailFolderOrder(personalFolderOrder.order, keys) : []
            )
          }
          onClose={() => setFolderSortOpen(false)}
        />
      )}
      <CreateFolderDialog
        open={folderDialogOpen}
        pending={createFolder.isPending}
        onOpenChange={setFolderDialogOpen}
        onCreate={(name) => createFolder.mutate(name)}
      />
      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title || ""}
        description={pendingConfirm?.description}
        confirmText={pendingConfirm?.confirmText || uiText("确认")}
        destructive
        pending={del.isPending || bulkPending}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null)
        }}
        onConfirm={() => pendingConfirm?.onConfirm()}
      />
    </div>
  )
}

function sidebarOrderKey(item: MailMenuItem) {
  return item.type === "folder"
    ? item.custom
      ? `custom:${item.folderName}`
      : `folder:${item.folderName}`
    : item.type
}

function buildMailMenuItems(
  folders: MailFolder[],
  starredCount: number,
  includeStarred: boolean,
  restrictedFolders: boolean,
  scheduledCount: number,
  includeScheduled: boolean,
  sendQueueCount: number,
  includeSendQueue: boolean
): MailMenuItem[] {
  const byName = new Map(folders.map((item) => [item.name, item]))
  const normalizedFolders = restrictedFolders
    ? [...folders]
    : ["Inbox", "Drafts", "Sent", "Archive", "Spam", "Trash"].map(
        (name) =>
          byName.get(name) || {
            id: `virtual-${name}`,
            name,
            role: name.toLowerCase(),
            sortOrder: 0,
            unreadCount: 0,
            totalCount: 0,
            uidValidity: 0,
            uidNext: 1,
            highestModseq: 1,
          }
      )
  for (const item of folders) {
    if (!normalizedFolders.some((folder) => folder.name === item.name)) normalizedFolders.push(item)
  }
  const folderItems: MailMenuItem[] = normalizedFolders.map((item) => ({
    type: "folder",
    key: item.id,
    folderId: item.id,
    folderName: item.name,
    label: folderLabels[item.name] ? uiText(folderLabels[item.name]) : item.name,
    icon: folderIcons[item.role] || <Inbox className="h-4 w-4" />,
    count: item.name === "Drafts" ? item.totalCount : item.unreadCount,
    custom: isCustomMailFolder(item),
    order: isCustomMailFolder(item) ? 100000 : menuAnchorOrder(item.name),
  }))
  const starredItem: MailMenuItem = {
    type: "starred",
    key: "starred",
    label: "星标邮件",
    icon: <Star className="h-4 w-4" />,
    count: starredCount,
    order: 9000,
  }
  const scheduledItem: MailMenuItem = {
    type: "scheduled",
    key: "scheduled",
    label: "待发送",
    icon: <Clock3 className="h-4 w-4" />,
    count: scheduledCount,
    order: 3000,
  }
  const sendQueueItem: MailMenuItem = {
    type: "sendQueue",
    key: "send-queue",
    label: "发送队列",
    icon: <History className="h-4 w-4" />,
    count: sendQueueCount,
    order: 6000,
  }
  const specialItems: MailMenuItem[] = includeStarred ? [starredItem] : []
  if (includeScheduled) specialItems.push(scheduledItem)
  if (includeSendQueue) specialItems.push(sendQueueItem)
  return [...folderItems, ...specialItems].sort(
    (a, b) => a.order - b.order || a.label.localeCompare(b.label)
  )
}

function isCustomMailFolder(folder: Pick<MailFolder, "name" | "id">) {
  return (
    !folder.id.startsWith("virtual-") &&
    !["inbox", "sent", "drafts", "archive", "spam", "trash"].includes(
      folder.name.trim().toLowerCase()
    )
  )
}

function menuAnchorOrder(name: string) {
  switch (name) {
    case "Inbox":
      return 1000
    case "Drafts":
      return 2000
    case "Sent":
      return 4000
    case "Trash":
      return 5000
    case "Archive":
      return 7000
    case "Spam":
      return 8000
    default:
      return 100000
  }
}

function MailLoadFailure({
  title,
  retrying,
  onRetry,
  compact = false,
}: {
  title: string
  retrying: boolean
  onRetry: () => void
  compact?: boolean
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 text-center text-sm",
        compact ? "px-2 py-2" : "p-6"
      )}
    >
      <div role="status" className="text-muted-foreground">
        {title}
      </div>
      <Button size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
        {uiText(retrying ? "加载中" : "重新加载")}
      </Button>
    </div>
  )
}

function MailListLoading() {
  return <div aria-busy="true" className="p-8" />
}

function getEmptyMessage(mailView: MailView, folder: string, total: number) {
  if (mailView === "external")
    return total === 0 ? "远端文件夹没有邮件" : "当前筛选条件下没有远端邮件"
  if (mailView === "scheduled") return total === 0 ? "没有待发送邮件" : "当前搜索没有匹配的定时邮件"
  if (mailView === "sendQueue") return total === 0 ? "发送队列为空" : "当前搜索没有匹配的发送任务"
  if (total > 0) return "当前筛选条件下没有邮件"
  if (mailView === "starred") return "暂无星标邮件"
  if (mailView === "label") return "当前标签没有邮件"
  if (folder === "Inbox") return "收件箱暂时为空"
  if (folder === "Drafts") return "还没有草稿"
  if (folder === "Sent") return "还没有已发送邮件"
  if (folder === "Trash") return "回收站是空的"
  if (folder === "Spam") return "暂无垃圾邮件"
  return "当前文件夹没有邮件"
}

function externalAccountLabel(account: ExternalImapAccount) {
  return account.oauthEmail || account.username || account.name || uiText("外部邮箱")
}

function externalAccountSubtitle(account: ExternalImapAccount) {
  const label = externalAccountLabel(account)
  const mode = uiText(account.storageMode === "local" ? "同步" : "直连")
  const name = account.name && account.name !== label ? account.name : ""
  return [name, account.host, mode].filter(Boolean).join(" · ")
}

function NoMailboxState({ onOpenSettings }: { onOpenSettings: () => void }) {
  useUiLanguage()

  return (
    <div className="grid min-h-0 flex-1 place-items-center p-6">
      <div className="w-full max-w-md rounded-lg border border-dashed p-8 text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-muted">
          <Mail className="h-5 w-5 text-muted-foreground" />
        </div>
        <div className="text-lg font-semibold">{uiText("还没有可用邮箱")}</div>
        <div className="mt-2 text-sm text-muted-foreground">
          {uiText("请在个人中心申请邮箱，或联系管理员为当前账号分配邮箱。")}
        </div>
        <Button className="mt-5" onClick={onOpenSettings}>
          <Settings className="h-4 w-4" />
          {uiText("创建新邮箱")}
        </Button>
      </div>
    </div>
  )
}

function PermissionEmptyState({
  title,
  description,
  onOpenSettings,
}: {
  title: string
  description: string
  onOpenSettings: () => void
}) {
  useUiLanguage()

  return (
    <div className="grid min-h-0 flex-1 place-items-center p-6">
      <div className="w-full max-w-md rounded-lg border border-dashed p-8 text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-muted">
          <ShieldCheck className="h-5 w-5 text-muted-foreground" />
        </div>
        <div className="text-lg font-semibold">{uiText(title)}</div>
        <div className="mt-2 text-sm text-muted-foreground">{uiText(description)}</div>
        <Button className="mt-5" onClick={onOpenSettings}>
          <Settings className="h-4 w-4" />
          {uiText("前往个人中心")}
        </Button>
      </div>
    </div>
  )
}

function ScheduledSendView({
  compact,
  items,
  total,
  loading,
  query,
  cancelingId,
  onCancel,
}: {
  compact: boolean
  items: ScheduledSend[]
  total: number
  loading: boolean
  query: string
  cancelingId: string
  onCancel: (item: ScheduledSend) => void
}) {
  useUiLanguage()

  const empty = query.trim() ? "当前搜索没有匹配的定时邮件" : "没有待发送邮件"
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 border-b",
          compact ? "h-12 px-4" : "h-14 px-5"
        )}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Clock3 className="h-4 w-4" />
            {uiText("待发送")}
          </div>
          <div className="text-xs text-muted-foreground">
            {uiText("{0} / {1} 封定时邮件", [items.length, total])}
          </div>
        </div>
      </div>
      <ScrollArea className="min-h-0 min-w-0 flex-1 max-md:[&>[data-radix-scroll-area-viewport]>div]:!block">
        {loading && <MailListLoading />}
        {!loading && items.length === 0 && (
          <div className="p-8 text-center text-sm text-muted-foreground">{empty}</div>
        )}
        {!loading &&
          items.map((item) => (
            <ScheduledSendRow
              key={item.id}
              item={item}
              compact={compact}
              pending={cancelingId === item.id}
              onCancel={() => onCancel(item)}
            />
          ))}
      </ScrollArea>
    </div>
  )
}

function ScheduledSendRow({
  item,
  compact,
  pending,
  onCancel,
}: {
  item: ScheduledSend
  compact: boolean
  pending: boolean
  onCancel: () => void
}) {
  useUiLanguage()

  const recipients = item.to?.length ? item.to.join(", ") : "未填写收件人"
  const failed = item.status === "failed"
  return (
    <div
      className={cn("border-b transition-colors hover:bg-accent/40", compact ? "p-4" : "px-5 py-4")}
    >
      <div
        className={cn(
          "gap-4",
          compact ? "space-y-3" : "grid grid-cols-[minmax(0,1fr)_180px_116px] items-center"
        )}
      >
        <div className="min-w-0">
          <div className="mb-1 flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold">
              {item.subject || uiText("(无主题)")}
            </span>
            <ScheduledStatusBadge status={item.status} />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {uiText("发给 {0}", [recipients])}
          </div>
          {item.snippet && (
            <div className="mt-1 line-clamp-1 text-xs text-muted-foreground">{item.snippet}</div>
          )}
          {failed && item.error && (
            <div className="mt-2 text-xs text-destructive">{uiText(errorMessage(item.error))}</div>
          )}
        </div>
        <div className="text-sm">
          <div className="text-xs text-muted-foreground">{uiText("发送时间")}</div>
          <div className="mt-1 font-medium">{formatDateTime(item.sendAt)}</div>
        </div>
        <div className={cn("flex", compact ? "justify-start" : "justify-end")}>
          <Button
            type="button"
            variant={failed ? "outline" : "destructive"}
            size="sm"
            disabled={pending || item.status === "sending"}
            onClick={onCancel}
          >
            {pending ? uiText("处理中...") : failed ? uiText("移除记录") : uiText("取消发送")}
          </Button>
        </div>
      </div>
    </div>
  )
}

function ScheduledStatusBadge({ status }: { status: ScheduledSend["status"] }) {
  useUiLanguage()

  const label =
    status === "pending"
      ? "等待发送"
      : status === "sending"
        ? "发送中"
        : status === "failed"
          ? "发送失败"
          : status === "sent"
            ? "已发送"
            : "已取消"
  return (
    <Badge
      variant={status === "failed" ? "destructive" : status === "sending" ? "secondary" : "outline"}
      className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal"
    >
      {uiText(label)}
    </Badge>
  )
}

function attachmentHref(message: MailMessage, attachmentId: string) {
  if (message.externalAccountId) {
    return `/api/mail/external-accounts/${encodeURIComponent(message.externalAccountId)}/attachments/${encodeURIComponent(message.id)}/${encodeURIComponent(attachmentId)}`
  }
  return `/api/mail/attachments/${attachmentId}`
}

const sendQueueStatusOptions: { value: SendQueueStatus | "all"; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "queued", label: "排队中" },
  { value: "sending", label: "发送中" },
  { value: "failed", label: "发送失败" },
  { value: "delivered", label: "已投递" },
  { value: "canceled", label: "已取消" },
]

function SendQueueView({
  mobile,
  dense,
  items,
  total,
  loading,
  status,
  messageId,
  recipient,
  from,
  to,
  pendingId,
  onStatusChange,
  onMessageIdChange,
  onRecipientChange,
  onFromChange,
  onToChange,
  onClearFilters,
  onRetry,
  onCancel,
  onAudit,
  canMutate,
}: {
  mobile: boolean
  dense: boolean
  items: SendQueueItem[]
  total: number
  loading: boolean
  status: SendQueueStatus | "all"
  messageId: string
  recipient: string
  from: string
  to: string
  pendingId: string
  onStatusChange: (status: SendQueueStatus | "all") => void
  onMessageIdChange: (value: string) => void
  onRecipientChange: (value: string) => void
  onFromChange: (value: string) => void
  onToChange: (value: string) => void
  onClearFilters: () => void
  onRetry: (item: SendQueueItem) => void
  onCancel: (item: SendQueueItem) => void
  onAudit: (item: SendQueueItem) => void
  canMutate: boolean
}) {
  useUiLanguage()

  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const hasFilters = status !== "all" || messageId.trim() || recipient.trim() || from || to
  const activeFilterCount = [
    status !== "all",
    !!messageId.trim(),
    !!recipient.trim(),
    !!from,
    !!to,
  ].filter(Boolean).length
  const empty = hasFilters ? "当前筛选没有匹配的发送任务" : "发送队列为空"
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className={cn("shrink-0 border-b bg-muted/15", mobile ? "px-4 py-3" : "px-5 py-3")}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-base font-semibold">
              <History className="h-4 w-4" />
              {uiText("发送队列")}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {uiText("{0} / {1} 个发送任务", [items.length, total])}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {mobile && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1.5"
                onClick={() => setFiltersOpen((open) => !open)}
                aria-expanded={filtersOpen}
              >
                <SlidersHorizontal className="h-4 w-4" />
                {uiText("筛选")}
                {activeFilterCount > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-foreground px-1 text-[11px] text-background">
                    {uiText("{0}", [activeFilterCount])}
                  </span>
                )}
              </Button>
            )}
            <Select
              value={status}
              onValueChange={(value) => onStatusChange(value as SendQueueStatus | "all")}
            >
              <SelectTrigger className="h-9 w-[116px] bg-background sm:w-[132px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sendQueueStatusOptions.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {uiText(item.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {(!mobile || filtersOpen) && (
          <div
            className={cn(
              "mt-3 grid gap-2",
              mobile
                ? "grid-cols-1"
                : "grid-cols-2 xl:grid-cols-[minmax(220px,1.15fr)_minmax(190px,1fr)_minmax(420px,1.5fr)_auto]"
            )}
          >
            <div className="relative min-w-0">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={messageId}
                onChange={(event) => onMessageIdChange(event.target.value)}
                placeholder={uiText("搜索 Message-ID")}
                className="h-9 bg-background pl-9"
              />
            </div>
            <div className="relative min-w-0">
              <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={recipient}
                onChange={(event) => onRecipientChange(event.target.value)}
                placeholder={uiText("搜索收件人")}
                className="h-9 bg-background pl-9"
              />
            </div>
            <div
              className={cn(
                "flex min-w-0 items-center rounded-md border bg-background px-2 shadow-sm focus-within:ring-1 focus-within:ring-ring",
                mobile ? "flex-col items-stretch gap-1 p-2" : "col-span-2 xl:col-span-1"
              )}
            >
              <div className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
                <Clock3 className="h-4 w-4" />
                {uiText("时间")}
              </div>
              <Input
                aria-label={uiText("开始时间")}
                type="datetime-local"
                value={from}
                onChange={(event) => onFromChange(event.target.value)}
                className="h-8 min-w-0 border-0 px-2 shadow-none focus-visible:ring-0"
              />
              {!mobile && (
                <span className="shrink-0 text-xs text-muted-foreground">{uiText("至")}</span>
              )}
              <Input
                aria-label={uiText("结束时间")}
                type="datetime-local"
                value={to}
                onChange={(event) => onToChange(event.target.value)}
                className="h-8 min-w-0 border-0 px-2 shadow-none focus-visible:ring-0"
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn("h-9 w-9 text-muted-foreground", mobile && "justify-self-end")}
              disabled={!hasFilters}
              onClick={onClearFilters}
              title={uiText("重置筛选")}
              aria-label={uiText("重置筛选")}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      <ScrollArea className="min-h-0 min-w-0 flex-1 max-md:[&>[data-radix-scroll-area-viewport]>div]:!block">
        {loading && <MailListLoading />}
        {!loading && items.length === 0 && (
          <div className="flex min-h-52 flex-col items-center justify-center px-6 py-10 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <History className="h-5 w-5" />
            </div>
            <div className="text-sm font-medium">{empty}</div>
            {hasFilters && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="mt-1 text-muted-foreground"
                onClick={onClearFilters}
              >
                {uiText("重置筛选")}
              </Button>
            )}
          </div>
        )}
        {!loading && !mobile && items.length > 0 && (
          <div className="sticky top-0 z-10 hidden grid-cols-[120px_minmax(260px,1.5fr)_minmax(180px,0.75fr)_190px_104px] items-center gap-4 border-b bg-background/95 px-5 py-2 text-[11px] font-medium text-muted-foreground backdrop-blur xl:grid">
            <div>{uiText("状态")}</div>
            <div>{uiText("邮件")}</div>
            <div>{uiText("投递信息")}</div>
            <div>{uiText("更新时间")}</div>
            <div className="text-right">{uiText("操作")}</div>
          </div>
        )}
        {!loading &&
          items.map((item) => (
            <SendQueueRow
              key={item.id}
              item={item}
              mobile={mobile}
              dense={dense}
              pending={pendingId === item.id}
              onRetry={() => onRetry(item)}
              onCancel={() => onCancel(item)}
              onAudit={() => onAudit(item)}
              canMutate={canMutate}
            />
          ))}
      </ScrollArea>
    </div>
  )
}

function SendQueueRow({
  item,
  mobile,
  dense,
  pending,
  onRetry,
  onCancel,
  onAudit,
  canMutate,
}: {
  item: SendQueueItem
  mobile: boolean
  dense: boolean
  pending: boolean
  onRetry: () => void
  onCancel: () => void
  onAudit: () => void
  canMutate: boolean
}) {
  useUiLanguage()

  const recipients = item.recipients?.length ? item.recipients.join(", ") : "未记录收件人"
  const failure = item.lastError || item.error || item.failureReason || ""
  const canRetry = item.status === "failed"
  const canCancel = item.status === "queued" || item.status === "failed"
  return (
    <div
      className={cn(
        "border-b transition-colors hover:bg-accent/30",
        mobile ? "min-w-0 px-3 py-3" : dense ? "px-5 py-2.5" : "px-5 py-3.5"
      )}
    >
      <div
        className={cn(
          "min-w-0 gap-4 space-y-2 sm:space-y-3 xl:grid xl:grid-cols-[120px_minmax(260px,1.5fr)_minmax(180px,0.75fr)_190px_104px] xl:items-center xl:space-y-0"
        )}
      >
        <div className="flex items-center justify-between gap-3">
          <SendQueueStatusBadge status={item.status} />
          <span className="min-w-0 text-right text-xs text-muted-foreground xl:hidden">
            {formatDateTime(item.updatedAt || item.createdAt)}
          </span>
        </div>
        <div className="min-w-0">
          <div
            className="truncate text-sm font-semibold"
            title={item.subject || uiText("(无主题)")}
          >
            {item.subject || uiText("(无主题)")}
          </div>
          <div className="mt-1 truncate text-xs text-muted-foreground" title={recipients}>
            {uiText("发给 {0}", [recipients])}
          </div>
          {failure && (
            <div
              className="mt-2 line-clamp-2 rounded bg-destructive/[0.08] px-2 py-1 text-xs text-destructive"
              title={uiText(errorMessage(failure))}
            >
              {uiText(errorMessage(failure))}
            </div>
          )}
        </div>
        <div className="min-w-0 text-xs">
          <div className="truncate font-medium" title={uiText(sendQueueSourceLabel(item.source))}>
            {uiText(sendQueueSourceLabel(item.source))}
          </div>
          <div className="mt-1 text-muted-foreground">
            {uiText("尝试 {0}/{1}", [item.attemptCount, item.maxAttempts])}
          </div>
          {item.nextAttemptAt &&
            (item.status === "queued" ||
              (item.status === "failed" &&
                item.attemptCount < item.maxAttempts &&
                failure !== "sender address is not authorized")) && (
              <div
                className="mt-1 truncate text-muted-foreground"
                title={formatDateTime(item.nextAttemptAt)}
              >
                {uiText("下次 {0}", [formatDateTime(item.nextAttemptAt)])}
              </div>
            )}
        </div>
        <div className="hidden min-w-0 text-xs xl:block">
          <div className="font-medium text-foreground">
            {formatDateTime(item.updatedAt || item.createdAt)}
          </div>
          {item.deliveredAt && (
            <div className="mt-1 truncate text-muted-foreground">
              {uiText("投递于 {0}", [formatDateTime(item.deliveredAt)])}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            onClick={onAudit}
            title={uiText("查看时间线")}
            aria-label={uiText("查看时间线")}
          >
            <History className="h-4 w-4" />
          </Button>
          {canMutate && canRetry && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              disabled={pending}
              onClick={onRetry}
              title={pending ? uiText("处理中...") : uiText("重试任务")}
              aria-label={pending ? uiText("处理中...") : uiText("重试任务")}
            >
              <RotateCcw className={cn("h-4 w-4", pending && "animate-spin")} />
            </Button>
          )}
          {canMutate && canCancel && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  disabled={pending}
                  title={uiText("更多操作")}
                  aria-label={uiText("更多操作")}
                >
                  <Ellipsis className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={onCancel}
                >
                  <X className="h-4 w-4" />
                  {uiText("取消任务")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </div>
  )
}

function SendQueueStatusBadge({ status }: { status: SendQueueStatus }) {
  useUiLanguage()

  const label =
    status === "queued"
      ? "排队中"
      : status === "sending"
        ? "发送中"
        : status === "delivered"
          ? "已投递"
          : status === "failed"
            ? "发送失败"
            : "已取消"
  const styles =
    status === "queued"
      ? "border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-300"
      : status === "sending"
        ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
        : status === "delivered"
          ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
          : status === "failed"
            ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
            : "border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
  return (
    <Badge
      variant="outline"
      className={cn("h-6 shrink-0 gap-1.5 rounded-md px-2 text-[11px] font-medium", styles)}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {uiText(label)}
    </Badge>
  )
}

function SendQueueAuditDialog({
  open,
  loading,
  events,
  onOpenChange,
}: {
  open: boolean
  loading: boolean
  events: SendQueueAuditEvent[]
  onOpenChange: (open: boolean) => void
}) {
  useUiLanguage()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(92vw,42rem)] max-w-none">
        <DialogHeader>
          <DialogTitle>{uiText("投递时间线")}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto pr-1">
          {loading && (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
              ))}
            </div>
          )}
          {!loading && events.length === 0 && (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              {uiText("暂无投递事件")}
            </div>
          )}
          {!loading && events.length > 0 && (
            <div className="ml-2 border-l">
              {events.map((event) => (
                <div key={event.id} className="relative pb-5 pl-5 last:pb-0">
                  <span className="absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-background bg-foreground" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {event.status && <SendQueueStatusBadge status={event.status} />}
                      <span>
                        {event.message || event.event || event.eventType || uiText("队列事件")}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(event.createdAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {typeof event.attemptCount === "number" && (
                      <span>{uiText("尝试次数：{0}", [event.attemptCount])}</span>
                    )}
                    {event.error && (
                      <span className="w-full rounded bg-destructive/[0.08] px-2 py-1.5 text-destructive">
                        {uiText(errorMessage(event.error))}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {uiText("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function sendQueueSourceLabel(source: string) {
  const normalized = source.toLowerCase()
  if (normalized === "submission") return "SMTP Submission"
  if (normalized === "webmail") return "Webmail"
  if (normalized === "open_api") return "Open API"
  if (normalized === "scheduled") return "定时发送"
  if (normalized === "forward_verification") return "转发邮箱验证"
  if (normalized.startsWith("rule_forward:")) return "收件规则自动转发"
  return source || "未知"
}

function datetimeLocalToISO(value: string) {
  if (!value) return ""
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString()
}

function BulkActionMenu({
  pending,
  messages,
  starredView = false,
  onAction,
}: {
  pending: boolean
  messages: MailMessage[]
  starredView?: boolean
  onAction: (action: BulkAction) => void
}) {
  useUiLanguage()
  const actions = mailBulkActions(messages, starredView)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={pending}>
          {uiText("批量操作")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.includes("read") && (
          <DropdownMenuItem onSelect={() => onAction("read")}>
            {uiText("标为已读")}
          </DropdownMenuItem>
        )}
        {actions.includes("unread") && (
          <DropdownMenuItem onSelect={() => onAction("unread")}>
            {uiText("标为未读")}
          </DropdownMenuItem>
        )}
        {actions.includes("star") && (
          <DropdownMenuItem onSelect={() => onAction("star")}>
            {uiText("添加星标")}
          </DropdownMenuItem>
        )}
        {actions.includes("unstar") && (
          <DropdownMenuItem onSelect={() => onAction("unstar")}>
            {uiText("取消星标")}
          </DropdownMenuItem>
        )}
        {actions.includes("archive") && (
          <DropdownMenuItem onSelect={() => onAction("archive")}>{uiText("归档")}</DropdownMenuItem>
        )}
        {actions.includes("unarchive") && (
          <DropdownMenuItem onSelect={() => onAction("unarchive")}>
            {uiText("取消归档")}
          </DropdownMenuItem>
        )}
        {actions.includes("trash") && (
          <DropdownMenuItem onSelect={() => onAction("trash")}>
            {uiText("移入回收站")}
          </DropdownMenuItem>
        )}
        {actions.includes("spam") && (
          <DropdownMenuItem onSelect={() => onAction("spam")}>
            {uiText("移入垃圾邮件")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onAction("delete")} className="text-destructive">
          {uiText("删除")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SidebarContextMenu({
  state,
  canOrganize,
  pending,
  onClose,
  onOpen,
  onRefresh,
  onCreateFolder,
  onMove,
  onDelete,
}: {
  state: SidebarContextMenuState | null
  canOrganize: boolean
  pending: boolean
  onClose: () => void
  onOpen: (item: MailMenuItem) => void
  onRefresh: () => void
  onCreateFolder: () => void
  onMove: (item: MailMenuItem, action: "top" | "up" | "down" | "bottom") => void
  onDelete: (item: MailMenuItem) => void
}) {
  useUiLanguage()

  React.useEffect(() => {
    if (!state) return
    const close = () => onClose()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("pointerdown", close)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [state, onClose])

  if (!state) return null
  const item = state.item
  const customFolder = item.type === "folder" && item.custom
  const position = contextMenuPosition(state.x, state.y)
  const itemClass = "h-auto w-full justify-start rounded px-2 py-1.5 text-left font-normal"
  return (
    <div
      className="fixed z-[110] w-48 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      role="menu"
    >
      <Button type="button" variant="ghost" className={itemClass} onClick={() => onOpen(item)}>
        <Inbox className="h-4 w-4" />
        {uiText("打开")}
      </Button>
      <Button type="button" variant="ghost" className={itemClass} onClick={onRefresh}>
        <RefreshCcw className="h-4 w-4" />
        {uiText("刷新")}
      </Button>
      {canOrganize && (
        <Button type="button" variant="ghost" className={itemClass} onClick={onCreateFolder}>
          <Plus className="h-4 w-4" />
          {uiText("新建文件夹")}
        </Button>
      )}
      {canOrganize && customFolder && (
        <>
          <div className="my-1 h-px bg-border" />
          <Button
            type="button"
            variant="ghost"
            className={itemClass}
            disabled={pending}
            onClick={() => onMove(item, "top")}
          >
            <ArrowLeft className="h-4 w-4 rotate-90" />
            {uiText("移到最上")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={itemClass}
            disabled={pending}
            onClick={() => onMove(item, "up")}
          >
            <ChevronDown className="h-4 w-4 rotate-180" />
            {uiText("上移一位")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={itemClass}
            disabled={pending}
            onClick={() => onMove(item, "down")}
          >
            <ChevronDown className="h-4 w-4" />
            {uiText("下移一位")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={itemClass}
            disabled={pending}
            onClick={() => onMove(item, "bottom")}
          >
            <ArrowLeft className="h-4 w-4 -rotate-90" />
            {uiText("移到最下")}
          </Button>
          <div className="my-1 h-px bg-border" />
          <Button
            type="button"
            variant="ghost"
            className={cn(
              itemClass,
              "text-destructive hover:bg-destructive/10 hover:text-destructive"
            )}
            onClick={() => onDelete(item)}
          >
            <Trash2 className="h-4 w-4" />
            {uiText("删除文件夹")}
          </Button>
        </>
      )}
    </div>
  )
}

function MessageContextMenu({
  starredView = false,
  state,
  labels,
  folders,
  canSend,
  canOrganize,
  canManageLabels,
  labelPending,
  onClose,
  onAction,
  onMoveToFolder,
  onToggleLabel,
}: {
  starredView?: boolean
  state: MessageContextMenuState | null
  labels: MailLabel[]
  folders: MailFolder[]
  canSend: boolean
  canOrganize: boolean
  canManageLabels: boolean
  labelPending: boolean
  onClose: () => void
  onAction: (
    action:
      "open" | "reply" | "forward" | "read" | "star" | "archive" | "trash" | "spam" | "delete",
    message: MailMessage
  ) => void
  onMoveToFolder: (message: MailMessage, folderName: string) => void
  onToggleLabel: (message: MailMessage, label: MailLabel) => void
}) {
  useUiLanguage()

  React.useEffect(() => {
    if (!state) return
    const close = () => onClose()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("pointerdown", close)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [state, onClose])

  if (!state) return null
  const { message } = state
  const position = contextMenuPosition(state.x, state.y)
  const draft = message.folder === "Drafts"
  const policy = mailActionPolicy(message.folder, starredView)
  const itemClass = "h-auto w-full justify-start rounded-sm px-3 py-2 text-left font-normal"

  function item(
    label: string,
    icon: React.ReactNode,
    action: Parameters<typeof onAction>[0],
    destructive = false
  ) {
    return (
      <Button
        type="button"
        variant="ghost"
        className={cn(itemClass, destructive && "text-destructive hover:text-destructive")}
        onClick={() => onAction(action, message)}
      >
        {icon}
        <span>{uiText(label)}</span>
      </Button>
    )
  }
  function toggleLabel(label: MailLabel) {
    onToggleLabel(message, label)
    onClose()
  }
  function moveToFolder(folderName: string) {
    onMoveToFolder(message, folderName)
    onClose()
  }
  const movableFolders = folders.filter(
    (folder) => folder.name !== message.folder && folder.name !== "Drafts"
  )

  return (
    <div
      className="fixed z-[110] w-52 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
      style={{ left: position.x, top: position.y }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      role="menu"
    >
      {item(
        draft ? uiText("编辑草稿") : uiText("打开邮件"),
        draft ? <PencilLine className="h-4 w-4" /> : <Mail className="h-4 w-4" />,
        "open"
      )}
      {!draft && canSend && (
        <>
          {item(uiText("回复"), <Reply className="h-4 w-4" />, "reply")}
          {item(uiText("转发"), <Forward className="h-4 w-4" />, "forward")}
        </>
      )}
      {!draft && canOrganize && (
        <>
          <div className="-mx-1 my-1 h-px bg-border" />
          {policy.read &&
            item(
              message.isRead ? uiText("标为未读") : uiText("标为已读"),
              <MailCheck className="h-4 w-4" />,
              "read"
            )}
          {policy.star &&
            item(
              message.isStarred ? uiText("取消星标") : uiText("添加星标"),
              <Star
                className={cn("h-4 w-4", message.isStarred && "fill-yellow-400 text-yellow-500")}
              />,
              "star"
            )}
          {policy.archive &&
            item(
              message.folder === "Archive" ? uiText("取消归档") : uiText("归档"),
              <Archive className="h-4 w-4" />,
              "archive"
            )}
          {policy.move &&
            message.folder !== "Trash" &&
            item(uiText("移入回收站"), <Trash2 className="h-4 w-4" />, "trash")}
          {policy.move &&
            message.folder !== "Spam" &&
            item(uiText("移入垃圾邮件"), <Trash2 className="h-4 w-4" />, "spam")}
        </>
      )}
      {policy.move && canOrganize && movableFolders.length > 0 && (
        <>
          <div className="-mx-1 my-1 h-px bg-border" />
          <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
            {uiText("移动到")}
          </div>
          <div className="max-h-44 overflow-y-auto">
            {movableFolders.map((folder) => (
              <Button
                key={folder.id}
                type="button"
                variant="ghost"
                className={itemClass}
                onClick={() => moveToFolder(folder.name)}
              >
                {folderIcons[folder.role] || <Inbox className="h-4 w-4" />}
                <span className="min-w-0 flex-1 truncate text-left">
                  {folderLabels[folder.name] ? uiText(folderLabels[folder.name]) : folder.name}
                </span>
                {folder.totalCount > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {uiText("{0}", [folder.totalCount])}
                  </span>
                )}
              </Button>
            ))}
          </div>
        </>
      )}
      {policy.labels && canManageLabels && labels.length > 0 && (
        <>
          <div className="-mx-1 my-1 h-px bg-border" />
          <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
            {uiText("标签")}
          </div>
          <div className="max-h-44 overflow-y-auto">
            {labels.map((label) => {
              const active = (message.labels || []).some((item) => item.id === label.id)
              const colors = generateLabelColor(label.name)
              return (
                <Button
                  key={label.id}
                  type="button"
                  variant="ghost"
                  className={itemClass}
                  disabled={labelPending}
                  onClick={() => toggleLabel(label)}
                >
                  <Check className={cn("h-4 w-4", active ? "opacity-100" : "opacity-0")} />
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: colors.backgroundColor }}
                  />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {active ? uiText("移除 {0}", [label.name]) : label.name}
                  </span>
                </Button>
              )
            })}
          </div>
        </>
      )}
      {canOrganize && (
        <>
          <div className="-mx-1 my-1 h-px bg-border" />
          {item(uiText("删除"), <Trash2 className="h-4 w-4" />, "delete", true)}
        </>
      )}
    </div>
  )
}

function contextMenuPosition(x: number, y: number) {
  const width = 208
  const height = 312
  const padding = 8
  const maxX = Math.max(padding, window.innerWidth - width - padding)
  const maxY = Math.max(padding, window.innerHeight - height - padding)
  return { x: Math.min(Math.max(x, padding), maxX), y: Math.min(Math.max(y, padding), maxY) }
}

function CreateFolderDialog({
  open,
  pending,
  onOpenChange,
  onCreate,
}: {
  open: boolean
  pending: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string) => void
}) {
  useUiLanguage()

  const [name, setName] = React.useState("")
  React.useEffect(() => {
    if (open) setName("")
  }, [open])
  const trimmed = name.trim()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(92vw,28rem)] max-w-none">
        <DialogHeader>
          <DialogTitle>{uiText("新建文件夹")}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (trimmed) onCreate(trimmed)
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="new-folder-name">{uiText("文件夹名称")}</Label>
            <Input
              id="new-folder-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={uiText("例如：客户、账单、项目归档")}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {uiText("取消")}
            </Button>
            <Button disabled={!trimmed || pending}>
              {pending ? uiText("创建中...") : uiText("创建")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function MailPagination({
  pageIndex,
  pageSize,
  itemCount,
  totalCount,
  hasPreviousPage,
  hasNextPage,
  loading,
  onPageSizeChange,
  onPreviousPage,
  onNextPage,
}: {
  pageIndex: number
  pageSize: MailPageSize
  itemCount: number
  totalCount?: number
  hasPreviousPage: boolean
  hasNextPage: boolean
  loading: boolean
  onPageSizeChange: (size: MailPageSize) => void
  onPreviousPage: () => void
  onNextPage: () => void
}) {
  useUiLanguage()

  const pageNumber = pageIndex + 1
  const totalPages =
    typeof totalCount === "number" ? Math.max(1, Math.ceil(totalCount / pageSize)) : undefined
  const rangeStart = itemCount > 0 ? pageIndex * pageSize + 1 : 0
  const rangeEnd =
    itemCount > 0 ? Math.min(totalCount ?? Number.MAX_SAFE_INTEGER, rangeStart + itemCount - 1) : 0
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t bg-background px-3 py-2 text-xs text-muted-foreground">
      <div className="min-w-0 break-words">
        {typeof totalCount === "number"
          ? totalCount === 0
            ? uiText("共 0 封邮件")
            : uiText("共 {0} 封 · 本页第 {1}–{2} 封", [totalCount, rangeStart, rangeEnd])
          : uiText("第 {0} 页", [pageNumber])}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="hidden whitespace-nowrap min-[420px]:inline">{uiText("每页")}</span>
        <Select
          value={String(pageSize)}
          onValueChange={(value) => onPageSizeChange(Number(value) as MailPageSize)}
          disabled={loading}
        >
          <SelectTrigger
            className="h-8 w-[68px] bg-background px-2"
            aria-label={uiText("每页邮件数")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="20">20</SelectItem>
            <SelectItem value="30">30</SelectItem>
            <SelectItem value="50">50</SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          disabled={!hasPreviousPage || loading}
          onClick={onPreviousPage}
          title={uiText("上一页")}
          aria-label={uiText("上一页")}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="min-w-10 whitespace-nowrap text-center text-foreground">
          {uiText("{0}", [pageNumber])}
          {totalPages ? ` / ${totalPages}` : ""}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          disabled={!hasNextPage || loading}
          onClick={onNextPage}
          title={uiText("下一页")}
          aria-label={uiText("下一页")}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

function CompactMailView({
  selecting,
  onToggleSelection,
  starredView,
  title,
  icon,
  messages,
  pageItemCount,
  total,
  selectedIds,
  allSelected,
  someSelected,
  loading,
  loadFailure,
  pageIndex,
  pageSize,
  hasPreviousPage,
  hasNextPage,
  pageLoading,
  emptyMessage,
  selectedId,
  selected,
  threadMessages,
  detailLoading,
  labels,
  labelPending,
  onSelect,
  onSelectAll,
  onToggleSelected,
  scheduledDraftIds,
  onPageSizeChange,
  onPreviousPage,
  onNextPage,
  onCloseReader,
  onStar,
  onReply,
  onForward,
  onSendTimeline,
  onArchive,
  onDelete,
  onToggleRead,
  onAddLabel,
  onRemoveLabel,
  bulkPending,
  onBulkAction,
  onContextMenu,
  canSend,
  canOrganize,
  canManageLabels,
  canDownloadAttachments,
  language,
}: {
  selecting: boolean
  onToggleSelection: () => void
  starredView?: boolean
  title: string
  icon?: React.ReactNode
  messages: MailMessage[]
  pageItemCount: number
  total?: number
  selectedIds: string[]
  allSelected: boolean
  someSelected: boolean
  loading: boolean
  loadFailure: React.ReactNode
  pageIndex: number
  pageSize: MailPageSize
  hasPreviousPage: boolean
  hasNextPage: boolean
  pageLoading: boolean
  emptyMessage: string
  selectedId: string | null
  selected?: MailMessage
  threadMessages: MailMessage[]
  detailLoading: boolean
  labels: MailLabel[]
  labelPending: boolean
  onSelect: (id: string | null) => void
  onSelectAll: (checked: boolean) => void
  onToggleSelected: (id: string, checked: boolean) => void
  scheduledDraftIds: Set<string>
  onPageSizeChange: (size: MailPageSize) => void
  onPreviousPage: () => void
  onNextPage: () => void
  onCloseReader: () => void
  onStar: (message: MailMessage) => void
  onReply: (message: MailMessage) => void
  onForward: (message: MailMessage) => void
  onSendTimeline: (message: MailMessage) => void
  onArchive: (message: MailMessage) => void
  onDelete: (message: MailMessage) => void
  onToggleRead: (message: MailMessage) => void
  onAddLabel: (message: MailMessage, label: MailLabel) => void
  onRemoveLabel: (message: MailMessage, labelId: string) => void
  bulkPending: boolean
  onBulkAction: (action: BulkAction) => void
  onContextMenu: (event: React.MouseEvent, message: MailMessage) => void
  canSend: boolean
  canOrganize: boolean
  canManageLabels: boolean
  canDownloadAttachments: boolean
  language: Language
}) {
  useUiLanguage()

  const selectedIndex = selectedId ? messages.findIndex((message) => message.id === selectedId) : -1
  const previousMessage = selectedIndex > 0 ? messages[selectedIndex - 1] : undefined
  const nextMessage =
    selectedIndex >= 0 && selectedIndex < messages.length - 1
      ? messages[selectedIndex + 1]
      : undefined

  if (selectedId) {
    return (
      <CompactMessageDetail
        starredView={starredView}
        selected={selected}
        threadMessages={threadMessages}
        loading={detailLoading}
        labels={labels}
        labelPending={labelPending}
        previousMessage={previousMessage}
        nextMessage={nextMessage}
        onBack={onCloseReader}
        onSelect={onSelect}
        onStar={onStar}
        onReply={onReply}
        onForward={onForward}
        onSendTimeline={onSendTimeline}
        onArchive={onArchive}
        onDelete={onDelete}
        onToggleRead={onToggleRead}
        onAddLabel={onAddLabel}
        onRemoveLabel={onRemoveLabel}
        canSend={canSend}
        canOrganize={canOrganize}
        canManageLabels={canManageLabels}
        canDownloadAttachments={canDownloadAttachments}
        language={language}
      />
    )
  }

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {canOrganize && (
            <MailSelectionControl
              selecting={selecting}
              allSelected={allSelected}
              someSelected={someSelected}
              disabled={bulkPending || messages.length === 0}
              onToggle={onToggleSelection}
              onSelectAll={onSelectAll}
            />
          )}
          <div className="flex min-w-0 items-center gap-2 text-base font-semibold">
            {icon}
            <span className="truncate">{title}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {selectedIds.length > 0 ? (
            <>
              <span className="hidden text-sm text-muted-foreground min-[380px]:inline">
                {uiText("已选 {0} 封", [selectedIds.length])}
              </span>
              {canOrganize && (
                <BulkActionMenu
                  pending={bulkPending}
                  messages={messages.filter((message) => selectedIds.includes(message.id))}
                  starredView={starredView}
                  onAction={onBulkAction}
                />
              )}
            </>
          ) : (
            <div className="text-sm text-muted-foreground">
              {typeof total === "number"
                ? uiText("{0} / {1} 封", [messages.length, total])
                : uiText("{0} 封", [messages.length])}
            </div>
          )}
        </div>
      </div>
      <ScrollArea
        key={`compact-mail-page-${pageIndex}`}
        className="min-h-0 min-w-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block"
      >
        {loadFailure}
        {loading && <MailListLoading />}
        {messages.map((message) => (
          <CompactMessageRow
            key={message.id}
            message={message}
            starredView={starredView}
            selecting={selecting}
            active={selectedId === message.id}
            checked={selectedIds.includes(message.id)}
            scheduled={scheduledDraftIds.has(message.id)}
            onCheckedChange={(checked) => onToggleSelected(message.id, checked)}
            onClick={() =>
              selecting
                ? onToggleSelected(message.id, !selectedIds.includes(message.id))
                : onSelect(message.id)
            }
            onContextMenu={(event) => onContextMenu(event, message)}
            onStar={() => onStar(message)}
            onArchive={() => onArchive(message)}
            onDelete={() => onDelete(message)}
            canOrganize={canOrganize}
          />
        ))}
        {!loading && !loadFailure && messages.length === 0 && (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {uiText(emptyMessage)}
          </div>
        )}
      </ScrollArea>
      <MailPagination
        pageIndex={pageIndex}
        pageSize={pageSize}
        itemCount={pageItemCount}
        totalCount={total}
        hasPreviousPage={hasPreviousPage}
        hasNextPage={hasNextPage}
        loading={pageLoading}
        onPageSizeChange={onPageSizeChange}
        onPreviousPage={onPreviousPage}
        onNextPage={onNextPage}
      />
    </div>
  )
}

function CompactMessageDetail({
  starredView = false,
  selected,
  threadMessages,
  loading,
  labels,
  labelPending,
  previousMessage,
  nextMessage,
  onBack,
  onSelect,
  onStar,
  onReply,
  onForward,
  onSendTimeline,
  onArchive,
  onDelete,
  onToggleRead,
  onAddLabel,
  onRemoveLabel,
  canSend,
  canOrganize,
  canManageLabels,
  canDownloadAttachments,
  language,
}: {
  starredView?: boolean
  selected?: MailMessage
  threadMessages: MailMessage[]
  loading: boolean
  labels: MailLabel[]
  labelPending: boolean
  previousMessage?: MailMessage
  nextMessage?: MailMessage
  onBack: () => void
  onSelect: (id: string | null) => void
  onStar: (message: MailMessage) => void
  onReply: (message: MailMessage) => void
  onForward: (message: MailMessage) => void
  onSendTimeline: (message: MailMessage) => void
  onArchive: (message: MailMessage) => void
  onDelete: (message: MailMessage) => void
  onToggleRead: (message: MailMessage) => void
  onAddLabel: (message: MailMessage, label: MailLabel) => void
  onRemoveLabel: (message: MailMessage, labelId: string) => void
  canSend: boolean
  canOrganize: boolean
  canManageLabels: boolean
  canDownloadAttachments: boolean
  language: Language
}) {
  useUiLanguage()

  const policy = mailActionPolicy(selected?.folder || "", starredView)
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <div className="shrink-0 border-b px-3 py-2 sm:px-4">
        <div className="flex min-h-10 items-center gap-2 sm:hidden">
          <Button variant="ghost" size="icon" onClick={onBack} aria-label={uiText("返回")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1 truncate text-sm font-semibold">
            {selected?.subject || uiText("邮件详情")}
          </div>
          <Button
            variant="ghost"
            size="icon"
            disabled={!previousMessage}
            onClick={() => previousMessage && onSelect(previousMessage.id)}
            aria-label={uiText("上一封")}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={!nextMessage}
            onClick={() => nextMessage && onSelect(nextMessage.id)}
            aria-label={uiText("下一封")}
          >
            <ArrowLeft className="h-4 w-4 rotate-180" />
          </Button>
          {selected && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={uiText("更多操作")}>
                  <Ellipsis className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {selected.folder === "Drafts" ? (
                  <DropdownMenuItem onSelect={() => onSelect(selected.id)}>
                    <PencilLine className="h-4 w-4" />
                    {uiText("编辑草稿")}
                  </DropdownMenuItem>
                ) : (
                  <>
                    {canSend && (
                      <DropdownMenuItem onSelect={() => onReply(selected)}>
                        <Reply className="h-4 w-4" />
                        {uiText("回复")}
                      </DropdownMenuItem>
                    )}
                    {canSend && (
                      <DropdownMenuItem onSelect={() => onForward(selected)}>
                        <Forward className="h-4 w-4" />
                        {uiText("转发")}
                      </DropdownMenuItem>
                    )}
                    {selected.sendQueueId && (
                      <DropdownMenuItem onSelect={() => onSendTimeline(selected)}>
                        <History className="h-4 w-4" />
                        {uiText("投递时间线")}
                      </DropdownMenuItem>
                    )}
                    {canOrganize && policy.archive && (
                      <DropdownMenuItem onSelect={() => onArchive(selected)}>
                        <Archive className="h-4 w-4" />
                        {selected.folder === "Archive" ? uiText("取消归档") : uiText("归档")}
                      </DropdownMenuItem>
                    )}
                    {canOrganize && policy.read && (
                      <DropdownMenuItem onSelect={() => onToggleRead(selected)}>
                        <MailCheck className="h-4 w-4" />
                        {selected.isRead ? uiText("标为未读") : uiText("标为已读")}
                      </DropdownMenuItem>
                    )}
                    {canOrganize && policy.star && (
                      <DropdownMenuItem onSelect={() => onStar(selected)}>
                        <Star
                          className={cn(
                            "h-4 w-4",
                            selected.isStarred && "fill-yellow-400 text-yellow-500"
                          )}
                        />
                        {selected.isStarred ? uiText("取消星标") : uiText("添加星标")}
                      </DropdownMenuItem>
                    )}
                  </>
                )}
                {canOrganize && (
                  <DropdownMenuItem
                    onSelect={() => onDelete(selected)}
                    className="text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                    {uiText("删除")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <div className="hidden min-h-10 items-center justify-between gap-3 sm:flex">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={onBack}>
              <ArrowLeft className="h-4 w-4" />
              {uiText("返回")}
            </Button>
            {selected?.folder === "Drafts" ? (
              <Button variant="outline" size="sm" onClick={() => onSelect(selected.id)}>
                <PencilLine className="h-4 w-4" />
                {uiText("编辑草稿")}
              </Button>
            ) : (
              <>
                {selected && canSend && (
                  <Button variant="outline" size="sm" onClick={() => onReply(selected)}>
                    <Reply className="h-4 w-4" />
                    {uiText("回复")}
                  </Button>
                )}
                {selected && canSend && (
                  <Button variant="outline" size="sm" onClick={() => onForward(selected)}>
                    <Forward className="h-4 w-4" />
                    {uiText("转发")}
                  </Button>
                )}
                {selected?.sendQueueId && (
                  <Button variant="outline" size="sm" onClick={() => onSendTimeline(selected)}>
                    <History className="h-4 w-4" />
                    {uiText("投递时间线")}
                  </Button>
                )}
                {selected && canOrganize && policy.archive && (
                  <Button variant="outline" size="sm" onClick={() => onArchive(selected)}>
                    {selected.folder === "Archive" ? uiText("取消归档") : uiText("归档")}
                  </Button>
                )}
                {selected && canOrganize && policy.read && (
                  <Button variant="outline" size="sm" onClick={() => onToggleRead(selected)}>
                    <MailCheck className="h-4 w-4" />
                    {selected.isRead ? uiText("标为未读") : uiText("标为已读")}
                  </Button>
                )}
                {selected && canOrganize && policy.star && (
                  <Button variant="outline" size="sm" onClick={() => onStar(selected)}>
                    <Star
                      className={cn(
                        "h-4 w-4",
                        selected.isStarred && "fill-yellow-400 text-yellow-500"
                      )}
                    />
                    {selected.isStarred ? uiText("取消星标") : uiText("添加星标")}
                  </Button>
                )}
              </>
            )}
            {selected && canOrganize && (
              <Button variant="outline" size="sm" onClick={() => onDelete(selected)}>
                <Trash2 className="h-4 w-4" />
                {uiText("删除")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={!previousMessage}
              onClick={() => previousMessage && onSelect(previousMessage.id)}
            >
              {uiText("上一封")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!nextMessage}
              onClick={() => nextMessage && onSelect(nextMessage.id)}
            >
              {uiText("下一封")}
            </Button>
          </div>
        </div>
      </div>
      {loading && (
        <div className="space-y-4 p-8">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-1/3" />
          <Separator />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {!loading && !selected && (
        <div className="grid flex-1 place-items-center text-sm text-muted-foreground">
          {uiText("邮件不存在")}
        </div>
      )}
      {selected && (
        <ScrollArea className="min-h-0 min-w-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
          <div className="w-full min-w-0 px-4 py-4 sm:px-8 sm:py-6">
            <div className="space-y-5 border-b pb-5">
              <div className="flex items-start gap-3">
                <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">
                  {selected.subject}
                </h1>
                {canOrganize && policy.star && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={selected.isStarred ? uiText("取消星标") : uiText("添加星标")}
                    className="text-muted-foreground hover:text-yellow-500"
                    onClick={() => onStar(selected)}
                  >
                    <Star
                      className={cn(
                        "h-5 w-5",
                        selected.isStarred && "fill-yellow-400 text-yellow-500"
                      )}
                    />
                  </Button>
                )}
              </div>
              <MessageMetaPanel
                message={selected}
                {...(canManageLabels && policy.labels
                  ? {
                      availableLabels: labels,
                      onAddLabel: (label: MailLabel) => onAddLabel(selected, label),
                      onRemoveLabel: (labelId: string) => onRemoveLabel(selected, labelId),
                      labelPending,
                    }
                  : {})}
              />
            </div>
            <div className="py-6 sm:py-8">
              {threadMessages.length > 1 && (
                <div className="mb-5 rounded-lg border bg-muted/20 p-3">
                  <div className="mb-2 text-sm font-medium">
                    {uiText("同会话邮件 ({0})", [threadMessages.length])}
                  </div>
                  <div className="space-y-1">
                    {threadMessages
                      .filter((item) => item.id !== selected.id)
                      .map((item) => (
                        <Button
                          type="button"
                          variant="ghost"
                          key={item.id}
                          onClick={() => onSelect(item.id)}
                          className="h-auto w-full justify-start truncate px-2 py-1 text-left text-sm font-normal"
                        >
                          {item.subject || uiText("(无主题)")}{" "}
                          <span className="ml-1 text-muted-foreground">
                            {formatDate(item.receivedAt)}
                          </span>
                        </Button>
                      ))}
                  </div>
                </div>
              )}
              <TranslatableMailBody message={selected} language={language} />
              {selected.attachments && selected.attachments.length > 0 && (
                <div className="mt-8 rounded-lg border p-4">
                  <div className="mb-3 font-medium">{uiText("附件")}</div>
                  <div className="space-y-2">
                    {selected.attachments.map((a) => (
                      <MailAttachment
                        key={`${selected.id}-${a.id}`}
                        {...a}
                        href={attachmentHref(selected, a.id)}
                        sizeLabel={formatBytes(a.sizeBytes)}
                        allowed={canDownloadAttachments}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </ScrollArea>
      )}
    </div>
  )
}

function TranslatableMailBody({ message, language }: { message: MailMessage; language: Language }) {
  useUiLanguage()

  const [translatedText, setTranslatedText] = React.useState("")
  const [translatedHtml, setTranslatedHtml] = React.useState("")
  const [showTranslated, setShowTranslated] = React.useState(false)
  const [truncated, setTruncated] = React.useState(false)
  const { toast } = useToast()
  const targetLanguage = normalizeTranslationLanguage(language)
  const sourceText = React.useMemo(
    () => (message.bodyText || stripHtml(message.bodyHtml || message.snippet || "")).trim(),
    [message.bodyHtml, message.bodyText, message.snippet]
  )
  const shouldShow = targetLanguage && shouldOfferMessageTranslation(sourceText, language)
  const translatedMessage = React.useMemo<MailMessage>(
    () => ({ ...message, bodyText: translatedText, bodyHtml: translatedHtml }),
    [message, translatedHtml, translatedText]
  )
  const {
    mutate: translate,
    reset: resetTranslation,
    isPending: translationPending,
  } = useMutation({
    mutationFn: () =>
      message.externalAccountId
        ? api.translateExternalMessage(message.externalAccountId, message.id, targetLanguage!)
        : api.translateMessage(message.id, targetLanguage!),
    onSuccess: (result) => {
      setTranslatedText(result.translatedText)
      setTranslatedHtml(result.translatedHtml || "")
      setTruncated(result.truncated)
      setShowTranslated(true)
    },
    onError: (error) =>
      toast({
        title: "翻译失败",
        description: errorMessage(error),
      }),
  })

  React.useEffect(() => {
    setTranslatedText("")
    setTranslatedHtml("")
    setShowTranslated(false)
    setTruncated(false)
    resetTranslation()
  }, [language, message.id, resetTranslation])

  return (
    <>
      {(shouldShow || translatedText) && (
        <div className="mb-4 rounded-lg border bg-muted/30 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-muted-foreground">
              {translatedText
                ? uiText("已翻译为 {0}，当前{1}", [
                    uiText(translationTargetLabel(language)),
                    showTranslated ? "显示译文" : "显示原文",
                  ])
                : uiText("检测到邮件可能不是当前语言，可翻译为 {0}", [
                    translationTargetLabel(language),
                  ])}
              {truncated && <span className="ml-1">{uiText("（内容较长，仅翻译前半部分）")}</span>}
            </div>
            <div className="flex items-center gap-2">
              {translatedText && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowTranslated((value) => !value)}
                >
                  {showTranslated ? uiText("显示原文") : uiText("显示译文")}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={translationPending}
                onClick={() => translate()}
              >
                {translationPending
                  ? uiText("翻译中...")
                  : translatedText
                    ? uiText("重新翻译")
                    : uiText("翻译")}
              </Button>
            </div>
          </div>
        </div>
      )}
      {translatedText && showTranslated ? (
        <MailHtmlFrame
          bodyHtml={translatedMessage.bodyHtml}
          bodyText={translatedMessage.bodyText}
        />
      ) : (
        <MailHtmlFrame bodyHtml={message.bodyHtml} bodyText={message.bodyText} />
      )}
    </>
  )
}

function normalizeTranslationLanguage(language: Language) {
  if (language === "zh-CN") return "zh-CN"
  if (language === "zh-TW") return "zh-TW"
  if (language === "en") return "en"
  return ""
}

function translationTargetLabel(language: Language) {
  if (language === "zh-CN") return "简体中文"
  if (language === "zh-TW") return "繁體中文"
  return "English"
}

function shouldOfferMessageTranslation(text: string, language: Language) {
  if (!text.trim()) return false
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length
  const latinCount = (text.match(/[a-zA-Z]/g) || []).length
  if (language === "zh-CN" || language === "zh-TW")
    return latinCount > 80 && latinCount > cjkCount * 3
  if (language === "en") return cjkCount > 20
  return false
}

function CompactMessageRow({
  message,
  starredView,
  selecting,
  active,
  checked,
  scheduled,
  onCheckedChange,
  onClick,
  onContextMenu,
  onStar,
  onArchive,
  onDelete,
  canOrganize,
}: {
  message: MailMessage
  starredView?: boolean
  selecting?: boolean
  active: boolean
  checked: boolean
  scheduled?: boolean
  onCheckedChange: (checked: boolean) => void
  onClick: () => void
  onContextMenu: (event: React.MouseEvent) => void
  onStar: () => void
  onArchive: () => void
  onDelete: () => void
  canOrganize: boolean
}) {
  useUiLanguage()

  const visibleLabels = (message.labels || []).slice(0, 2)
  const hiddenLabelCount = Math.max((message.labels?.length || 0) - visibleLabels.length, 0)
  const senderName = senderDisplayName(message)
  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn(
        "min-w-0 cursor-pointer border-b px-3 py-3 text-sm transition-colors hover:bg-accent/50 sm:grid sm:items-center sm:gap-2 sm:px-4 sm:py-2",
        canOrganize
          ? selecting
            ? "sm:grid-cols-[32px_28px_minmax(140px,220px)_minmax(0,1fr)_104px_100px]"
            : "sm:grid-cols-[28px_minmax(140px,220px)_minmax(0,1fr)_104px_100px]"
          : "sm:grid-cols-[28px_minmax(140px,220px)_minmax(0,1fr)_104px]",
        active && "bg-accent",
        !message.isRead && "font-semibold"
      )}
    >
      <div className="flex min-w-0 gap-3 sm:contents">
        {canOrganize && selecting && (
          <Checkbox
            aria-label={uiText("选择邮件")}
            checked={checked}
            onCheckedChange={(value) => onCheckedChange(value === true)}
            onClick={(event) => event.stopPropagation()}
            className="mt-1.5 shrink-0 sm:mt-0"
          />
        )}
        {message.isRead ? (
          <MailCheck className="mt-1.5 h-4 w-4 shrink-0 text-muted-foreground/70 sm:mt-0" />
        ) : (
          <Mail className="mt-1.5 h-4 w-4 shrink-0 fill-yellow-200 text-yellow-500 sm:mt-0" />
        )}
        <div className="min-w-0 flex-1 sm:contents">
          <div className="flex min-w-0 items-center justify-between gap-2 sm:block">
            <div className="min-w-0 truncate" title={senderTitle(message)}>
              {senderName}
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:hidden">
              <span className="text-xs text-muted-foreground">
                {formatDate(message.receivedAt)}
              </span>
              {canOrganize && (
                <MailRowActions
                  folder={message.folder}
                  starredView={starredView}
                  starred={message.isStarred}
                  onArchive={onArchive}
                  onDelete={onDelete}
                  onStar={onStar}
                />
              )}
            </div>
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:mt-0 sm:flex-nowrap">
            <span className="min-w-0 max-w-full truncate font-medium">{message.subject}</span>
            {(message.threadCount || 0) > 1 && (
              <Badge
                variant="outline"
                className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal text-muted-foreground"
                title={uiText("会话邮件数")}
              >
                {uiText("会话 {0} 封", [message.threadCount || 0])}
              </Badge>
            )}
            <span className="hidden min-w-0 truncate text-muted-foreground sm:block">
              {message.snippet}
            </span>
            {scheduled && (
              <Badge
                variant="secondary"
                className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal"
              >
                {uiText("已定时")}
              </Badge>
            )}
            {visibleLabels.map((label) => (
              <MailLabelBadge key={label.id} label={label} />
            ))}
            {hiddenLabelCount > 0 && (
              <Badge
                variant="outline"
                className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal text-muted-foreground"
              >
                +{uiText("{0}", [hiddenLabelCount])}
              </Badge>
            )}
            {message.hasAttachments && (
              <Paperclip className="h-3 w-3 shrink-0 text-muted-foreground" />
            )}
          </div>
          <div className="mt-1 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
            {message.snippet}
          </div>
        </div>
      </div>
      <div className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
        {formatDate(message.receivedAt)}
      </div>
      {canOrganize && (
        <MailRowActions
          folder={message.folder}
          starredView={starredView}
          starred={message.isStarred}
          onArchive={onArchive}
          onDelete={onDelete}
          onStar={onStar}
          className="hidden sm:flex"
        />
      )}
    </div>
  )
}

function NewLabelButton({
  collapsed,
  pending,
  onCreate,
  editing,
  onEditingChange,
}: {
  collapsed: boolean
  pending: boolean
  onCreate: (name: string) => void
  editing?: boolean
  onEditingChange?: (v: boolean) => void
}) {
  useUiLanguage()

  const [internalEditing, setInternalEditing] = React.useState(false)
  const isEditing = editing ?? internalEditing
  const setEditingState = onEditingChange ?? setInternalEditing
  const [value, setValue] = React.useState("")
  if (collapsed) {
    return (
      <SidebarMenuButton className="justify-center px-0" onClick={() => setEditingState(true)}>
        <Plus className="h-4 w-4" />
      </SidebarMenuButton>
    )
  }
  if (isEditing) {
    return (
      <form
        className="px-2 py-1"
        onSubmit={(event) => {
          event.preventDefault()
          const name = value.trim()
          if (!name) return
          onCreate(name)
          setValue("")
          setEditingState(false)
        }}
      >
        <Input
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => {
            if (!value.trim()) setEditingState(false)
          }}
          placeholder={uiText("新建标签")}
          disabled={pending}
        />
      </form>
    )
  }
  return (
    <SidebarMenuButton className="text-muted-foreground" onClick={() => setEditingState(true)}>
      <Plus className="h-4 w-4" />
      <span>{uiText("新建标签")}</span>
    </SidebarMenuButton>
  )
}

function AccountHeader({
  collapsed,
  name,
  email,
  darkMode,
  onToggleTheme,
  onSettings,
}: {
  collapsed: boolean
  name: string
  email?: string
  darkMode: boolean
  onToggleTheme: () => void
  onSettings: () => void
}) {
  useUiLanguage()

  const displayName = cleanAccountName(name, email)
  if (collapsed) {
    return (
      <div className="flex justify-center">
        <Avatar className="size-8 rounded-full">
          <AvatarFallback className="bg-primary text-xs font-semibold text-primary-foreground">
            {accountInitial(displayName, email)}
          </AvatarFallback>
        </Avatar>
      </div>
    )
  }
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Avatar className="size-8 rounded-full">
          <AvatarFallback className="bg-primary text-xs font-semibold text-primary-foreground">
            {accountInitial(displayName, email)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 text-sm">
          <div className="truncate text-sm font-semibold leading-5">{displayName}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 rounded-md text-muted-foreground"
          onClick={onToggleTheme}
        >
          {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
        <LanguageSelector />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 rounded-md text-muted-foreground"
          onClick={onSettings}
        >
          <Settings className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

function MailboxSwitcher({
  collapsed,
  mailboxes,
  selectedMailbox,
  onSelect,
}: {
  collapsed: boolean
  mailboxes: Mailbox[]
  selectedMailbox?: Mailbox
  onSelect: (mailboxId: string) => void
}) {
  useUiLanguage()

  const owned = mailboxes.filter((mailbox) => mailbox.access !== "read")
  const shared = mailboxes.filter((mailbox) => mailbox.access === "read")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className={cn(
            "h-9 min-w-0 flex-1 justify-start gap-2 rounded-md bg-background px-2 text-left font-normal",
            collapsed && "w-8 flex-none justify-center px-0"
          )}
        >
          <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {selectedMailbox?.address || uiText("当前邮箱")}
              </span>
              {selectedMailbox?.access === "read" && (
                <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                  {uiText("共享")}
                </Badge>
              )}
              <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {mailboxes.length === 0 && (
          <DropdownMenuItem disabled>{uiText("没有可用邮箱")}</DropdownMenuItem>
        )}
        {owned.length > 0 && (
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {uiText("我的邮箱")}
          </DropdownMenuLabel>
        )}
        {owned.map((mailbox) => (
          <DropdownMenuItem
            key={mailbox.id}
            onSelect={() => onSelect(mailbox.id)}
            className="gap-2"
          >
            <Check
              className={cn(
                "h-4 w-4",
                selectedMailbox?.id === mailbox.id ? "opacity-100" : "opacity-0"
              )}
            />
            <span className="min-w-0 flex-1 truncate font-medium">{mailbox.address}</span>
          </DropdownMenuItem>
        ))}
        {owned.length > 0 && shared.length > 0 && <DropdownMenuSeparator />}
        {shared.length > 0 && (
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {uiText("共享给我")}
          </DropdownMenuLabel>
        )}
        {shared.map((mailbox) => (
          <DropdownMenuItem
            key={mailbox.id}
            onSelect={() => onSelect(mailbox.id)}
            className="gap-2 py-2"
          >
            <Check
              className={cn(
                "h-4 w-4",
                selectedMailbox?.id === mailbox.id ? "opacity-100" : "opacity-0"
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{mailbox.address}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {uiText("来自 {0}", [mailbox.sharedBy])}
              </span>
            </span>
            <Badge variant="outline" className="shrink-0 text-[10px]">
              {uiText("只读")}
            </Badge>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function cleanAccountName(name: string, email?: string) {
  const value = name.trim()
  if (!value || (email && value.toLowerCase() === email.toLowerCase()))
    return email?.split("@")[0] || "用户"
  return value
}

function accountInitial(name: string, email?: string) {
  const source = cleanAccountName(name, email)
  const first = Array.from(source.trim())[0]
  return (first || "蓝").toUpperCase()
}

function senderDisplayName(message: MailMessage) {
  const fromName = decodeMimeHeader(message.fromName?.trim() || "")
  if (fromName) return fromName
  return displayNameFromAddress(message.from)
}

function displayNameFromAddress(value: string) {
  const text = decodeMimeHeader(value.trim())
  const namedAddress = text.match(/^"?([^"<]+?)"?\s*<[^>]+>$/)
  const name = namedAddress?.[1]?.trim()
  if (name) return name
  const address = text.match(/<([^>]+)>/)?.[1]?.trim() || text
  const localPart = address.split("@")[0]?.trim()
  return localPart || text || "未知发件人"
}

function senderTitle(message: MailMessage) {
  const name = decodeMimeHeader(message.fromName?.trim() || "")
  const from = decodeMimeHeader(message.from)
  return name ? `${name} <${from}>` : from
}

function senderAddress(message: MailMessage) {
  return (
    extractAddress(message.from) ||
    decodeMimeHeader(message.fromName?.trim() || "") ||
    "未知发件人地址"
  )
}

function extractAddress(value?: string) {
  const text = decodeMimeHeader((value || "").trim())
  if (!text) return ""
  const bracketAddress = text.match(/<([^>]+)>/)?.[1]?.trim()
  return bracketAddress || text
}

function cleanAddressList(items?: string[]) {
  return (items || []).map((item) => extractAddress(item)).filter(Boolean)
}

function sameMailTime(a?: string, b?: string) {
  if (!a || !b) return false
  const left = new Date(a).getTime()
  const right = new Date(b).getTime()
  return !Number.isNaN(left) && !Number.isNaN(right) && left === right
}

function MessageMetaPanel({
  message,
  availableLabels,
  onAddLabel,
  onRemoveLabel,
  labelPending,
}: {
  message: MailMessage
  availableLabels?: MailLabel[]
  onAddLabel?: (label: MailLabel) => void
  onRemoveLabel?: (labelId: string) => void
  labelPending?: boolean
}) {
  useUiLanguage()

  const fromName = senderDisplayName(message)
  const fromAddress = senderAddress(message)
  const to = cleanAddressList(message.to)
  const cc = cleanAddressList(message.cc)
  const bcc = cleanAddressList(message.bcc)
  const deliveredTo = extractAddress(message.recipientAddress || message.mailboxAddress || "")
  const showSentAt = Boolean(message.sentAt) && !sameMailTime(message.sentAt, message.receivedAt)
  const labels = message.labels || []

  return (
    <div className="space-y-3 rounded-xl border bg-muted/20 p-3 text-sm">
      <div className="flex min-w-0 items-start gap-3">
        <Avatar className="size-10 shrink-0 rounded-full">
          <AvatarFallback className="bg-primary text-sm font-semibold text-primary-foreground">
            {accountInitial(fromName, fromAddress)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1 space-y-2">
          <MessageMetaRow label={uiText("发件人")}>
            <span className="break-words font-medium text-foreground" title={senderTitle(message)}>
              {fromName}
            </span>
          </MessageMetaRow>
          <MessageMetaRow label={uiText("发件人地址")}>
            <span className="break-all">{fromAddress}</span>
          </MessageMetaRow>
          <MessageMetaRow label={uiText("收件人")}>
            <AddressList values={to} empty={uiText("未填写收件人")} />
          </MessageMetaRow>
          {cc.length > 0 && (
            <MessageMetaRow label={uiText("抄送")}>
              <AddressList values={cc} />
            </MessageMetaRow>
          )}
          {bcc.length > 0 && (
            <MessageMetaRow label={uiText("密送")}>
              <AddressList values={bcc} />
            </MessageMetaRow>
          )}
          {deliveredTo && (
            <MessageMetaRow label={uiText("投递邮箱")}>
              <span className="break-all">{deliveredTo}</span>
            </MessageMetaRow>
          )}
          {showSentAt && (
            <MessageMetaRow label={uiText("发送时间")}>
              <span>{formatDateTime(message.sentAt)}</span>
            </MessageMetaRow>
          )}
          <MessageMetaRow label={uiText("接收时间")}>
            <span>{formatDateTime(message.receivedAt)}</span>
          </MessageMetaRow>
          {availableLabels && onAddLabel && onRemoveLabel && (
            <MessageMetaRow label={uiText("标签")}>
              <div className="flex flex-wrap items-center gap-1.5">
                {labels.map((label) => {
                  const colors = generateLabelColor(label.name)
                  return (
                    <Badge
                      key={label.id}
                      variant="outline"
                      className="label-badge group/badge gap-1.5 rounded-md font-normal"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: colors.backgroundColor }}
                      />
                      <span>{label.name}</span>
                      <Button
                        variant="ghost"
                        size="icon"
                        type="button"
                        className="label-badge-delete -mr-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full opacity-0 transition-opacity hover:bg-muted group-hover/badge:opacity-100"
                        onClick={() => onRemoveLabel(label.id)}
                        disabled={labelPending}
                        aria-label={uiText("移除标签 {0}", [label.name])}
                      >
                        <X className="h-2.5 w-2.5" />
                      </Button>
                    </Badge>
                  )
                })}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      aria-label={uiText("添加标签")}
                    >
                      <Plus className="h-3 w-3" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-48">
                    {availableLabels.length === 0 && (
                      <DropdownMenuItem disabled>{uiText("请先在侧栏新建标签")}</DropdownMenuItem>
                    )}
                    {availableLabels.map((label) => {
                      const active = labels.some((l) => l.id === label.id)
                      const colors = generateLabelColor(label.name)
                      return (
                        <DropdownMenuCheckboxItem
                          key={label.id}
                          checked={active}
                          onSelect={(event) => {
                            event.preventDefault()
                            if (active) onRemoveLabel(label.id)
                            else onAddLabel(label)
                          }}
                        >
                          <span
                            className="mr-2 h-2 w-2 rounded-full"
                            style={{ backgroundColor: colors.backgroundColor }}
                          />
                          <span>{label.name}</span>
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </MessageMetaRow>
          )}
        </div>
      </div>
    </div>
  )
}

function MessageMetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  useUiLanguage()

  return (
    <div className="grid gap-1 sm:grid-cols-[5rem_minmax(0,1fr)]">
      <div className="shrink-0 text-xs font-medium text-muted-foreground sm:pt-0.5">
        {uiText(label)}
      </div>
      <div className="min-w-0 text-foreground">{children}</div>
    </div>
  )
}

function AddressList({ values, empty = "无" }: { values: string[]; empty?: string }) {
  useUiLanguage()

  if (values.length === 0) return <span className="text-muted-foreground">{empty}</span>
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {values.map((value, index) => (
        <span
          key={`${value}-${index}`}
          className="inline-flex max-w-full rounded-md bg-background px-2 py-0.5 text-xs text-foreground ring-1 ring-border"
        >
          <span className="truncate" title={value}>
            {value}
          </span>
        </span>
      ))}
    </div>
  )
}

function MessageRow({
  message,
  starredView,
  selecting,
  active,
  checked,
  scheduled,
  onCheckedChange,
  onClick,
  onContextMenu,
  onStar,
  onArchive,
  onDelete,
  canOrganize,
}: {
  message: MailMessage
  starredView?: boolean
  selecting?: boolean
  active: boolean
  checked: boolean
  scheduled?: boolean
  onCheckedChange: (checked: boolean) => void
  onClick: () => void
  onContextMenu: (event: React.MouseEvent) => void
  onStar: () => void
  onArchive: () => void
  onDelete: () => void
  canOrganize: boolean
}) {
  useUiLanguage()

  const visibleLabels = (message.labels || []).slice(0, 2)
  const hiddenLabelCount = Math.max((message.labels?.length || 0) - visibleLabels.length, 0)
  const senderName = senderDisplayName(message)
  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn(
        "cursor-pointer border-b p-4 transition-colors hover:bg-accent/50",
        active && "bg-accent",
        !message.isRead && "font-semibold"
      )}
    >
      <div className="flex gap-3">
        {canOrganize && selecting && (
          <Checkbox
            aria-label={uiText("选择邮件")}
            checked={checked}
            onCheckedChange={(value) => onCheckedChange(value === true)}
            onClick={(event) => event.stopPropagation()}
            className="mt-1.5 shrink-0"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="min-w-0 truncate text-sm" title={senderTitle(message)}>
              {senderName}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {canOrganize && (
                <MailRowActions
                  folder={message.folder}
                  starredView={starredView}
                  starred={message.isStarred}
                  onArchive={onArchive}
                  onDelete={onDelete}
                  onStar={onStar}
                />
              )}
              <div className="text-xs text-muted-foreground">{formatDate(message.receivedAt)}</div>
            </div>
          </div>
          <div className="mb-1 flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm">{message.subject}</span>
            {scheduled && (
              <Badge
                variant="secondary"
                className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal"
              >
                {uiText("已定时")}
              </Badge>
            )}
            {visibleLabels.map((label) => (
              <MailLabelBadge key={label.id} label={label} />
            ))}
            {hiddenLabelCount > 0 && (
              <Badge
                variant="outline"
                className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal text-muted-foreground"
              >
                +{uiText("{0}", [hiddenLabelCount])}
              </Badge>
            )}
            {message.hasAttachments && (
              <Paperclip className="h-3 w-3 shrink-0 text-muted-foreground" />
            )}
          </div>
          <div className="line-clamp-2 text-xs text-muted-foreground">{message.snippet}</div>
        </div>
      </div>
    </div>
  )
}

function MailLabelBadge({ label }: { label: MailLabel }) {
  useUiLanguage()

  const colors = generateLabelColor(label.name)
  return (
    <Badge variant="outline" className="max-w-full shrink-0 gap-1.5 rounded-md font-normal">
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: colors.backgroundColor }}
      />
      <span className="min-w-0 truncate" title={label.name}>
        {label.name}
      </span>
    </Badge>
  )
}

function ComposeDialog({
  mailbox,
  open,
  draft,
  limits,
  canSend,
  canManageDrafts,
  canSchedule,
  canManageSignatures,
  onOpenChange,
  onSent,
}: {
  mailbox?: Mailbox
  open: boolean
  draft?: ComposeDraft
  limits?: PermissionLimits
  canSend: boolean
  canManageDrafts: boolean
  canSchedule: boolean
  canManageSignatures: boolean
  onOpenChange: (v: boolean) => void
  onSent: () => void
}) {
  useUiLanguage()

  const { toast } = useToast()
  const qc = useQueryClient()
  const [files, setFiles] = React.useState<File[]>([])
  const [draftAttachments, setDraftAttachments] = React.useState<SendPayload["attachments"]>([])
  const [attachmentsTouched, setAttachmentsTouched] = React.useState(false)
  const [draftId, setDraftId] = React.useState(draft?.id || "")
  const [toValue, setToValue] = React.useState(draft?.to || "")
  const [ccValue, setCcValue] = React.useState(draft?.cc || "")
  const [bccValue, setBccValue] = React.useState(draft?.bcc || "")
  const [subjectValue, setSubjectValue] = React.useState(draft?.subject || "")
  const [draftStatus, setDraftStatus] = React.useState<"idle" | "saving" | "saved" | "error">(
    "idle"
  )
  const [lastSavedAt, setLastSavedAt] = React.useState<Date | null>(null)
  const [scheduleDialogOpen, setScheduleDialogOpen] = React.useState(false)
  const [sendIntent, setSendIntent] = React.useState<ComposeSendIntent | null>(null)
  const sendStartedRef = React.useRef(false)
  const lastSavedPayloadRef = React.useRef("")
  const [showCc, setShowCc] = React.useState(Boolean(draft?.cc))
  const [showBcc, setShowBcc] = React.useState(Boolean(draft?.bcc))
  const [sendSeparately, setSendSeparately] = React.useState(false)
  const defaultSignature = useQuery({
    queryKey: ["signature", "default", mailbox?.id],
    queryFn: () => api.defaultSignature(mailbox?.id),
    enabled: open && !!mailbox?.id && canManageSignatures,
  })
  const signatureText = defaultSignature.data?.signature?.content || ""
  const composerText =
    draft?.html ||
    (draft?.text !== undefined ? draft.text : signatureText ? `\n\n-- \n${signatureText}` : "")
  const [body, setBody] = React.useState<ComposerValue>(() =>
    draft?.html !== undefined ? htmlComposerValue(draft.html) : plainTextComposerValue(composerText)
  )
  const activeMailboxId = draft?.mailboxId || mailbox?.id || ""
  const maxAttachmentBytes = attachmentLimitBytes(limits)
  const maxAttachmentText = maxAttachmentBytes > 0 ? formatBytes(maxAttachmentBytes) : "不限"
  const composePayload = React.useMemo<DraftPayload>(
    () => ({
      mailboxId: activeMailboxId,
      to: splitEmails(toValue),
      cc: showCc ? splitEmails(ccValue) : [],
      bcc: showBcc ? splitEmails(bccValue) : [],
      subject: subjectValue,
      text: body.text,
      html: body.html || plainTextToHtml(body.text),
      ...(attachmentsTouched ? { attachments: draftAttachments } : {}),
    }),
    [
      activeMailboxId,
      toValue,
      showCc,
      ccValue,
      showBcc,
      bccValue,
      subjectValue,
      body,
      attachmentsTouched,
      draftAttachments,
    ]
  )
  const hasDraftContent =
    open &&
    !!activeMailboxId &&
    (toValue.trim() ||
      ccValue.trim() ||
      bccValue.trim() ||
      subjectValue.trim() ||
      body.text.trim() ||
      body.html.trim())
  const send = useMutation({
    mutationFn: async (payloads: SendPayload[]) => {
      const sent: MailMessage[] = []
      for (const payload of payloads) {
        sent.push(await api.send({ ...payload, sendDelaySeconds: 10 }))
        void qc.invalidateQueries({ queryKey: ["send-queue-state"] })
      }
      return sent
    },
    onSuccess: async (messages, payloads) => {
      if (draftId) {
        try {
          await api.deleteDraft(draftId)
        } catch {
          // The draft may already have been removed by another client.
        }
      }
      if (!messages.some((message) => message.sendQueueId)) {
        toast({
          title:
            payloads.length > 1
              ? uiMessage("已分别发送 {0} 封邮件", [payloads.length])
              : "发送成功",
        })
      }
      setFiles([])
      setDraftId("")
      onSent()
    },
    onError: (e) => toast({ title: "发送失败", description: errorMessage(e) }),
  })
  const scheduleSend = useMutation({
    mutationFn: (payload: SendPayload & { draftId?: string; sendAt: string }) =>
      api.scheduleSend(payload),
    onSuccess: (scheduled) => {
      sendStartedRef.current = true
      toast({ title: uiMessage("已定时发送 {0}", [{ date: scheduled.sendAt }]) })
      setScheduleDialogOpen(false)
      setFiles([])
      void Promise.all([
        qc.invalidateQueries({ queryKey: ["messages"] }),
        qc.invalidateQueries({ queryKey: ["folders"] }),
        qc.invalidateQueries({ queryKey: ["mail-stats"] }),
        qc.invalidateQueries({ queryKey: ["scheduled-sends"] }),
      ])
      onSent()
    },
    onError: (e) => toast({ title: "定时发送失败", description: errorMessage(e) }),
  })

  React.useEffect(() => {
    if (!open) return
    sendStartedRef.current = false
    const nextShowCc = Boolean(draft?.cc)
    const nextShowBcc = Boolean(draft?.bcc)
    const nextBody =
      draft?.html !== undefined
        ? htmlComposerValue(draft.html)
        : plainTextComposerValue(composerText)
    lastSavedPayloadRef.current = JSON.stringify({
      mailboxId: draft?.mailboxId || mailbox?.id || "",
      to: splitEmails(draft?.to || ""),
      cc: nextShowCc ? splitEmails(draft?.cc || "") : [],
      bcc: nextShowBcc ? splitEmails(draft?.bcc || "") : [],
      subject: draft?.subject || "",
      text: nextBody.text,
      html: nextBody.html || plainTextToHtml(nextBody.text),
      draftId: draft?.id || "",
    })
    setDraftId(draft?.id || "")
    setToValue(draft?.to || "")
    setCcValue(draft?.cc || "")
    setBccValue(draft?.bcc || "")
    setSubjectValue(draft?.subject || "")
    setBody(nextBody)
    setDraftStatus("idle")
    setLastSavedAt(null)
    setShowCc(nextShowCc)
    setShowBcc(nextShowBcc)
    setSendSeparately(false)
    setFiles(draft?.files || [])
    setDraftAttachments([])
    setAttachmentsTouched(false)
  }, [
    open,
    draft?.key,
    draft?.id,
    draft?.mailboxId,
    draft?.to,
    draft?.cc,
    draft?.bcc,
    draft?.subject,
    draft?.html,
    draft?.files,
    mailbox?.id,
    composerText,
  ])

  React.useEffect(() => {
    let cancelled = false
    Promise.all(files.map(fileToAttachment)).then((attachments) => {
      if (!cancelled) setDraftAttachments(attachments)
    })
    return () => {
      cancelled = true
    }
  }, [files])

  React.useEffect(() => {
    if (!open || sendStartedRef.current || !hasDraftContent || !canManageDrafts) return
    const payloadKey = JSON.stringify({ ...composePayload, draftId })
    if (payloadKey === lastSavedPayloadRef.current) return
    const timer = window.setTimeout(async () => {
      try {
        setDraftStatus("saving")
        const saved = await api.saveDraft(composePayload, draftId || undefined)
        setDraftId(saved.id)
        lastSavedPayloadRef.current = JSON.stringify({ ...composePayload, draftId: saved.id })
        setLastSavedAt(new Date())
        setDraftStatus("saved")
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["messages"] }),
          qc.invalidateQueries({ queryKey: ["folders"] }),
          qc.invalidateQueries({ queryKey: ["mail-stats"] }),
        ])
      } catch {
        setDraftStatus("error")
      }
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [open, hasDraftContent, composePayload, draftId, qc, canManageDrafts])

  function buildSendWarnings(attachmentsCount: number) {
    const warnings: string[] = []
    const normalizedBody = `${body.text}\n${stripHtml(body.html)}`.toLowerCase()
    if (!subjectValue.trim()) warnings.push("这封邮件还没有主题。")
    if (!body.text.trim() && !htmlContainsMeaningfulContent(body.html))
      warnings.push("正文还是空的。")
    if (/(附件|附上|见附件|attached|attachment)/i.test(normalizedBody) && attachmentsCount === 0)
      warnings.push("正文提到了附件，但还没有添加附件。")
    return warnings
  }

  function confirmOrRun(
    intent: Omit<ComposeSendIntent, "description"> & {
      warnings: string[]
      defaultDescription?: UiText
    }
  ) {
    if (intent.warnings.length === 0) {
      intent.onConfirm()
      return
    }
    setSendIntent({
      title: intent.title,
      description: {
        key: "",
        lines: [
          ...(intent.defaultDescription ? [intent.defaultDescription] : []),
          ...intent.warnings,
        ],
      },
      confirmText: intent.confirmText,
      onConfirm: intent.onConfirm,
    })
  }

  function addFiles(nextFiles: File[]) {
    if (nextFiles.length === 0) return
    const allowed =
      maxAttachmentBytes > 0
        ? nextFiles.filter((file) => file.size <= maxAttachmentBytes)
        : nextFiles
    const blockedCount = nextFiles.length - allowed.length
    if (blockedCount > 0) {
      toast({
        title: "附件超过权限组上限",
        description: uiMessage("当前单个附件上限 {0}", [maxAttachmentText]),
      })
    }
    if (allowed.length > 0) {
      setAttachmentsTouched(true)
      setFiles((current) => [...current, ...allowed])
    }
  }

  function attachmentsWithinLimit() {
    if (maxAttachmentBytes <= 0) return true
    if (files.every((file) => file.size <= maxAttachmentBytes)) return true
    toast({
      title: "附件超过权限组上限",
      description: uiMessage("当前单个附件上限 {0}", [maxAttachmentText]),
    })
    return false
  }

  async function prepareSend() {
    if (!canSend) return
    if (!mailbox) return
    if (!attachmentsWithinLimit()) return
    const attachments = await Promise.all(files.map(fileToAttachment))
    const to = splitEmails(toValue)
    const cc = showCc ? splitEmails(ccValue) : []
    const bcc = showBcc ? splitEmails(bccValue) : []
    const text = body.text
    const html = body.html || plainTextToHtml(text)
    const payload: SendPayload = {
      mailboxId: mailbox.id,
      to,
      cc,
      bcc,
      subject: subjectValue,
      text,
      html,
      attachments,
    }
    const separateRecipients = Array.from(new Set([...to, ...cc, ...bcc]))
    const payloads =
      sendSeparately && separateRecipients.length > 0
        ? separateRecipients.map((recipient): SendPayload => ({
            ...payload,
            to: [recipient],
            cc: [],
            bcc: [],
          }))
        : [payload]
    confirmOrRun({
      title: "确认发送这封邮件？",
      confirmText: sendSeparately && payloads.length > 1 ? "继续分别发送" : "继续发送",
      warnings: buildSendWarnings(attachments.length),
      onConfirm: () => {
        sendStartedRef.current = true
        setSendIntent(null)
        send.mutate(payloads)
      },
    })
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!mailbox) {
      toast({ title: "请选择发件邮箱" })
      return
    }
    await prepareSend()
  }
  async function scheduleAt(sendAt: string) {
    if (!canSchedule) return
    if (!mailbox) {
      toast({ title: "请选择发件邮箱" })
      return
    }
    if (!attachmentsWithinLimit()) return
    const attachments = await Promise.all(files.map(fileToAttachment))
    const payload: SendPayload & { draftId?: string; sendAt: string } = {
      mailboxId: mailbox.id,
      to: splitEmails(toValue),
      cc: showCc ? splitEmails(ccValue) : [],
      bcc: showBcc ? splitEmails(bccValue) : [],
      subject: subjectValue,
      text: body.text,
      html: body.html || plainTextToHtml(body.text),
      attachments,
      draftId: draftId || undefined,
      sendAt,
    }
    confirmOrRun({
      title: "确认定时发送？",
      confirmText: "继续定时发送",
      defaultDescription: uiMessage("发送时间：{0}", [{ date: sendAt }]),
      warnings: buildSendWarnings(attachments.length),
      onConfirm: () => {
        sendStartedRef.current = true
        setSendIntent(null)
        scheduleSend.mutate(payload)
      },
    })
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-dvh w-screen max-w-none overflow-hidden p-0 sm:h-auto sm:max-h-[92dvh] sm:w-[min(96vw,82rem)]"
        aria-describedby={undefined}
        onInteractOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <form
          key={draft?.key || "new"}
          className="flex min-h-0 min-w-0 flex-1 flex-col sm:max-h-[90dvh]"
          onSubmit={submit}
        >
          <DialogHeader className="shrink-0 border-b px-4 py-3 text-left sm:px-6 sm:py-4">
            <DialogTitle className="flex min-w-0 flex-col gap-1 pr-8 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:pr-6">
              <span>{draftId ? uiText("编辑草稿") : uiText("写信")}</span>
              <span
                className={cn(
                  "text-xs font-normal",
                  draftStatus === "error" ? "text-destructive" : "text-muted-foreground"
                )}
              >
                {draftStatus === "saving"
                  ? uiText("正在保存草稿...")
                  : draftStatus === "saved" && lastSavedAt
                    ? uiText("草稿已保存 {0}", [
                        lastSavedAt.toLocaleTimeString(getInitialLanguage(), {
                          hour: "2-digit",
                          minute: "2-digit",
                        }),
                      ])
                    : draftStatus === "error"
                      ? uiText("草稿保存失败")
                      : ""}
              </span>
            </DialogTitle>
          </DialogHeader>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
            <ComposeField label={uiText("发件邮箱")}>
              <Input
                value={mailbox?.address || uiText("未选择")}
                readOnly
                className="h-10 min-w-0 flex-none rounded-none border-0 px-0 shadow-none focus-visible:ring-0 sm:flex-1"
              />
            </ComposeField>
            <ComposeField
              label={uiText("收件人")}
              action={
                <div className="flex shrink-0 flex-wrap items-center justify-start gap-1 text-sm sm:justify-end sm:gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 font-normal"
                    onClick={() => setShowCc((value) => !value)}
                  >
                    {uiText("抄送")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 font-normal"
                    onClick={() => setShowBcc((value) => !value)}
                  >
                    {uiText("密送")}
                  </Button>
                  <div className="flex items-center gap-2 rounded-md px-2 py-1">
                    <Checkbox
                      id="compose-send-separately"
                      checked={sendSeparately}
                      onCheckedChange={(value) => setSendSeparately(value === true)}
                    />
                    <Label
                      htmlFor="compose-send-separately"
                      className="cursor-pointer text-sm font-normal"
                    >
                      {uiText("分别发送")}
                    </Label>
                  </div>
                </div>
              }
            >
              <Input
                name="to"
                placeholder={uiText("name@example.com，多个地址用逗号或空格分隔")}
                value={toValue}
                onChange={(event) => setToValue(event.target.value)}
                required
                className="h-10 min-w-0 flex-none rounded-none border-0 px-0 shadow-none focus-visible:ring-0 sm:flex-1"
              />
            </ComposeField>
            {showCc && (
              <ComposeField label={uiText("抄送")}>
                <Input
                  name="cc"
                  placeholder="cc@example.com"
                  value={ccValue}
                  onChange={(event) => setCcValue(event.target.value)}
                  className="h-10 min-w-0 flex-none rounded-none border-0 px-0 shadow-none focus-visible:ring-0 sm:flex-1"
                />
              </ComposeField>
            )}
            {showBcc && (
              <ComposeField label={uiText("密送")}>
                <Input
                  name="bcc"
                  placeholder="bcc@example.com"
                  value={bccValue}
                  onChange={(event) => setBccValue(event.target.value)}
                  className="h-10 min-w-0 flex-none rounded-none border-0 px-0 shadow-none focus-visible:ring-0 sm:flex-1"
                />
              </ComposeField>
            )}
            <ComposeField label={uiText("主　题")}>
              <Input
                name="subject"
                placeholder={uiText("输入主题")}
                value={subjectValue}
                onChange={(event) => setSubjectValue(event.target.value)}
                className="h-10 min-w-0 flex-none rounded-none border-0 px-0 shadow-none focus-visible:ring-0 sm:flex-1"
              />
            </ComposeField>
            <MailComposerLoader
              defaultValue={composerText}
              defaultHtml={draft?.html}
              files={files}
              signatureText={signatureText}
              maxAttachmentText={maxAttachmentText}
              onChange={setBody}
              onPickFiles={addFiles}
              onRemoveFile={(index) => {
                setAttachmentsTouched(true)
                setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))
              }}
            />
          </div>
          <DialogFooter className="flex shrink-0 flex-row flex-wrap justify-end gap-2 border-t bg-background px-4 py-3 sm:space-x-0 sm:px-6 sm:py-4">
            <Button
              type="button"
              variant="outline"
              className="min-h-10 px-3"
              onClick={() => onOpenChange(false)}
            >
              {uiText("取消")}
            </Button>
            {canSchedule && (
              <Button
                type="button"
                variant="outline"
                className="min-h-10 px-3"
                disabled={send.isPending || scheduleSend.isPending || !mailbox}
                onClick={() => setScheduleDialogOpen(true)}
              >
                <Calendar className="h-4 w-4" />
                {uiText("定时")}
              </Button>
            )}
            {canSend && (
              <Button className="min-h-10 px-4" disabled={send.isPending || !mailbox}>
                <Send className="h-4 w-4" />
                {send.isPending ? uiText("发送中...") : uiText("发送")}
              </Button>
            )}
          </DialogFooter>
        </form>
        <ScheduleSendDialog
          open={scheduleDialogOpen}
          pending={scheduleSend.isPending}
          onOpenChange={setScheduleDialogOpen}
          onConfirm={scheduleAt}
        />
        <ConfirmDialog
          open={!!sendIntent}
          title={sendIntent?.title || ""}
          description={sendIntent?.description}
          confirmText={sendIntent?.confirmText || uiText("继续")}
          pending={send.isPending || scheduleSend.isPending}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setSendIntent(null)
          }}
          onConfirm={() => sendIntent?.onConfirm()}
        />
      </DialogContent>
    </Dialog>
  )
}

function ComposeField({
  label,
  children,
  action,
}: {
  label: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  useUiLanguage()

  return (
    <div className="flex min-h-14 min-w-0 shrink-0 flex-col gap-2 border-b px-4 py-2 sm:flex-row sm:items-center sm:px-6">
      <Label className="shrink-0 text-base font-normal text-foreground sm:w-20">
        {uiText(label)}
      </Label>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-1 sm:flex-row sm:items-center">
        {children}
        {action}
      </div>
    </div>
  )
}

function ScheduleSendDialog({
  open,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  pending: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (sendAt: string) => void
}) {
  useUiLanguage()

  const [value, setValue] = React.useState("")
  const { toast } = useToast()
  const presets = React.useMemo(() => (open ? scheduledSendPresets() : []), [open])

  React.useEffect(() => {
    if (open) setValue(defaultScheduledSendValue())
  }, [open])

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const date = new Date(value)
    if (!value || Number.isNaN(date.getTime()) || !date.getTime()) {
      toast({ title: "请选择发送时间" })
      return
    }
    if (date.getTime() <= Date.now() + 30_000) {
      toast({ title: "发送时间需要晚于当前时间" })
      return
    }
    onConfirm(date.toISOString())
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{uiText("定时发送")}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2">
            {presets.map((preset) => (
              <Button
                type="button"
                key={preset.label}
                variant={value === preset.value ? "secondary" : "outline"}
                className="justify-start font-normal"
                onClick={() => setValue(preset.value)}
              >
                <Clock3 className="h-4 w-4" />
                {uiText(preset.label)}
              </Button>
            ))}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="schedule-send-at">{uiText("发送时间")}</Label>
            <Input
              id="schedule-send-at"
              type="datetime-local"
              value={value}
              min={toDateTimeLocalValue(new Date(Date.now() + 60_000))}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {uiText("取消")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? uiText("正在设置...") : uiText("确认定时")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function splitEmails(s: string) {
  return s
    .split(/[;,，\s]+/)
    .map((v) => v.trim())
    .filter(Boolean)
}
function playIncomingMailSound(ref: React.MutableRefObject<AudioContext | null>) {
  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) return
  const ctx = ref.current || new AudioContextCtor()
  ref.current = ctx
  if (ctx.state === "suspended") void ctx.resume()
  const now = ctx.currentTime
  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45)
  gain.connect(ctx.destination)
  for (const [index, frequency] of [880, 1175].entries()) {
    const osc = ctx.createOscillator()
    const start = now + index * 0.14
    osc.type = "sine"
    osc.frequency.setValueAtTime(frequency, start)
    osc.connect(gain)
    osc.start(start)
    osc.stop(start + 0.18)
  }
}
function quoteMessage(message: MailMessage) {
  const body = message.bodyText || htmlComposerValue(message.bodyHtml || message.snippet || "").text
  const headers = `----- 原始邮件 -----\nFrom: ${senderTitle(message)}\nTo: ${message.to.join(", ")}\nDate: ${formatDateTime(message.receivedAt, "zh-CN")}\nSubject: ${message.subject}`
  return quotedComposerValue(headers, body)
}
function stripHtml(html: string) {
  const div = document.createElement("div")
  div.innerHTML = DOMPurify.sanitize(html)
  return div.textContent || div.innerText || ""
}
function attachmentLimitBytes(limits?: PermissionLimits) {
  const mb = limits?.maxAttachmentMb || 0
  return mb > 0 ? mb * 1024 * 1024 : 0
}
async function fileToAttachment(file: File) {
  const buffer = await file.arrayBuffer()
  let binary = ""
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return {
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    contentBase64: btoa(binary),
  }
}
async function attachmentFilesFromMessage(message: MailMessage) {
  if (!message.attachments?.length) return []
  return Promise.all(
    message.attachments.map(async (attachment) => {
      const response = await fetch(`/api/mail/attachments/${attachment.id}`, {
        credentials: "include",
      })
      const blob = await response.blob()
      return new File([blob], attachment.filename, {
        type: attachment.contentType || blob.type || "application/octet-stream",
      })
    })
  )
}

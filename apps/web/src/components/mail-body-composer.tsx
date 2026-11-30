import { uiText, useLanguage as useUiLanguage } from "@/lib/language"
import * as React from "react"
import { Node, mergeAttributes, type Editor } from "@tiptap/core"
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import LinkExtension from "@tiptap/extension-link"
import ImageExtension from "@tiptap/extension-image"
import TextAlign from "@tiptap/extension-text-align"
import Placeholder from "@tiptap/extension-placeholder"
import {
  BackgroundColor,
  Color,
  FontFamily,
  FontSize,
  TextStyle,
} from "@tiptap/extension-text-style"
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Calendar,
  Check,
  ChevronDown,
  Code2,
  Eraser,
  Eye,
  Highlighter,
  Image,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListOrdered,
  Paperclip,
  Plus,
  Quote,
  Redo2,
  Signature,
  Smile,
  Strikethrough,
  Type,
  Underline,
  Undo2,
  X,
} from "lucide-react"
import { cn, formatBytes, formatDate, formatDateTime } from "@/lib/utils"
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
import { Label } from "@/components/ui/label"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  escapeHtml,
  htmlComposerValue,
  htmlContainsMeaningfulContent,
  plainTextComposerValue,
  plainTextToHtml,
  plainTextToHtmlFragment,
  sanitizeComposerHtml,
  type ComposerValue,
} from "@/components/mail-content"
import {
  defaultScheduleStartValue,
  durationLabel,
  formatTimeOnly,
  normalizeSchedule,
  parseScheduleStart,
  reminderLabel,
  repeatLabel,
  scheduleToFile,
  type ScheduleDraft,
} from "@/components/mail-schedule-utils"
import { useIsMobile } from "@/hooks/use-mobile"
import { useToast } from "@/hooks/use-toast"

type InsertDialogState = {
  kind: "link" | "image"
  selectedText: string
  url?: string
  alt?: string
  editing?: boolean
}
type InsertDialogValue = { url: string; text: string; alt: string }
const composerFontOptions = [
  "Arial",
  "Georgia",
  "Times New Roman",
  "Courier New",
  "Microsoft YaHei",
]
const composerFontSizeOptions = [
  ["2", "小号"],
  ["3", "正文"],
  ["4", "中号"],
  ["5", "大号"],
] as const
const composerFontSizeValueByKey: Record<string, string> = {
  "2": "13px",
  "3": "16px",
  "4": "20px",
  "5": "24px",
}
const composerTextColors = [
  ["#111827", "默认"],
  ["#dc2626", "红色"],
  ["#2563eb", "蓝色"],
  ["#16a34a", "绿色"],
  ["#9333ea", "紫色"],
] as const
const composerHighlightColors = [
  ["transparent", "无高亮"],
  ["#fef3c7", "黄色"],
  ["#dcfce7", "绿色"],
  ["#dbeafe", "蓝色"],
  ["#fce7f3", "粉色"],
] as const
const composerEmojiOptions = [
  "😀",
  "😄",
  "😊",
  "🙂",
  "😉",
  "😍",
  "😘",
  "😎",
  "🤔",
  "👍",
  "👏",
  "🙏",
  "💪",
  "🎉",
  "🔥",
  "✨",
  "❤️",
  "✅",
  "📌",
  "📅",
  "☕",
  "💡",
  "🚀",
  "⭐",
]
const composerMenuItemClass =
  "min-h-9 rounded-md px-3 text-sm transition-colors data-[highlighted]:bg-primary/10 data-[highlighted]:font-semibold data-[highlighted]:text-foreground hover:bg-primary/10 hover:font-semibold hover:text-foreground"

function normalizeFontName(value: string) {
  const cleaned = value.replace(/["']/g, "").split(",")[0]?.trim() || ""
  if (!cleaned || cleaned === "默认字体") return ""
  if (/microsoft yahei/i.test(cleaned) || cleaned.includes("微软雅黑")) return "Microsoft YaHei"
  const lower = cleaned.toLowerCase()
  return (
    composerFontOptions.find((font) => {
      const option = font.toLowerCase()
      return lower === option || lower.includes(option) || option.includes(lower)
    }) || ""
  )
}

function normalizeFontSize(value: string) {
  const cleaned = value.trim().toLowerCase()
  if (!cleaned) return ""
  if (composerFontSizeOptions.some(([size]) => size === cleaned)) return cleaned
  const px = Number(cleaned.replace("px", ""))
  if (Number.isFinite(px)) {
    if (px <= 13) return "2"
    if (px <= 17) return "3"
    if (px <= 22) return "4"
    return "5"
  }
  if (cleaned.includes("small")) return "2"
  if (cleaned.includes("large") || cleaned.includes("x-large")) return "5"
  if (cleaned.includes("medium") || cleaned.includes("normal")) return "3"
  return ""
}

function fontLabel(value: string) {
  const normalized = normalizeFontName(value)
  if (!normalized) return "默认字体"
  return normalized === "Microsoft YaHei" ? "微软雅黑" : normalized
}

function fontSizeLabel(value: string) {
  const normalized = normalizeFontSize(value) || "3"
  return composerFontSizeOptions.find(([size]) => size === normalized)?.[1] || "正文"
}

function normalizeInsertUrl(value: string, kind: InsertDialogState["kind"]) {
  const trimmed = value.trim()
  if (!trimmed) return ""
  const allowed =
    kind === "image" ? /^(https?:|cid:|data:image\/|\/)/i : /^(https?:|mailto:|tel:|#|\/)/i
  return allowed.test(trimmed) ? trimmed : `https://${trimmed}`
}

const ScheduleCardNode = Node.create({
  name: "scheduleCard",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      title: { default: "" },
      time: { default: "" },
      duration: { default: "" },
      reminder: { default: "" },
      repeat: { default: "" },
      location: { default: "" },
      description: { default: "" },
    }
  },
  parseHTML() {
    return [{ tag: "div[data-schedule-card]" }]
  },
  renderHTML({ HTMLAttributes }) {
    const { title, time, duration, reminder, repeat, location, description } = HTMLAttributes
    const rows = [
      ["时间", time],
      ["持续", duration],
      ["提醒", reminder],
      ["重复", repeat],
      location ? ["位置", location] : undefined,
      description ? ["描述", description] : undefined,
    ].filter(Boolean) as string[][]
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-schedule-card": "true",
        style:
          "border:1px solid #d4d4d8;border-radius:8px;padding:14px 16px;margin:16px 0;background:#fafafa;",
      }),
      ["div", { style: "font-weight:600;font-size:16px;margin-bottom:10px;" }, title || "日程"],
      ...rows.map(([label, value]) => [
        "div",
        { style: "margin:6px 0;" },
        ["span", { style: "color:#71717a;" }, `${label}：`],
        value,
      ]),
    ]
  },
})

function composerInitialHtml(defaultValue: string, defaultHtml?: string) {
  return (
    sanitizeComposerHtml(defaultHtml !== undefined ? defaultHtml : plainTextToHtml(defaultValue)) ||
    "<p></p>"
  )
}

function composerValueFromEditor(editor: Editor): ComposerValue {
  const text = editor
    .getText({ blockSeparator: "\n" })
    .replace(/\u00a0/g, " ")
    .trimEnd()
  const html = sanitizeComposerHtml(editor.getHTML())
  if (!text.trim() && !htmlContainsMeaningfulContent(html)) return { text: "", html: "" }
  return { text, html: html || plainTextToHtml(text) }
}

function editorTextSelection(editor: Editor) {
  const { from, to, empty } = editor.state.selection
  if (empty) return ""
  return editor.state.doc.textBetween(from, to, " ").trim()
}

function selectedImageAttributes(editor: Editor) {
  const attrs = editor.getAttributes("image") as { src?: string; alt?: string }
  return attrs.src ? attrs : null
}

function scheduleToNodeAttributes(schedule: ScheduleDraft) {
  const start = parseScheduleStart(schedule)
  const end = schedule.allDay
    ? new Date(start.getTime() + 24 * 60 * 60 * 1000)
    : new Date(start.getTime() + schedule.durationMinutes * 60 * 1000)
  return {
    title: schedule.title,
    time: schedule.allDay
      ? formatDate(start.toISOString(), "zh-CN")
      : `${formatDateTime(start.toISOString(), "zh-CN")} - ${formatTimeOnly(end)}`,
    duration: schedule.allDay ? "全天" : durationLabel(schedule.durationMinutes),
    reminder: reminderLabel(schedule.reminderMinutes),
    repeat: repeatLabel(schedule.repeat),
    location: schedule.location,
    description: schedule.description,
  }
}

export default function MailBodyComposer({
  defaultValue,
  defaultHtml,
  files,
  signatureText,
  maxAttachmentText,
  onChange,
  onPickFiles,
  onRemoveFile,
}: {
  defaultValue: string
  defaultHtml?: string
  files: File[]
  signatureText: string
  maxAttachmentText: string
  onChange: (value: ComposerValue) => void
  onPickFiles: (files: File[]) => void
  onRemoveFile: (index: number) => void
}) {
  const [composerLanguage] = useUiLanguage()

  const fileInputRef = React.useRef<HTMLInputElement>(null)
  const dirtyRef = React.useRef(false)
  const lastDefaultRef = React.useRef(`${defaultValue}\n${defaultHtml || ""}`)
  const isMobile = useIsMobile()
  const [formatOpen, setFormatOpen] = React.useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768
  )
  const [scheduleOpen, setScheduleOpen] = React.useState(false)
  const [emojiOpen, setEmojiOpen] = React.useState(false)
  const [insertDialog, setInsertDialog] = React.useState<InsertDialogState | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [empty, setEmpty] = React.useState(!defaultValue.trim())
  const [selectionVersion, setSelectionVersion] = React.useState(0)

  React.useEffect(() => {
    setFormatOpen(!isMobile)
  }, [isMobile])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false }),
      TextStyle,
      Color,
      BackgroundColor,
      FontFamily,
      FontSize,
      LinkExtension.configure({
        openOnClick: false,
        enableClickSelection: true,
        HTMLAttributes: { target: "_blank", rel: "noopener noreferrer" },
      }),
      ImageExtension.configure({
        allowBase64: true,
        HTMLAttributes: { style: "max-width:100%;height:auto;border-radius:8px;margin:12px 0;" },
      }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Placeholder.configure({ placeholder: () => uiText("输入正文") }),
      ScheduleCardNode,
    ],
    content: composerInitialHtml(defaultValue, defaultHtml),
    editorProps: {
      attributes: {
        class:
          "mail-html min-h-[240px] min-w-0 flex-1 overflow-y-auto px-4 py-4 text-base leading-7 outline-none sm:min-h-[280px] sm:px-6 sm:py-5",
        "aria-label": uiText("正文"),
      },
      handlePaste(view, event) {
        const clipboard = event.clipboardData
        if (!clipboard) return false
        const html = clipboard.getData("text/html")
        const text = clipboard.getData("text/plain")
        if (!html && !text) return false
        event.preventDefault()
        const content = html ? sanitizeComposerHtml(html) : plainTextToHtml(text)
        const container = document.createElement("div")
        container.innerHTML = content || plainTextToHtml(text)
        const slice = ProseMirrorDOMParser.fromSchema(view.state.schema).parseSlice(container)
        view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView())
        return true
      },
    },
    onCreate({ editor }) {
      const next = composerValueFromEditor(editor)
      onChange(next)
      setEmpty(!next.text.trim() && !htmlContainsMeaningfulContent(next.html))
    },
    onUpdate({ editor }) {
      dirtyRef.current = true
      const next = composerValueFromEditor(editor)
      onChange(next)
      setEmpty(!next.text.trim() && !htmlContainsMeaningfulContent(next.html))
    },
    onSelectionUpdate() {
      setSelectionVersion((value) => value + 1)
    },
    onTransaction() {
      setSelectionVersion((value) => value + 1)
    },
  })

  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        attributes: {
          ...(editor.options.editorProps.attributes as Record<string, string>),
          "aria-label": uiText("正文"),
        },
      },
    })
    editor.view.dispatch(editor.state.tr.setMeta("language", composerLanguage))
  }, [editor, composerLanguage])

  React.useEffect(() => {
    if (!editor) return
    const defaultKey = `${defaultValue}\n${defaultHtml || ""}`
    if (defaultKey === lastDefaultRef.current) return
    lastDefaultRef.current = defaultKey
    if (!dirtyRef.current || editor.isEmpty) {
      const next =
        defaultHtml !== undefined
          ? htmlComposerValue(defaultHtml)
          : plainTextComposerValue(defaultValue)
      editor.commands.setContent(next.html || "<p></p>", { emitUpdate: false })
      onChange(next)
      setEmpty(!next.text.trim() && !htmlContainsMeaningfulContent(next.html))
    }
  }, [editor, defaultValue, defaultHtml, onChange])

  const textStyleAttributes = editor?.getAttributes("textStyle") as
    { fontFamily?: string; fontSize?: string; color?: string; backgroundColor?: string } | undefined
  const activeFont = normalizeFontName(textStyleAttributes?.fontFamily || "")
  const activeFontSize = normalizeFontSize(textStyleAttributes?.fontSize || "") || "3"
  const activeColor = textStyleAttributes?.color || ""
  const activeHighlight = textStyleAttributes?.backgroundColor || ""
  void selectionVersion

  function applyFont(font: string) {
    editor?.chain().focus().setFontFamily(font).run()
  }

  function applyFontSize(size: string) {
    const value = composerFontSizeValueByKey[size]
    if (value) editor?.chain().focus().setFontSize(value).run()
  }

  function openInsertDialog(kind: InsertDialogState["kind"]) {
    if (!editor) return
    if (kind === "link") {
      const attrs = editor.getAttributes("link") as { href?: string }
      setInsertDialog({
        kind,
        selectedText: editorTextSelection(editor),
        url: attrs.href || "",
        editing: Boolean(attrs.href),
      })
      return
    }
    const imageAttrs = selectedImageAttributes(editor)
    setInsertDialog({
      kind,
      selectedText: "",
      url: imageAttrs?.src || "",
      alt: imageAttrs?.alt || "",
      editing: Boolean(imageAttrs?.src),
    })
  }

  function confirmInsert(value: InsertDialogValue) {
    if (!editor || !insertDialog) return
    const url = normalizeInsertUrl(value.url, insertDialog.kind)
    if (!url) return
    if (insertDialog.kind === "link") {
      const text = value.text.trim() || insertDialog.selectedText || value.url.trim()
      if (editor.state.selection.empty && !insertDialog.editing) {
        editor
          .chain()
          .focus()
          .insertContent(
            `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`
          )
          .run()
      } else {
        if (value.text.trim() && value.text.trim() !== insertDialog.selectedText)
          editor.chain().focus().insertContent(escapeHtml(text)).run()
        editor
          .chain()
          .focus()
          .extendMarkRange("link")
          .setLink({ href: url, target: "_blank", rel: "noopener noreferrer" })
          .run()
      }
      return
    }
    if (insertDialog.editing) {
      editor.chain().focus().updateAttributes("image", { src: url, alt: value.alt.trim() }).run()
      return
    }
    editor.chain().focus().setImage({ src: url, alt: value.alt.trim() }).run()
  }

  function insertSignature() {
    if (!editor || !signatureText.trim()) return
    editor
      .chain()
      .focus()
      .insertContent(`<p><br></p><p>-- <br>${plainTextToHtmlFragment(signatureText)}</p>`)
      .run()
  }

  function insertSchedule(schedule: ScheduleDraft) {
    if (!editor) return
    const normalized = normalizeSchedule(schedule)
    editor
      .chain()
      .focus()
      .insertContent({ type: "scheduleCard", attrs: scheduleToNodeAttributes(normalized) })
      .run()
    onPickFiles([scheduleToFile(normalized)])
  }

  function insertEmoji(emoji: string) {
    editor?.chain().focus().insertContent(emoji).run()
    setEmojiOpen(false)
  }

  function handlePickedFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const nextFiles = Array.from(event.currentTarget.files || [])
    if (nextFiles.length > 0) onPickFiles(nextFiles)
    event.currentTarget.value = ""
  }

  return (
    <div className="flex min-h-[330px] min-w-0 flex-auto shrink-0 flex-col bg-background sm:min-h-[420px]">
      <Input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handlePickedFiles}
      />
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 overflow-visible border-b px-3 py-2 sm:px-6">
        <ToolbarButton
          label={uiText("撤销")}
          disabled={!editor?.can().undo()}
          onClick={() => editor?.chain().focus().undo().run()}
        >
          <Undo2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={uiText("重做")}
          disabled={!editor?.can().redo()}
          onClick={() => editor?.chain().focus().redo().run()}
        >
          <Redo2 className="h-4 w-4" />
        </ToolbarButton>
        <Separator orientation="vertical" className="mx-2 h-6" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1 rounded-md px-2 font-normal hover:bg-accent hover:shadow-sm"
              onMouseDown={(event) => event.preventDefault()}
            >
              <Plus className="h-4 w-4" />
              {uiText("插入")}
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              className={composerMenuItemClass}
              onSelect={() => fileInputRef.current?.click()}
            >
              <Paperclip className="h-4 w-4" />
              {uiText("附件")}
            </DropdownMenuItem>
            <DropdownMenuItem
              className={composerMenuItemClass}
              onSelect={() => openInsertDialog("link")}
            >
              <Link className="h-4 w-4" />
              {uiText("链接")}
            </DropdownMenuItem>
            <DropdownMenuItem
              className={composerMenuItemClass}
              onSelect={() => openInsertDialog("image")}
            >
              <Image className="h-4 w-4" />
              {uiText("图片链接")}
            </DropdownMenuItem>
            <DropdownMenuItem
              className={composerMenuItemClass}
              onSelect={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <span className="h-4 w-4 border-t border-current" aria-hidden />
              {uiText("分隔线")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="rounded-md border px-2 py-1 text-xs text-muted-foreground">
          {uiText("附件 {0}", [maxAttachmentText])}
        </span>
        <ToolbarTextButton
          label={uiText("日程")}
          icon={<Calendar className="h-4 w-4" />}
          onClick={() => setScheduleOpen(true)}
        />
        <DropdownMenu open={emojiOpen} onOpenChange={setEmojiOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={emojiOpen ? "secondary" : "ghost"}
              size="sm"
              className={cn(
                "h-8 gap-1.5 rounded-md px-2 font-normal hover:bg-accent hover:shadow-sm",
                emojiOpen && "border border-primary/30 bg-primary/10 text-primary"
              )}
              onMouseDown={(event) => event.preventDefault()}
            >
              <Smile className="h-4 w-4" />
              {uiText("表情")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 p-2">
            <div className="grid grid-cols-8 gap-1">
              {composerEmojiOptions.map((emoji) => (
                <Button
                  key={emoji}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-md text-lg"
                  onClick={() => insertEmoji(emoji)}
                >
                  {emoji}
                </Button>
              ))}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
        <ToolbarTextButton
          label={uiText("格式")}
          icon={<Type className="h-4 w-4" />}
          active={formatOpen}
          onClick={() => setFormatOpen((value) => !value)}
        />
        <div className="flex items-center gap-1">
          <ToolbarTextButton
            label={uiText("预览")}
            icon={<Eye className="h-4 w-4" />}
            active={previewOpen}
            onClick={() => setPreviewOpen(true)}
          />
          <ToolbarTextButton
            label={uiText("签名")}
            icon={<Signature className="h-4 w-4" />}
            onClick={insertSignature}
            disabled={!signatureText.trim()}
          />
        </div>
      </div>
      {formatOpen && (
        <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-1 overflow-visible border-b bg-muted/40 px-3 py-2 sm:px-6">
          <ToolbarButton
            label={uiText("清除格式")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().unsetAllMarks().clearNodes().run()}
          >
            <Eraser className="h-4 w-4" />
          </ToolbarButton>
          <Separator orientation="vertical" className="mx-2 h-6" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  "h-8 min-w-[112px] justify-between rounded-md border border-transparent px-2 font-normal hover:border-border hover:bg-accent hover:shadow-sm",
                  activeFont && "border-primary/35 bg-primary/10 text-primary shadow-sm"
                )}
                onMouseDown={(event) => event.preventDefault()}
                disabled={!editor}
              >
                <span className="truncate">{uiText(fontLabel(activeFont))}</span>
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {composerFontOptions.map((font) => (
                <DropdownMenuItem
                  key={font}
                  className={composerMenuItemClass}
                  onSelect={() => applyFont(font)}
                >
                  <Check
                    className={cn("h-4 w-4", activeFont === font ? "opacity-100" : "opacity-0")}
                  />
                  <span style={{ fontFamily: font }}>{font}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  "h-8 min-w-[84px] justify-between rounded-md border border-transparent px-2 font-normal hover:border-border hover:bg-accent hover:shadow-sm",
                  activeFontSize !== "3" && "border-primary/35 bg-primary/10 text-primary shadow-sm"
                )}
                onMouseDown={(event) => event.preventDefault()}
                disabled={!editor}
              >
                {uiText(fontSizeLabel(activeFontSize))}
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {composerFontSizeOptions.map(([size, label]) => (
                <DropdownMenuItem
                  key={size}
                  className={composerMenuItemClass}
                  onSelect={() => applyFontSize(size)}
                >
                  <Check
                    className={cn("h-4 w-4", activeFontSize === size ? "opacity-100" : "opacity-0")}
                  />
                  {uiText(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Separator orientation="vertical" className="mx-2 h-6" />
          <ToolbarButton
            label={uiText("加粗")}
            active={editor?.isActive("bold")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("斜体")}
            active={editor?.isActive("italic")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("下划线")}
            active={editor?.isActive("underline")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleUnderline().run()}
          >
            <Underline className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("删除线")}
            active={editor?.isActive("strike")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
          >
            <Strikethrough className="h-4 w-4" />
          </ToolbarButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  "h-8 w-8 rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground hover:shadow-sm",
                  activeColor && "border-primary/35 bg-primary/10 text-primary shadow-sm"
                )}
                title={uiText("文字颜色")}
                aria-label={uiText("文字颜色")}
                onMouseDown={(event) => event.preventDefault()}
                disabled={!editor}
              >
                <Type className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-36">
              {composerTextColors.map(([color, label]) => (
                <DropdownMenuItem
                  key={color}
                  className={composerMenuItemClass}
                  onSelect={() =>
                    color === "#111827"
                      ? editor?.chain().focus().unsetColor().run()
                      : editor?.chain().focus().setColor(color).run()
                  }
                >
                  <Check
                    className={cn(
                      "h-4 w-4",
                      activeColor === color || (!activeColor && color === "#111827")
                        ? "opacity-100"
                        : "opacity-0"
                    )}
                  />
                  <span
                    className="h-3 w-3 rounded-full border"
                    style={{ backgroundColor: color }}
                  />
                  {uiText(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  "h-8 w-8 rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground hover:shadow-sm",
                  activeHighlight && "border-primary/35 bg-primary/10 text-primary shadow-sm"
                )}
                title={uiText("高亮")}
                aria-label={uiText("高亮")}
                onMouseDown={(event) => event.preventDefault()}
                disabled={!editor}
              >
                <Highlighter className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {composerHighlightColors.map(([color, label]) => (
                <DropdownMenuItem
                  key={color}
                  className={composerMenuItemClass}
                  onSelect={() =>
                    color === "transparent"
                      ? editor?.chain().focus().unsetBackgroundColor().run()
                      : editor?.chain().focus().setBackgroundColor(color).run()
                  }
                >
                  <Check
                    className={cn(
                      "h-4 w-4",
                      activeHighlight === color || (!activeHighlight && color === "transparent")
                        ? "opacity-100"
                        : "opacity-0"
                    )}
                  />
                  <span className="h-3 w-3 rounded-sm border" style={{ backgroundColor: color }} />
                  {uiText(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Separator orientation="vertical" className="mx-2 h-6" />
          <ToolbarButton
            label={uiText("无序列表")}
            active={editor?.isActive("bulletList")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <List className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("有序列表")}
            active={editor?.isActive("orderedList")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("减少缩进")}
            disabled={!editor?.can().liftListItem("listItem")}
            onClick={() => editor?.chain().focus().liftListItem("listItem").run()}
          >
            <IndentDecrease className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("增加缩进")}
            disabled={!editor?.can().sinkListItem("listItem")}
            onClick={() => editor?.chain().focus().sinkListItem("listItem").run()}
          >
            <IndentIncrease className="h-4 w-4" />
          </ToolbarButton>
          <Separator orientation="vertical" className="mx-2 h-6" />
          <ToolbarButton
            label={uiText("左对齐")}
            active={editor?.isActive({ textAlign: "left" })}
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign("left").run()}
          >
            <AlignLeft className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("居中")}
            active={editor?.isActive({ textAlign: "center" })}
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign("center").run()}
          >
            <AlignCenter className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("右对齐")}
            active={editor?.isActive({ textAlign: "right" })}
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign("right").run()}
          >
            <AlignRight className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("引用")}
            active={editor?.isActive("blockquote")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            <Quote className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            label={uiText("代码块")}
            active={editor?.isActive("codeBlock")}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <Code2 className="h-4 w-4" />
          </ToolbarButton>
        </div>
      )}
      <div
        className={cn(
          "composer-editor relative flex min-h-[240px] min-w-0 flex-1 border-b focus-within:bg-card/40 sm:min-h-[280px]",
          "[&_.ProseMirror]:min-h-[240px] [&_.ProseMirror]:w-full [&_.ProseMirror]:flex-1 [&_.ProseMirror]:overflow-y-auto [&_.ProseMirror]:px-4 [&_.ProseMirror]:py-4 [&_.ProseMirror]:text-base [&_.ProseMirror]:leading-7 [&_.ProseMirror]:outline-none sm:[&_.ProseMirror]:min-h-[280px] sm:[&_.ProseMirror]:px-6 sm:[&_.ProseMirror]:py-5",
          "[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none [&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left [&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0 [&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground [&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]",
          "[&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_blockquote]:border-l-4 [&_.ProseMirror_blockquote]:border-border [&_.ProseMirror_blockquote]:pl-4 [&_.ProseMirror_blockquote]:text-muted-foreground [&_.ProseMirror_pre]:rounded-md [&_.ProseMirror_pre]:bg-muted [&_.ProseMirror_pre]:p-3",
          empty && "bg-background"
        )}
      >
        <EditorContent editor={editor} className="flex min-h-0 min-w-0 flex-1" />
      </div>
      {files.length > 0 && (
        <div className="border-t px-4 py-3 sm:px-6">
          <div className="flex flex-wrap gap-2">
            {files.map((file, index) => (
              <Badge
                key={`${file.name}-${file.size}-${index}`}
                variant="outline"
                className="h-8 gap-2 rounded-md px-2 font-normal"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span className="max-w-48 truncate">{file.name}</span>
                <span className="text-muted-foreground">{formatBytes(file.size)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-5 w-5 rounded-md"
                  onClick={() => onRemoveFile(index)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </Badge>
            ))}
          </div>
        </div>
      )}
      <InsertContentDialog
        state={insertDialog}
        onOpenChange={(open) => {
          if (!open) setInsertDialog(null)
        }}
        onConfirm={confirmInsert}
      />
      <ScheduleDialog
        open={scheduleOpen}
        onOpenChange={setScheduleOpen}
        onConfirm={(schedule) => {
          insertSchedule(schedule)
          setScheduleOpen(false)
        }}
      />
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="w-[min(92vw,44rem)] max-w-none">
          <DialogHeader>
            <DialogTitle>{uiText("邮件预览")}</DialogTitle>
          </DialogHeader>
          <div
            className="mail-html max-h-[60vh] overflow-y-auto rounded-md border bg-background p-5 text-sm leading-7"
            dangerouslySetInnerHTML={{
              __html: sanitizeComposerHtml(editor?.getHTML() || "") || "<p></p>",
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ToolbarTextButton({
  label,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string
  icon: React.ReactNode
  active?: boolean
  disabled?: boolean
  onClick?: () => void
}) {
  useUiLanguage()

  return (
    <Button
      type="button"
      variant={active ? "secondary" : "ghost"}
      size="sm"
      className={cn(
        "h-8 gap-1.5 rounded-md px-2 font-normal transition-all hover:bg-accent hover:text-foreground hover:shadow-sm",
        active && "border border-primary/30 bg-primary/10 text-primary shadow-sm"
      )}
      title={uiText(label)}
      aria-label={uiText(label)}
      aria-pressed={active || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
    >
      {icon}
      {uiText(label)}
    </Button>
  )
}

function InsertContentDialog({
  state,
  onOpenChange,
  onConfirm,
}: {
  state: InsertDialogState | null
  onOpenChange: (open: boolean) => void
  onConfirm: (value: InsertDialogValue) => void
}) {
  useUiLanguage()

  const kind = state?.kind || "link"
  const [url, setUrl] = React.useState("")
  const [text, setText] = React.useState("")
  const [alt, setAlt] = React.useState("")

  React.useEffect(() => {
    if (!state) return
    setUrl(state.url || "")
    setText(state.kind === "link" ? state.selectedText : "")
    setAlt(state.alt || "")
  }, [state])

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!url.trim()) return
    onConfirm({ url, text, alt })
    onOpenChange(false)
  }

  return (
    <Dialog open={!!state} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {kind === "link"
                ? state?.editing
                  ? uiText("编辑链接")
                  : uiText("插入链接")
                : state?.editing
                  ? uiText("编辑图片")
                  : uiText("插入图片")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="composer-insert-url">
              {kind === "link" ? uiText("链接地址") : uiText("图片地址")}
            </Label>
            <Input
              id="composer-insert-url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder={
                kind === "link" ? "https://example.com" : "https://example.com/image.png"
              }
              autoFocus
            />
          </div>
          {kind === "link" ? (
            <div className="grid gap-2">
              <Label htmlFor="composer-insert-text">{uiText("显示文字")}</Label>
              <Input
                id="composer-insert-text"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={uiText("默认使用链接地址")}
              />
            </div>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor="composer-insert-alt">{uiText("替代文字")}</Label>
              <Input
                id="composer-insert-alt"
                value={alt}
                onChange={(event) => setAlt(event.target.value)}
                placeholder={uiText("图片说明")}
              />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {uiText("取消")}
            </Button>
            <Button type="submit">{state?.editing ? uiText("更新") : uiText("插入")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const durationOptions = [
  { value: "15", label: "15分钟" },
  { value: "30", label: "30分钟" },
  { value: "60", label: "1小时" },
  { value: "120", label: "2小时" },
  { value: "1440", label: "1天" },
]
const reminderOptions = [
  { value: "0", label: "准时" },
  { value: "5", label: "5分钟前" },
  { value: "15", label: "15分钟前" },
  { value: "30", label: "30分钟前" },
  { value: "60", label: "1小时前" },
  { value: "1440", label: "1天前" },
]
const repeatOptions = [
  { value: "none", label: "永不" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "yearly", label: "每年" },
] as const

function ScheduleDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (schedule: ScheduleDraft) => void
}) {
  useUiLanguage()

  const [duration, setDuration] = React.useState("60")
  const [reminder, setReminder] = React.useState("15")
  const [repeat, setRepeat] = React.useState<ScheduleDraft["repeat"]>("none")
  const [allDay, setAllDay] = React.useState(false)
  const [customDuration, setCustomDuration] = React.useState(false)
  const [customReminder, setCustomReminder] = React.useState(false)
  const [lunar, setLunar] = React.useState(false)
  const defaultStart = open ? defaultScheduleStartValue() : ""
  const { toast } = useToast()

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const title = String(form.get("title") || "").trim()
    if (!title) {
      toast({ title: "请输入日程主题" })
      return
    }
    const durationMinutes = customDuration
      ? Number(form.get("customDuration") || 60)
      : Number(duration)
    const reminderMinutes = customReminder
      ? Number(form.get("customReminder") || 15)
      : Number(reminder)
    onConfirm({
      title,
      start: String(form.get("start") || defaultStart),
      durationMinutes: Math.max(1, durationMinutes || 60),
      reminderMinutes: Math.max(0, reminderMinutes || 0),
      repeat,
      allDay,
      customDuration,
      customReminder,
      lunar,
      location: String(form.get("location") || ""),
      description: String(form.get("description") || ""),
    })
    event.currentTarget.reset()
    setDuration("60")
    setReminder("15")
    setRepeat("none")
    setAllDay(false)
    setCustomDuration(false)
    setCustomReminder(false)
    setLunar(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(92vw,36rem)] max-w-none">
        <DialogHeader>
          <DialogTitle>{uiText("新建日程")}</DialogTitle>
        </DialogHeader>
        <form className="space-y-5" onSubmit={submit}>
          <Input
            name="title"
            placeholder={uiText("输入日程主题")}
            className="h-11 border-0 border-b px-0 text-lg shadow-none focus-visible:ring-0"
          />
          <div className="grid gap-4">
            <ScheduleRow label={uiText("开始")}>
              <Input
                name="start"
                type={allDay ? "date" : "datetime-local"}
                defaultValue={allDay ? defaultStart.slice(0, 10) : defaultStart}
                className="h-11"
              />
              <CheckLabel
                id="schedule-all-day"
                label={uiText("全天")}
                checked={allDay}
                onCheckedChange={setAllDay}
              />
            </ScheduleRow>
            <ScheduleRow label={uiText("持续")}>
              {customDuration ? (
                <Input
                  name="customDuration"
                  type="number"
                  min={1}
                  defaultValue="60"
                  className="h-11"
                />
              ) : (
                <Select value={duration} onValueChange={setDuration}>
                  <SelectTrigger className="h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {durationOptions.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {uiText(item.label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <CheckLabel
                id="schedule-custom-duration"
                label={uiText("自定义")}
                checked={customDuration}
                onCheckedChange={setCustomDuration}
              />
            </ScheduleRow>
            <ScheduleRow label={uiText("提醒")}>
              {customReminder ? (
                <Input
                  name="customReminder"
                  type="number"
                  min={0}
                  defaultValue="15"
                  className="h-11"
                />
              ) : (
                <Select value={reminder} onValueChange={setReminder}>
                  <SelectTrigger className="h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {reminderOptions.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {uiText(item.label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <CheckLabel
                id="schedule-custom-reminder"
                label={uiText("自定义")}
                checked={customReminder}
                onCheckedChange={setCustomReminder}
              />
            </ScheduleRow>
            <ScheduleRow label={uiText("重复")}>
              <Select
                value={repeat}
                onValueChange={(value) => setRepeat(value as ScheduleDraft["repeat"])}
              >
                <SelectTrigger className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {repeatOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {uiText(item.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <CheckLabel
                id="schedule-lunar"
                label={uiText("农历")}
                checked={lunar}
                onCheckedChange={setLunar}
              />
            </ScheduleRow>
            <ScheduleRow label={uiText("位置")}>
              <Input name="location" placeholder={uiText("请输入位置")} className="h-11" />
            </ScheduleRow>
            <ScheduleRow label={uiText("描述")}>
              <Input name="description" placeholder={uiText("输入描述")} className="h-11" />
            </ScheduleRow>
          </div>
          <DialogFooter>
            <Button type="submit">{uiText("确定")}</Button>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {uiText("取消")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ScheduleRow({ label, children }: { label: string; children: React.ReactNode }) {
  useUiLanguage()

  return (
    <div className="grid gap-2 sm:grid-cols-[3rem_minmax(0,1fr)_5.5rem] sm:items-center">
      <Label className="text-base font-normal">{uiText(label)}</Label>
      {children}
    </div>
  )
}

function CheckLabel({
  id,
  label,
  checked,
  onCheckedChange,
}: {
  id: string
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  useUiLanguage()

  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <Label htmlFor={id} className="cursor-pointer text-sm font-normal">
        {uiText(label)}
      </Label>
    </div>
  )
}

function ToolbarButton({
  label,
  children,
  active,
  onClick,
  disabled,
}: {
  label: string
  children: React.ReactNode
  active?: boolean
  onClick?: () => void
  disabled?: boolean
}) {
  useUiLanguage()

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        "h-8 w-8 rounded-md border border-transparent text-muted-foreground transition-all hover:border-border hover:bg-accent hover:text-foreground hover:shadow-sm",
        active &&
          "border-primary/35 bg-primary/10 text-primary shadow-sm hover:bg-primary/15 hover:text-primary"
      )}
      title={uiText(label)}
      aria-label={uiText(label)}
      aria-pressed={active || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </Button>
  )
}

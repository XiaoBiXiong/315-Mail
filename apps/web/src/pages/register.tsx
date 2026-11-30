import { errorMessage } from "@/lib/ui-errors"
import { LanguageSelector } from "@/components/language-selector"
import { uiText, useLanguage as useUiLanguage } from "@/lib/language"
import * as React from "react"
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, ArrowRight, UserPlus } from "lucide-react"
import { api } from "@/lib/api"
import type { PublicDomain } from "@/lib/api"
import { useMe } from "@/hooks/use-me"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useToast } from "@/hooks/use-toast"
import { PasswordInput } from "@/components/ui/password-input"
import { TurnstileBox } from "@/components/turnstile-box"
import { validatePasswordConfirm } from "@/lib/validation"
import { cn } from "@/lib/utils"

export function RegisterPage() {
  useUiLanguage()

  const me = useMe()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { toast } = useToast()
  const publicSettings = useQuery({ queryKey: ["public-settings"], queryFn: api.publicSettings })
  const linuxDoRegistration = params.get("linuxdo") === "complete"
  const pendingLinuxDo = useQuery({
    queryKey: ["linuxdo-pending-registration"],
    queryFn: api.linuxDoPendingRegistration,
    enabled: linuxDoRegistration,
    retry: false,
  })
  const [turnstileToken, setTurnstileToken] = React.useState("")
  const [domainId, setDomainId] = React.useState("")
  const [username, setUsername] = React.useState("")
  const [localPart, setLocalPart] = React.useState("")
  const [createMailbox, setCreateMailbox] = React.useState(true)
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({})
  const domains: PublicDomain[] = linuxDoRegistration
    ? pendingLinuxDo.data?.domains || []
    : publicSettings.data?.mailboxDomains || []
  const chosenDomainId = domains.some((d) => d.id === domainId) ? domainId : domains[0]?.id || ""
  const selectedDomain = domains.find((d) => d.id === chosenDomainId)

  const register = useMutation({
    mutationFn: (form: FormData) => {
      const password = String(form.get("password") || "")
      const confirmPassword = String(form.get("confirmPassword") || "")
      validatePasswordConfirm(password, confirmPassword)

      if (linuxDoRegistration) {
        const localPart = String(form.get("localPart") || "").trim()
        if (!chosenDomainId || !selectedDomain || !localPart)
          throw new Error("请选择邮箱域名并填写邮箱前缀")
        return api.linuxDoRegister({
          domainId: chosenDomainId,
          localPart,
          username,
          displayName: String(form.get("displayName") || ""),
          password,
          turnstileToken,
        })
      }

      if (createMailbox && selectedDomain) {
        const localPart = String(form.get("localPart") || "").trim()
        if (!localPart) throw new Error("请输入邮箱前缀")
        return api.register({
          username,
          displayName: String(form.get("displayName") || ""),
          password,
          turnstileToken,
          domainId: chosenDomainId,
          localPart,
          inviteCode: String(form.get("inviteCode") || ""),
        })
      }

      return api.register({
        username,
        displayName: String(form.get("displayName") || ""),
        password,
        turnstileToken,
        inviteCode: String(form.get("inviteCode") || ""),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] })
      toast({ title: linuxDoRegistration ? "Linux.do 账号注册成功" : "注册成功" })
      navigate("/profile", { replace: true })
    },
    onError: (e) => toast({ title: "注册失败", description: errorMessage(e) }),
  })
  const turnstileRequired = !!publicSettings.data?.turnstileEnabled
  if (me.data?.user) return <Navigate to="/" replace />
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/20 px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="mb-7 text-center">
          <div className="flex justify-end">
            <LanguageSelector />
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">
            {publicSettings.data?.siteTitle || "315Mail"}
          </h1>
        </div>
        <div className="rounded-lg border bg-background p-6 shadow-sm sm:p-7">
          <div className="mb-6 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <UserPlus className="h-4 w-4" />
            {linuxDoRegistration ? uiText("补全 Linux.do 注册信息") : uiText("注册账号")}
          </div>
          {linuxDoRegistration && pendingLinuxDo.isLoading ? (
            <div className="rounded-md bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">
              {uiText("正在加载已验证的 Linux.do 账号...")}
            </div>
          ) : linuxDoRegistration && pendingLinuxDo.isError ? (
            <div className="space-y-5">
              <div className="rounded-md bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">
                {uiText(errorMessage(pendingLinuxDo.error))}
              </div>
              <Button type="button" variant="outline" className="h-11 w-full text-base" asChild>
                <Link to="/login">
                  <ArrowLeft className="h-4 w-4" />
                  {uiText("重新登录")}
                </Link>
              </Button>
            </div>
          ) : linuxDoRegistration && pendingLinuxDo.isSuccess && domains.length === 0 ? (
            <div className="space-y-5">
              <div className="rounded-md bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">
                {uiText("当前没有可用于注册的邮箱域名")}
              </div>
              <Button type="button" variant="outline" className="h-11 w-full text-base" asChild>
                <Link to="/login">
                  <ArrowLeft className="h-4 w-4" />
                  {uiText("返回登录")}
                </Link>
              </Button>
            </div>
          ) : !linuxDoRegistration &&
            publicSettings.isSuccess &&
            !publicSettings.data.openRegistration &&
            !publicSettings.data.inviteRegistrationEnabled ? (
            <div className="space-y-5">
              <div className="rounded-md bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">
                {uiText("当前未开放注册")}
              </div>
              <Button type="button" variant="outline" className="h-11 w-full text-base" asChild>
                <Link to="/login">
                  <ArrowLeft className="h-4 w-4" />
                  {uiText("返回登录")}
                </Link>
              </Button>
            </div>
          ) : (
            <form
              className="space-y-5"
              noValidate
              onInvalid={(e) => {
                e.preventDefault()
                const input = e.target as HTMLInputElement
                let message = "请检查此项"
                if (input.name === "username") {
                  message = input.validity.valueMissing
                    ? "请输入用户名"
                    : input.validity.tooShort
                      ? "用户名至少 5 位"
                      : "用户名含不支持的字符"
                } else if (input.name === "password") {
                  message = input.validity.valueMissing ? "请输入密码" : "密码至少 9 位"
                } else if (input.name === "confirmPassword") {
                  message = input.validity.valueMissing ? "请再次输入密码" : "密码至少 9 位"
                } else if (input.name === "localPart") {
                  message = "请输入邮箱前缀"
                } else if (input.name === "inviteCode") {
                  message = "请输入邀请码"
                }
                setFieldErrors((errors) => ({ ...errors, [input.name]: message }))
              }}
              onInput={(e) => {
                const name = (e.target as HTMLInputElement).name
                setFieldErrors((errors) => (errors[name] ? { ...errors, [name]: "" } : errors))
              }}
              onSubmit={(e) => {
                e.preventDefault()
                setFieldErrors({})
                if (!e.currentTarget.checkValidity()) {
                  e.currentTarget.querySelector<HTMLInputElement>(":invalid")?.focus()
                  return
                }
                const form = new FormData(e.currentTarget)
                if (form.get("password") !== form.get("confirmPassword")) {
                  setFieldErrors({ confirmPassword: "两次输入的密码不一致" })
                  e.currentTarget.querySelector<HTMLInputElement>("#confirmPassword")?.focus()
                  return
                }
                if (turnstileRequired && !turnstileToken) {
                  toast({ title: "请先完成人机验证" })
                  return
                }
                register.mutate(form)
              }}
            >
              {linuxDoRegistration && pendingLinuxDo.data && (
                <div className="rounded-md bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                  {uiText("已验证 Linux.do 用户{0}", [" "])}
                  <span className="font-medium text-foreground">
                    @{pendingLinuxDo.data.username}
                  </span>
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="displayName" className="text-sm font-medium">
                  {uiText("昵称")}
                </Label>
                <Input
                  id="displayName"
                  name="displayName"
                  autoComplete="name"
                  defaultValue={linuxDoRegistration ? pendingLinuxDo.data?.displayName : ""}
                  className="h-11 text-base"
                />
              </div>
              {!linuxDoRegistration && domains.length > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="createMailbox">{uiText("创建首个邮箱")}</Label>
                  <Switch
                    id="createMailbox"
                    checked={createMailbox}
                    onCheckedChange={setCreateMailbox}
                  />
                </div>
              )}
              {domains.length > 0 && (linuxDoRegistration || createMailbox) ? (
                <div className="space-y-2">
                  <Label htmlFor="localPart" className="text-sm font-medium">
                    {uiText("邮箱地址")}
                  </Label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_150px]">
                    <Input
                      id="localPart"
                      name="localPart"
                      className="h-11 text-base"
                      value={localPart}
                      onChange={(e) => setLocalPart(e.target.value)}
                      placeholder={uiText("邮箱前缀")}
                      aria-invalid={!!fieldErrors.localPart}
                      aria-describedby={fieldErrors.localPart ? "localPart-error" : undefined}
                      required
                    />
                    <Select value={chosenDomainId} onValueChange={setDomainId} required>
                      <SelectTrigger className="h-11">
                        <SelectValue placeholder={uiText("选择域名")} />
                      </SelectTrigger>
                      <SelectContent>
                        {domains.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <RegistrationFieldError name="localPart" message={fieldErrors.localPart} />
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="username">{uiText("用户名")}</Label>
                <Input
                  id="username"
                  name="username"
                  autoComplete="username"
                  required
                  minLength={5}
                  maxLength={32}
                  pattern={"[a-zA-Z0-9_.+!！@#￥¥%&*\\-]{5,32}"}
                  className={cn("h-11 text-base", fieldErrors.username && "border-destructive")}
                  aria-invalid={!!fieldErrors.username}
                  aria-describedby={fieldErrors.username ? "username-error" : undefined}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
                <RegistrationFieldError name="username" message={fieldErrors.username} />
              </div>
              {!linuxDoRegistration &&
                publicSettings.data?.inviteRegistrationEnabled &&
                !publicSettings.data.openRegistration && (
                  <div className="space-y-2">
                    <Label htmlFor="inviteCode" className="text-sm font-medium">
                      {uiText("邀请码")}
                    </Label>
                    <Input
                      id="inviteCode"
                      name="inviteCode"
                      autoComplete="off"
                      required
                      className="h-11 font-mono text-base uppercase"
                      placeholder={uiText("请输入邀请码")}
                      aria-invalid={!!fieldErrors.inviteCode}
                      aria-describedby={fieldErrors.inviteCode ? "inviteCode-error" : undefined}
                    />
                    <RegistrationFieldError name="inviteCode" message={fieldErrors.inviteCode} />
                  </div>
                )}
              <div className="space-y-2">
                <Label htmlFor="password" className="text-sm font-medium">
                  {uiText("密码")}
                </Label>
                <PasswordInput
                  id="password"
                  name="password"
                  autoComplete="new-password"
                  minLength={9}
                  required
                  className={cn("h-11 text-base", fieldErrors.password && "border-destructive")}
                  aria-invalid={!!fieldErrors.password}
                  aria-describedby={fieldErrors.password ? "password-error" : undefined}
                />
                <RegistrationFieldError name="password" message={fieldErrors.password} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPassword" className="text-sm font-medium">
                  {uiText("确认密码")}
                </Label>
                <PasswordInput
                  id="confirmPassword"
                  name="confirmPassword"
                  autoComplete="new-password"
                  minLength={9}
                  required
                  className={cn(
                    "h-11 text-base",
                    fieldErrors.confirmPassword && "border-destructive"
                  )}
                  aria-invalid={!!fieldErrors.confirmPassword}
                  aria-describedby={
                    fieldErrors.confirmPassword ? "confirmPassword-error" : undefined
                  }
                />
                <RegistrationFieldError
                  name="confirmPassword"
                  message={fieldErrors.confirmPassword}
                />
              </div>
              {turnstileRequired && (
                <TurnstileBox
                  siteKey={publicSettings.data?.turnstileSiteKey || ""}
                  onToken={setTurnstileToken}
                />
              )}
              <Button
                className="h-11 w-full text-base"
                disabled={
                  register.isPending ||
                  publicSettings.isLoading ||
                  (linuxDoRegistration && pendingLinuxDo.isLoading)
                }
              >
                {register.isPending
                  ? uiText("注册中...")
                  : linuxDoRegistration
                    ? uiText("完成注册")
                    : uiText("注册")}
                {!register.isPending && <ArrowRight className="h-4 w-4" />}
              </Button>
            </form>
          )}
        </div>
        {!linuxDoRegistration &&
          !(
            publicSettings.isSuccess &&
            !publicSettings.data.openRegistration &&
            !publicSettings.data.inviteRegistrationEnabled
          ) && (
            <div className="mt-5 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <span>{uiText("已有账号？")}</span>
              <Button type="button" variant="link" className="h-auto px-0 text-sm" asChild>
                <Link to="/login">{uiText("返回登录")}</Link>
              </Button>
            </div>
          )}
      </div>
    </div>
  )
}

function RegistrationFieldError({ name, message }: { name: string; message?: string }) {
  return message ? (
    <p id={`${name}-error`} className="text-xs leading-5 text-destructive" role="alert">
      {uiText(message)}
    </p>
  ) : null
}

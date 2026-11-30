import { RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { uiText, useLanguage } from "@/lib/language"

export function RouteError() {
  useLanguage()

  return (
    <main
      className="grid min-h-screen place-items-center bg-background px-4 text-foreground"
      data-lanqin-i18n-ignore
    >
      <section className="w-full max-w-sm space-y-6 rounded-lg border p-6 text-center">
        <h1 className="text-lg font-semibold" role="alert">
          {uiText("页面加载失败")}
        </h1>
        <div className="flex flex-wrap justify-center gap-3">
          <Button onClick={() => window.location.reload()}>
            <RefreshCw className="mr-2 h-4 w-4" />
            {uiText("重新加载")}
          </Button>
          <Button variant="outline" asChild>
            <a href="/">{uiText("返回首页")}</a>
          </Button>
        </div>
      </section>
    </main>
  )
}

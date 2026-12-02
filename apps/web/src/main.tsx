import React from "react"
import ReactDOM from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Navigate, RouterProvider, createBrowserRouter } from "react-router-dom"
import { Toaster } from "@/components/ui/toaster"
import { LanguageDomSync, ensureLanguageData, getInitialLanguage } from "@/lib/language"
import { SiteTitleSync } from "@/components/site-title-sync"
import { PrivateShell } from "@/components/private-shell"
const AdminOnly = React.lazy(() =>
  import("@/components/admin-only").then((m) => ({ default: m.AdminOnly }))
)
import { RouteError } from "@/components/route-error"
import { AuthLoading } from "@/components/auth-states"
import "./index.css"

const loadLoginPage = () =>
  import("@/pages/login").then((module) => ({ default: module.LoginPage }))
const LoginPage = React.lazy(loadLoginPage)
const loadRegisterPage = () =>
  import("@/pages/register").then((module) => ({ default: module.RegisterPage }))
const RegisterPage = React.lazy(loadRegisterPage)
const loadMailPage = () => import("@/pages/mail").then((module) => ({ default: module.MailPage }))
const MailPage = React.lazy(loadMailPage)
const AdminPage = React.lazy(() =>
  import("@/pages/admin").then((module) => ({ default: module.AdminPage }))
)
const ProfilePage = React.lazy(() =>
  import("@/pages/profile").then((module) => ({ default: module.ProfilePage }))
)
const LongLinkPage = React.lazy(() =>
  import("@/pages/long-link").then((m) => ({ default: m.LongLinkPage }))
)
const NotFoundPage = React.lazy(() =>
  import("@/pages/not-found").then((module) => ({ default: module.NotFoundPage }))
)

function lazyPage(element: React.ReactNode) {
  return <React.Suspense fallback={<AuthLoading />}>{element}</React.Suspense>
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 10_000 } },
})
const router = createBrowserRouter([
  { path: "/long-link", element: lazyPage(<LongLinkPage />), errorElement: <RouteError /> },
  { path: "/login", element: lazyPage(<LoginPage />), errorElement: <RouteError /> },
  { path: "/register", element: lazyPage(<RegisterPage />), errorElement: <RouteError /> },
  {
    path: "/",
    element: <PrivateShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: lazyPage(<MailPage />) },
      { path: "mail", element: <Navigate to="/" replace /> },
      { path: "mail/starred", element: <Navigate to="/" replace /> },
      { path: "profile", element: lazyPage(<ProfilePage />) },
      { path: "admin", element: <AdminOnly>{lazyPage(<AdminPage />)}</AdminOnly> },
    ],
  },
  { path: "*", element: lazyPage(<NotFoundPage />), errorElement: <RouteError /> },
])

async function start() {
  const pathname = window.location.pathname.replace(/\/$/, "") || "/"
  if (pathname === "/register") {
    void loadRegisterPage().catch(() => undefined)
  } else {
    void loadLoginPage().catch(() => undefined)
  }
  await ensureLanguageData(getInitialLanguage()).catch(() => undefined)
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <SiteTitleSync />
        <Toaster />
        <LanguageDomSync />
      </QueryClientProvider>
    </React.StrictMode>
  )
}
void start()

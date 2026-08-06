import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import {
  LayoutGrid,
  UploadCloud,
  Files,
  Sparkle,
  Table2,
  Boxes,
  FileBarChart,
  Search,
  History,
  Settings,
  User,
  LogOut,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

const NAV = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutGrid },
  { to: "/upload", label: "Upload", icon: UploadCloud },
  { to: "/documents", label: "Documents", icon: Files },
  { to: "/assistant", label: "Assistant", icon: Sparkle },
  { to: "/extracted", label: "Extracted Data", icon: Table2 },
  { to: "/workspaces", label: "Workspaces", icon: Boxes },
  { to: "/reports", label: "Reports", icon: FileBarChart },
  { to: "/search", label: "Search", icon: Search },
  { to: "/history", label: "History", icon: History },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/profile", label: "Profile", icon: User },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="min-h-screen">
      {/* Desktop rail */}
      <aside className="fixed left-4 top-4 bottom-4 z-40 hidden md:block">
        <nav className="surface group/rail flex h-full w-[68px] flex-col rounded-[26px] p-2.5 transition-[width] duration-500 [transition-timing-function:var(--ease-quiet)] hover:w-[228px]">
          <Link
            to="/dashboard"
            className="mb-3 flex h-11 shrink-0 items-center gap-3 overflow-hidden rounded-2xl px-3.5"
          >
            <span className="text-sm font-semibold tracking-[0.22em]">TX</span>
            <span className="whitespace-nowrap text-sm font-semibold tracking-[0.22em] opacity-0 transition-opacity duration-300 group-hover/rail:opacity-100">
              AXXY
            </span>
          </Link>

          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden">
            {NAV.map(({ to, label, icon: Icon }) => {
              const active = pathname === to || pathname.startsWith(`${to}/`);
              return (
                <Link
                  key={to}
                  to={to}
                  className={cn(
                    "flex h-11 shrink-0 items-center gap-3.5 overflow-hidden rounded-2xl px-3.5 transition-colors duration-300",
                    active
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.6} />
                  <span className="whitespace-nowrap text-sm opacity-0 transition-opacity duration-300 group-hover/rail:opacity-100">
                    {label}
                  </span>
                </Link>
              );
            })}
          </div>

          <button
            onClick={signOut}
            className="mt-1 flex h-11 shrink-0 items-center gap-3.5 overflow-hidden rounded-2xl px-3.5 text-muted-foreground transition-colors duration-300 hover:bg-accent/60 hover:text-foreground"
          >
            <LogOut className="h-[18px] w-[18px] shrink-0" strokeWidth={1.6} />
            <span className="whitespace-nowrap text-sm opacity-0 transition-opacity duration-300 group-hover/rail:opacity-100">
              Sign out
            </span>
          </button>
        </nav>
      </aside>

      {/* Mobile bar */}
      <nav className="surface fixed inset-x-3 bottom-3 z-40 flex items-center justify-between rounded-[22px] px-2 py-1.5 md:hidden">
        {NAV.slice(0, 5).map(({ to, label, icon: Icon }) => {
          const active = pathname === to || pathname.startsWith(`${to}/`);
          return (
            <Link
              key={to}
              to={to}
              aria-label={label}
              className={cn(
                "flex h-11 flex-1 items-center justify-center rounded-2xl transition-colors",
                active ? "bg-accent text-foreground" : "text-muted-foreground",
              )}
            >
              <Icon className="h-[19px] w-[19px]" strokeWidth={1.6} />
            </Link>
          );
        })}
        <Link
          to="/settings"
          aria-label="Settings"
          className={cn(
            "flex h-11 flex-1 items-center justify-center rounded-2xl transition-colors",
            pathname === "/settings" ? "bg-accent text-foreground" : "text-muted-foreground",
          )}
        >
          <Settings className="h-[19px] w-[19px]" strokeWidth={1.6} />
        </Link>
      </nav>

      <main className="px-5 pb-28 pt-8 md:pb-16 md:pl-[104px] md:pr-10 md:pt-14">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
    </div>
  );
}

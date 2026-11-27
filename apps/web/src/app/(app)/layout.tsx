"use client";

import { Building2, CalendarClock, CheckSquare, LayoutDashboard, LogOut, Menu, Settings, Workflow } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { MeProvider } from "@/components/session";
import { cn, Spinner } from "@/components/ui";
import { initials } from "@/lib/format";
import { trpc } from "@/lib/trpc";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/companies", label: "Companies", icon: Building2 },
  { href: "/renewals", label: "Renewals", icon: CalendarClock },
  { href: "/tasks", label: "Tasks", icon: CheckSquare },
  { href: "/playbooks", label: "Playbooks", icon: Workflow },
  { href: "/settings", label: "Settings", icon: Settings },
];

const ROLE_LABELS = { admin: "Admin", csm: "CSM", viewer: "Viewer" } as const;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const me = trpc.auth.me.useQuery();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const logout = trpc.auth.logout.useMutation({
    onSuccess: () => {
      utils.auth.me.setData(undefined, null);
      utils.invalidate();
      router.replace("/login");
    },
  });

  useEffect(() => {
    if (me.isSuccess && !me.isFetching && !me.data) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [me.isSuccess, me.isFetching, me.data, router, pathname]);
  useEffect(() => setOpen(false), [pathname]);

  if (!me.data) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const nav = (
    <nav className="flex flex-1 flex-col gap-0.5 px-2">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium",
              active ? "bg-leaf-50 text-leaf-900" : "text-muted hover:bg-black/5 hover:text-ink",
            )}
          >
            <Icon className={cn("size-4", active && "text-leaf-600")} />
            {label}
          </Link>
        );
      })}
    </nav>
  );

  const user = (
    <div className="flex items-center gap-2 border-t border-line px-3 py-3">
      <div className="flex size-8 items-center justify-center rounded-full bg-leaf-100 text-xs font-semibold text-leaf-900">
        {initials(me.data.name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{me.data.name}</div>
        <div className="truncate text-xs text-muted">{ROLE_LABELS[me.data.role]}</div>
      </div>
      <button onClick={() => logout.mutate()} className="rounded p-1.5 text-muted hover:bg-black/5 hover:text-ink" title="Sign out" aria-label="Sign out">
        <LogOut className="size-4" />
      </button>
    </div>
  );

  return (
    <MeProvider value={me.data}>
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-line bg-white md:flex">
          <div className="px-4 py-4">
            <Logo />
          </div>
          {nav}
          {user}
        </aside>
        {open && (
          <div className="fixed inset-0 z-30 bg-ink/30 md:hidden" onClick={() => setOpen(false)}>
            <aside className="flex h-full w-60 flex-col bg-white" onClick={(e) => e.stopPropagation()}>
              <div className="px-4 py-4">
                <Logo />
              </div>
              {nav}
              {user}
            </aside>
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 border-b border-line bg-white px-4 py-2.5 md:hidden">
            <button onClick={() => setOpen(true)} className="rounded p-1.5 hover:bg-canvas" aria-label="Open menu">
              <Menu className="size-5" />
            </button>
            <Logo />
          </div>
          <main className="mx-auto max-w-7xl px-4 py-6 md:px-8">{children}</main>
        </div>
      </div>
    </MeProvider>
  );
}

"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@raven-agent/ui/lib/utils";

import { ModeToggle } from "./mode-toggle";
import UserMenu from "./user-menu";

const links = [
  { to: "/agent", label: "Agent" },
] as const;

export default function Header() {
  const pathname = usePathname();

  return (
    <header>
      <div className="flex flex-row items-center justify-between px-4 h-11">
        <div className="flex items-center gap-5">
          <Link href="/agent" className="font-mono text-sm font-bold tracking-tight flex items-center gap-0.5">
            <span className="text-foreground">raven</span>
            <span className="text-primary">.</span>
            <span className="text-muted-foreground font-normal">agent</span>
          </Link>
          <nav className="flex gap-0.5">
            {links.map(({ to, label }) => {
              const active = pathname === to || pathname.startsWith(to + "/");
              return (
                <Link
                  key={to}
                  href={to}
                  className={cn(
                    "px-2.5 py-1 text-xs rounded-sm transition-colors",
                    active
                      ? "bg-primary/10 text-primary font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/60",
                  )}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-1.5">
          <ModeToggle />
          <UserMenu />
        </div>
      </div>
      <div className="h-px bg-border" />
    </header>
  );
}

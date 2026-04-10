"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@raven-agent/ui/lib/utils";

import { ModeToggle } from "./mode-toggle";
import UserMenu from "./user-menu";

const links = [
  { to: "/agent", label: "Agent" },
  { to: "/prompts", label: "Prompts" },
  { to: "/tools", label: "Tools" },
  { to: "/mcp", label: "MCP" },
  { to: "/centrala", label: "Centrala" },
] as const;

export default function Header() {
  const pathname = usePathname();

  return (
    <div>
      <div className="flex flex-row items-center justify-between px-4 py-2">
        <div className="flex items-center gap-6">
          <Link href="/agent" className="font-mono text-sm font-bold tracking-tight">
            raven<span className="text-primary">.</span>agent
          </Link>
          <nav className="flex gap-1">
            {links.map(({ to, label }) => {
              const active = pathname === to || pathname.startsWith(to + "/");
              return (
                <Link
                  key={to}
                  href={to}
                  className={cn(
                    "px-2.5 py-1 text-xs rounded-none transition-colors",
                    active
                      ? "bg-muted text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <ModeToggle />
          <UserMenu />
        </div>
      </div>
      <div className="h-px bg-border" />
    </div>
  );
}

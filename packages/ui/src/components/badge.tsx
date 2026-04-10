import { cn } from "@raven-agent/ui/lib/utils";
import * as React from "react";

type BadgeVariant = "default" | "success" | "warning" | "destructive" | "outline" | "secondary";

const variantClasses: Record<BadgeVariant, string> = {
  default: "bg-primary/10 text-primary border-primary/20",
  success: "bg-green-500/10 text-green-600 border-green-500/20 dark:text-green-400",
  warning: "bg-yellow-500/10 text-yellow-600 border-yellow-500/20 dark:text-yellow-400",
  destructive: "bg-destructive/10 text-destructive border-destructive/20",
  outline: "bg-transparent border-border text-foreground",
  secondary: "bg-secondary text-secondary-foreground border-transparent",
};

function Badge({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"span"> & { variant?: BadgeVariant }) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex items-center rounded-none border px-1.5 py-0.5 text-[10px] font-medium",
        variantClasses[variant],
        className,
      )}
      {...props}
    />
  );
}

export { Badge, type BadgeVariant };

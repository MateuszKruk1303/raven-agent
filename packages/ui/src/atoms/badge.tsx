import { cn } from "../lib/utils";
import * as React from "react";

type BadgeVariant = "default" | "success" | "warning" | "destructive" | "outline" | "secondary";

const variantClasses: Record<BadgeVariant, string> = {
  default: "bg-primary/10 text-primary border-primary/25 dark:bg-primary/15",
  success: "bg-success/10 text-success border-success/25 dark:bg-success/15",
  warning: "bg-warning/10 text-warning border-warning/25 dark:bg-warning/15",
  destructive: "bg-destructive/10 text-destructive border-destructive/25 dark:bg-destructive/15",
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
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium leading-none",
        variantClasses[variant],
        className,
      )}
      {...props}
    />
  );
}

export { Badge, type BadgeVariant };

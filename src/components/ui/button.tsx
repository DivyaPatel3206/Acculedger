import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * Buttons (design spec): one primary (filled teal) per view; secondary is outlined; ghost is quiet; danger only for
 * destructive actions. Touch targets are 44 px tall on phones, 40 px from the sm breakpoint. Press: darker, settles 1 px.
 */
const variants = cva(
  "inline-flex select-none items-center justify-center gap-2 font-medium transition-[background-color,border-color,color,transform] duration-75 active:translate-y-px disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        primary: "bg-[var(--brand)] text-[var(--on-brand)] hover:bg-[var(--brand-hover)]",
        secondary: "border border-[var(--ink)] bg-transparent text-[var(--ink)] hover:bg-[var(--surface-1)]",
        ghost: "border border-[var(--line-strong)] bg-transparent text-[var(--ink)] hover:bg-[var(--surface-1)]",
        quiet: "text-[var(--brand)] underline decoration-[var(--line-strong)] underline-offset-4 hover:decoration-[var(--brand)]",
        danger: "border border-[var(--danger-line)] bg-[var(--surface-0)] text-[var(--danger)] hover:bg-[var(--danger-bg)]",
      },
      size: {
        md: "min-h-11 px-4 text-[0.9375rem] sm:min-h-10",
        sm: "min-h-11 px-3 text-[0.8125rem] sm:min-h-9",
        lg: "min-h-12 px-5 text-base",
      },
      block: { true: "w-full", false: "" },
    },
    defaultVariants: { variant: "primary", size: "md", block: false },
  },
);
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof variants> {
  asChild?: boolean;
}
export function Button({ className, variant, size, block, asChild, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(variants({ variant, size, block }), className)} {...props} />;
}
export const buttonClass = ({ className, ...o }: VariantProps<typeof variants> & { className?: string } = {}) => cn(variants(o), className);

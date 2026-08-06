import { cn } from "@/lib/utils";
import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react";

/* ---------------- Button ---------------- */

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "quiet" | "ghost";
  size?: "sm" | "md" | "lg";
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "primary", size = "md", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      className={cn(
        "press inline-flex select-none items-center justify-center gap-2 rounded-full font-medium tracking-tight",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-45",
        size === "sm" && "h-9 px-4 text-[0.8125rem]",
        size === "md" && "h-11 px-6 text-[0.9375rem]",
        size === "lg" && "h-13 px-8 text-base",
        variant === "primary" &&
          "bg-primary text-primary-foreground shadow-[var(--shadow-soft)] hover:shadow-[var(--shadow-lift)]",
        variant === "quiet" &&
          "border border-border bg-card/70 text-foreground backdrop-blur-md hover:bg-card",
        variant === "ghost" && "text-muted-foreground hover:bg-accent hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
});

/* ---------------- Card ---------------- */

export function Card({
  className,
  children,
  interactive = false,
  style,
}: {
  className?: string;
  children: ReactNode;
  interactive?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <div
      style={style}
      className={cn(
        "surface reveal rounded-3xl",
        interactive && "lift metal-edge group",
        className,
      )}
    >
      {children}
    </div>
  );
}


/* ---------------- Skeleton ---------------- */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("shimmer rounded-xl", className)} />;
}

/* ---------------- Empty state ---------------- */

export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="settle flex flex-col items-center justify-center rounded-3xl border border-dashed border-border/70 px-8 py-20 text-center">
      <p className="text-lg font-medium tracking-tight">{title}</p>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      {action ? <div className="mt-7">{action}</div> : null}
    </div>
  );
}

/* ---------------- Animated counter ---------------- */

export function Counter({
  value,
  suffix = "",
  decimals = 0,
}: {
  value: number;
  suffix?: string;
  decimals?: number;
}) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);

  useEffect(() => {
    const start = performance.now();
    const origin = from.current;
    const delta = value - origin;
    const duration = 900;
    let frame = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 4);
      setShown(origin + delta * eased);
      if (t < 1) frame = requestAnimationFrame(tick);
      else from.current = value;
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return (
    <span className="tabular-nums">
      {shown.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}
      {suffix}
    </span>
  );
}

/* ---------------- Section heading ---------------- */

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
  className,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn("rise flex flex-wrap items-end justify-between gap-6 pb-10", className)}
    >

      <div>
        {eyebrow ? (
          <p className="mb-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="metal-text text-4xl font-semibold tracking-[-0.028em] md:text-[2.9rem] md:leading-[1.05]">
          {title}
        </h1>
        {description ? (
          <p className="mt-3 max-w-xl text-[0.9375rem] leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action}
    </header>
  );
}

/* ---------------- Confidence ---------------- */

export function Confidence({ value, className }: { value: number; className?: string }) {
  const pct = Math.round(value * 100);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[0.6875rem] tracking-tight text-muted-foreground",
        className,
      )}
      title={`${pct}% confidence`}
    >

      <span className="h-1 w-8 overflow-hidden rounded-full bg-border">
        <span
          className="block h-full rounded-full bg-foreground/45 transition-[width] duration-700"
          style={{ width: `${pct}%` }}
        />
      </span>
      {pct}
    </span>
  );
}

import type { ReactNode } from "react";

export function PrimaryButton({
  children,
  onClick,
  disabled = false,
  type = "button",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
}) {
  return (
    <button
      className={`button-primary inline-flex min-h-11 max-w-full min-w-0 items-center justify-center gap-2 px-5 text-center text-[14px] font-semibold [overflow-wrap:anywhere] ${className}`}
      type={type}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  onClick,
  disabled = false,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      className={`button-secondary inline-flex min-h-11 max-w-full min-w-0 items-center justify-center gap-2 px-4 text-center text-[14px] font-semibold [overflow-wrap:anywhere] ${className}`}
      type="button"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

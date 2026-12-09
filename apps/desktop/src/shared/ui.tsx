import type { Engine } from "@gideondb/contracts";
import { engineProfiles } from "@gideondb/dialects";
import { Loader2 } from "lucide-react";
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import markUrl from "../assets/mark.png";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  busy?: boolean;
}

export function Button({ variant = "secondary", busy = false, children, disabled, ...props }: ButtonProps) {
  return (
    <button className={`btn btn-${variant}`} disabled={disabled || busy} {...props}>
      {busy ? <Loader2 className="spin" size={15} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error ? <small className="field-error">{error}</small> : hint ? <small className="field-hint">{hint}</small> : null}
    </label>
  );
}

export function Dialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Banner({ tone, children }: { tone: "ok" | "error" | "info"; children: ReactNode }) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      {children}
    </div>
  );
}

export function Mark({ size = 32 }: { size?: number }) {
  return <img className="mark" src={markUrl} width={size} height={size} alt="" />;
}

export function EngineBadge({ engine }: { engine: Engine }) {
  const profile = engineProfiles[engine];
  return <span className={`engine-badge engine-${engine}`}>{profile.shortLabel}</span>;
}

import type { ReactNode } from "react";
import { qualityLabel, severityLabel } from "@/lib/format";
import type { Quality, Severity } from "@/lib/types";

export function QualityBadge({ quality }: { quality: Quality }) {
  return <span className={"badge " + quality}>{qualityLabel(quality)}</span>;
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={"badge " + severity}>{severityLabel(severity)}</span>;
}

export function ErrorBanner({ message, onRetry, onClose }: { message: string; onRetry?: () => void; onClose?: () => void }) {
  return (
    <div role="alert" className="banner error">
      <span>{message}</span>
      {onRetry && <button onClick={onRetry}>Повторить</button>}
      {onClose && <button onClick={onClose} aria-label="Закрыть">×</button>}
    </div>
  );
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return <div className="empty-state"><strong>{title}</strong>{text}{action}</div>;
}

export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  return <div aria-busy="true" aria-label="Загрузка">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton row" />)}</div>;
}

export function StatsSkeleton() {
  return <section className="stats" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton card" />)}</section>;
}

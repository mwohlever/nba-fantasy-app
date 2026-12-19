import type { ReactNode } from "react";

/** Native disclosure keeps keyboard access and lets each row expand independently. */
export default function ExpandableExplanation({
  summary, children, className = "", rowClassName = "", detailClassName = "", onSummaryClick,
}: {
  summary: ReactNode;
  children?: ReactNode;
  className?: string;
  rowClassName?: string;
  detailClassName?: string;
  onSummaryClick?: () => void;
}) {
  const row = `flex min-h-11 w-full items-center gap-2 text-left ${rowClassName}`;
  if (!children) return <div className={`${className} ${row}`}><span className="min-w-0 flex-1">{summary}</span><span aria-hidden="true" className="mr-0.5 w-2 shrink-0" /></div>;
  return (
    <details className={`group/explanation ${className}`}>
      <summary onClick={onSummaryClick} className={`${row} cursor-pointer list-none [&::-webkit-details-marker]:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400`}>
        <span className="min-w-0 flex-1">{summary}</span>
        <span aria-hidden="true" className="mr-0.5 h-2 w-2 shrink-0 rotate-45 border-b border-r border-current opacity-60 group-open/explanation:-rotate-135" />
      </summary>
      <div className={`pb-3 text-sm ${detailClassName}`}>{children}</div>
    </details>
  );
}

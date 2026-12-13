export function LoadingSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="loading-skeleton">
      <p>{label}</p>
      <div className="skeleton-title" />
      <div className="skeleton-metrics">
        {[0, 1, 2].map((i) => (
          <div key={i} />
        ))}
      </div>
      <div className="skeleton-row" />
      <div className="skeleton-row" />
      <div className="skeleton-row" />
    </div>
  );
}

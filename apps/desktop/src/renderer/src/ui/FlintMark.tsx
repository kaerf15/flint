import clsx from "clsx";

/**
 * The Flint mark: a folded origami envelope paired with a sharp flint spark.
 * Uses currentColor with layered opacity facets; `spark` colours the spark with the accent.
 */
export function FlintMark({ size = 96, spark = false, className }: { size?: number; spark?: boolean; className?: string }) {
  return (
    <svg className={clsx(className)} width={size} height={size} viewBox="0 0 96 96" fill="currentColor" role="img" aria-label="Flint" xmlns="http://www.w3.org/2000/svg">
      {/* Folded origami envelope */}
      <rect x="10" y="28" width="66" height="48" rx="8" opacity="0.22" />
      <path d="M 10,36 L 43,60 L 10,70 Z" opacity="0.35" />
      <path d="M 76,36 L 43,60 L 76,70 Z" opacity="0.45" />
      <path d="M 12,75 L 39,53 Q 43,50 47,53 L 74,75 Z" opacity="0.65" />
      <path d="M 12,29 L 74,29 L 74,34 L 47,56 Q 43,59 39,56 L 12,34 Z" opacity="0.92" />
      {/* Flint spark */}
      <path
        d="M 76,8 Q 75,20 63,24 Q 75,28 76,40 Q 77,28 89,24 Q 77,20 76,8 Z"
        style={spark ? { fill: "var(--accent)" } : undefined}
      />
    </svg>
  );
}

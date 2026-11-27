export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="8" fill="#23824c" />
        <path
          d="M16 26c0-6 0-9 3.5-12.5S26 9 26 9s-4.5-.5-8 3M16 26c0-4-1.5-7-5-9.5S6 13 6 13s3.5-1.5 7.5 1.5"
          fill="none"
          stroke="#fff"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Tendril
    </span>
  );
}

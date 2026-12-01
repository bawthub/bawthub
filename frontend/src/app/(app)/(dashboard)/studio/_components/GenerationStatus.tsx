"use client";

interface GenerationStatusProps {
  progress: number;
  status: "pending" | "processing";
}

export default function GenerationStatus({
  progress,
  status,
}: GenerationStatusProps) {
  const radius = 28;
  const stroke = 3;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (progress / 100) * circumference;
  const isPending = status === "pending" && progress === 0;

  return (
    <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/50">
      <div
        className={`relative flex items-center justify-center ${
          isPending ? "animate-pulse-subtle" : ""
        }`}
      >
        <svg
          width={72}
          height={72}
          viewBox="0 0 72 72"
          className="-rotate-90"
        >
          <circle
            cx={36}
            cy={36}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.1)"
            strokeWidth={stroke}
          />
          <circle
            cx={36}
            cy={36}
            r={radius}
            fill="none"
            stroke="rgba(34,211,238,0.86)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{
              transition: "stroke-dashoffset 0.4s ease",
            }}
          />
        </svg>
        <span className="absolute text-caption font-medium text-white/80">
          {isPending ? "..." : `${Math.round(progress)}%`}
        </span>
      </div>
    </div>
  );
}

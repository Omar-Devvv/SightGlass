interface BrandMarkProps {
  size?: number;
}

export function BrandMark({ size = 22 }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      role="img"
      aria-label="Sightglass mark"
    >
      <path
        fill="currentColor"
        d="M 45 119 A 95 95 0 0 1 235 119 H 198 A 58 58 0 0 0 82 119 Z"
      />
      <path
        fill="currentColor"
        d="M 211 137 A 95 95 0 0 1 21 137 H 58 A 58 58 0 0 0 174 137 Z"
      />
      <circle cx="128" cy="128" r="24" fill="var(--accent)" />
    </svg>
  );
}

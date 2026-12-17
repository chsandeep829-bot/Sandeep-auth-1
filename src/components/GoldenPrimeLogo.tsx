import React from 'react';

interface GoldenPrimeLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  className?: string;
}

export const GoldenPrimeLogo: React.FC<GoldenPrimeLogoProps> = ({
  size = 'md',
  showLabel = true,
  className = '',
}) => {
  const iconDim = size === 'sm' ? 'h-5 w-5' : size === 'lg' ? 'h-8 w-8' : 'h-6 w-6';
  const textSize = size === 'sm' ? 'text-[11px]' : size === 'lg' ? 'text-sm' : 'text-xs';

  return (
    <span className={`inline-flex items-center gap-1.5 select-none ${className}`}>
      <svg
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${iconDim} shrink-0 drop-shadow-[0_1px_4px_rgba(245,158,11,0.45)]`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="gp-gold-outer" x1="3" y1="3" x2="33" y2="33" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="45%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#B45309" />
          </linearGradient>
          <linearGradient id="gp-gold-inner" x1="9" y1="8" x2="27" y2="28" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFBEB" />
            <stop offset="50%" stopColor="#FCD34D" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
        </defs>
        <path
          d="M18 2.5L31 9.5V26.5L18 33.5L5 26.5V9.5L18 2.5Z"
          fill="url(#gp-gold-outer)"
          stroke="#FEF3C7"
          strokeWidth="1.2"
        />
        <path
          d="M18 5.8L28 11.2V24.8L18 30.2L8 24.8V11.2L18 5.8Z"
          fill="#1F1606"
          fillOpacity="0.88"
        />
        <path
          d="M10.5 22.5L12 13.5L15.6 17L18 11.5L20.4 17L24 13.5L25.5 22.5H10.5Z"
          fill="url(#gp-gold-inner)"
        />
        <rect x="11" y="23.8" width="14" height="2" rx="1" fill="url(#gp-gold-inner)" />
      </svg>
      {showLabel && (
        <span
          className={`font-display font-extrabold tracking-wider uppercase bg-gradient-to-r from-amber-300 via-yellow-500 to-amber-600 dark:from-amber-200 dark:via-yellow-400 dark:to-amber-500 bg-clip-text text-transparent ${textSize}`}
        >
          Golden Prime
        </span>
      )}
    </span>
  );
};

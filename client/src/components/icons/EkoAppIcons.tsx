import React from 'react';

export type EkoModuleKey =
  | 'chat'
  | 'mail'
  | 'meetings'
  | 'calendar'
  | 'notes'
  | 'sheets'
  | 'base'
  | 'workplace'
  | 'contacts'
  | 'cloud'
  | 'home'
  | 'tasks'
  | 'goals'
  | 'attendance'
  | 'approvals'
  | 'admin'
  | 'leave'
  | 'expense'
  | 'ekobot'
  | 'moments'
  | 'lingo'
  | 'quick-call';

interface EkoNavIconProps {
  name: EkoModuleKey | 'more-mosaic' | string;
  active?: boolean;
  variant?: 'sidebar' | 'bar';
  className?: string;
}

/**
 * Architectural duotone geometric navigation icons (20x20 grid).
 * - variant="sidebar": sharp on Royal Navy #0B1F5C
 * - variant="bar": crisp on Light #FFFFFF / Dark #0B1940 bottom tab bars
 */
export const EkoNavIcon: React.FC<EkoNavIconProps> = ({
  name,
  active = false,
  variant = 'sidebar',
  className = 'w-[18px] h-[18px]',
}) => {
  const pri =
    variant === 'bar'
      ? active
        ? '#0052FF'
        : '#8A94A6'
      : active
      ? '#FFFFFF'
      : '#DBE7FF';
  const sec =
    variant === 'bar'
      ? active
        ? '#93B4FF'
        : '#CBD5E1'
      : active
      ? '#80A8FF'
      : 'rgba(178, 203, 255, 0.42)';
  const cutout = variant === 'bar' ? '#FFFFFF' : '#0B1F5C';

  switch (name) {
    case 'chat':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M3 4.5C3 3.67 3.67 3 4.5 3h11c.83 0 1.5.67 1.5 1.5v7.5c0 .83-.67 1.5-1.5 1.5H8.2L4.2 17V13.5H4.5C3.67 13.5 3 12.83 3 12V4.5Z" fill={sec} />
          <path d="M5.5 6.5h9v1.8h-9V6.5Zm0 3h6.2v1.8H5.5V9.5Z" fill={pri} />
        </svg>
      );
    case 'mail':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="4.5" width="15" height="11" rx="2" fill={sec} />
          <path d="M2.5 6.2 10 11l7.5-4.8V5.5a1 1 0 0 0-1-1h-13a1 1 0 0 0-1 1v.7Z" fill={pri} />
        </svg>
      );
    case 'meetings':
    case 'quick-call':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.2" y="4.5" width="11" height="11" rx="2.4" fill={pri} />
          <path d="M14.2 7.8 18 5.4v9.2l-3.8-2.4V7.8Z" fill={sec} />
          <circle cx="5.8" cy="8.2" r="1.3" fill={cutout} />
        </svg>
      );
    case 'calendar': {
      const todayNum = new Date().getDate();
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="3.5" width="15" height="13.5" rx="2.5" fill={sec} />
          <path d="M2.5 6C2.5 4.62 3.62 3.5 5 3.5h10c1.38 0 2.5 1.12 2.5 2.5v1.6h-15V6Z" fill={pri} />
          <text
            x="10"
            y="14.5"
            textAnchor="middle"
            fontSize="7.4"
            fontWeight="800"
            fontFamily="Inter, system-ui, sans-serif"
            fill={pri}
          >
            {todayNum}
          </text>
        </svg>
      );
    }
    case 'notes':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M4 3.5C4 2.67 4.67 2 5.5 2h6.6L16 5.9v10.6c0 .83-.67 1.5-1.5 1.5h-9C4.67 18 4 17.33 4 16.5v-13Z" fill={sec} />
          <path d="M12 2v4h4L12 2Z" fill={pri} />
          <path d="M6.8 9h6.4v1.6H6.8V9Zm0 3.2h4.6v1.6H6.8v-1.6Z" fill={pri} />
        </svg>
      );
    case 'sheets':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="3" width="15" height="14" rx="2.2" fill={sec} />
          <path d="M2.5 5.2C2.5 3.98 3.48 3 4.7 3h10.6c1.22 0 2.2.98 2.2 2.2V7.2h-15V5.2Z" fill={pri} />
          <path d="M6.2 9.2h3v2.2h-3V9.2Zm4.6 0h3v2.2h-3V9.2Zm-4.6 3.6h3v2.2h-3v-2.2Zm4.6 0h3v2.2h-3v-2.2Z" fill={pri} />
        </svg>
      );
    case 'base':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="3" width="6.6" height="6.2" rx="1.5" fill={pri} />
          <rect x="10.9" y="3" width="6.6" height="6.2" rx="1.5" fill={sec} />
          <rect x="2.5" y="10.8" width="6.6" height="6.2" rx="1.5" fill={sec} />
          <rect x="10.9" y="10.8" width="6.6" height="6.2" rx="1.5" fill={pri} />
        </svg>
      );
    case 'workplace':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M3 4.6C3 3.72 3.72 3 4.6 3h4.2c.88 0 1.6.72 1.6 1.6v4.2c0 .88-.72 1.6-1.6 1.6H4.6C3.72 10.4 3 9.68 3 8.8V4.6Z" fill={pri} />
          <path d="M12.2 3.8 17 5.8 15 10.4 10.4 8.4 12.2 3.8Z" fill={sec} />
          <rect x="3" y="11.8" width="14" height="5.2" rx="1.8" fill={sec} />
          <rect x="5" y="13.5" width="5.5" height="1.8" rx="0.9" fill={pri} />
        </svg>
      );
    case 'contacts':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="8" cy="7.2" r="3" fill={pri} />
          <path d="M3 16c0-2.4 2.2-4.2 5-4.2s5 1.8 5 4.2v1H3v-1Z" fill={pri} />
          <circle cx="14.2" cy="8.2" r="2.1" fill={sec} />
          <path d="M13.2 12.4c2.1.3 3.8 1.7 3.8 3.6v1h-3v-1c0-1.4-.4-2.6-.8-3.6Z" fill={sec} />
        </svg>
      );
    case 'cloud':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M6.2 15.5h8.2a3.4 3.4 0 0 0 .5-6.76A4.5 4.5 0 0 0 6.3 7.8a3.8 3.8 0 0 0-.1 7.7Z" fill={sec} />
          <path d="M10 8.5v5m0-5-2 2m2-2 2 2" stroke={pri} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'tasks':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="2.5" width="15" height="15" rx="3.5" fill={sec} />
          <path d="m6.2 10.2 2.6 2.6 5-5.2" stroke={pri} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'approvals':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M10 2.5 16.5 5v4.8c0 3.7-2.7 6.5-6.5 7.7-3.8-1.2-6.5-4-6.5-7.7V5L10 2.5Z" fill={sec} />
          <path d="m7.2 10.2 2 2 3.8-4" stroke={pri} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'attendance':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="10" cy="10" r="7.2" fill={sec} />
          <path d="M10 5.8V10l2.8 1.8" stroke={pri} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'goals':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="10" cy="10" r="7.2" fill={sec} />
          <circle cx="10" cy="10" r="4" fill={pri} />
          <circle cx="10" cy="10" r="1.6" fill={cutout} />
        </svg>
      );
    case 'admin':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M10 2.8 16.2 6v8L10 17.2 3.8 14V6L10 2.8Z" fill={sec} />
          <circle cx="10" cy="10" r="2.6" fill={pri} />
        </svg>
      );
    case 'more-mosaic':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="2.5" width="6.5" height="6.5" rx="1.6" fill={pri} />
          <path d="M3.5 4.2 5.75 6 8 4.2" stroke={cutout} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="11" y="2.5" width="6.5" height="6.5" rx="1.6" fill={sec} />
          <circle cx="14.25" cy="5.75" r="1.5" fill={pri} />
          <rect x="2.5" y="11" width="6.5" height="6.5" rx="1.6" fill={sec} />
          <path d="M4.2 13.4h3.1M4.2 15.2h2.2" stroke={pri} strokeWidth="1.2" strokeLinecap="round" />
          <rect x="11" y="11" width="6.5" height="6.5" rx="1.6" fill={pri} />
          <path d="m12.8 14.3 1.1 1.1 2-2.1" stroke={cutout} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'home':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M3 8.8 10 3l7 5.8v7.4c0 .7-.6 1.3-1.3 1.3H4.3c-.7 0-1.3-.6-1.3-1.3V8.8Z" fill={sec} />
          <path d="M8 17.5v-5.2c0-.6.4-1 1-1h2c.6 0 1 .4 1 1v5.2H8Z" fill={pri} />
        </svg>
      );
    case 'moments':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="14" height="14" rx="3.2" fill={sec} />
          <path d="M10.4 5.2c1.9 1.6 3.1 3.3 3.1 5.1a3.5 3.5 0 1 1-7 0c0-1.5.9-2.8 1.9-3.9.2 1 .8 1.6 1.4 1.8-.3-1 .1-2.1.6-3Z" fill={pri} />
        </svg>
      );
    case 'lingo':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M4 3.5h9.5A2.5 2.5 0 0 1 16 6v10.5H6.2A2.2 2.2 0 0 1 4 14.3V3.5Z" fill={sec} />
          <path d="M6.8 6.8h6.2v1.6H6.8V6.8Zm0 3h4.5v1.6H6.8V9.8Z" fill={pri} />
          <rect x="4" y="13.8" width="12" height="2.7" rx="1" fill={pri} />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="14" height="14" rx="3.2" fill={sec} />
          <rect x="6.5" y="6.5" width="7" height="7" rx="1.6" fill={pri} />
        </svg>
      );
  }
};

interface EkoAppTileIconProps {
  name: EkoModuleKey | string;
  size?: number;
  className?: string;
}

/**
 * Handcrafted 36x36 Squircle App Icons adhering strictly to EkoTech v3.0 geometry:
 * - Corner radius rx="8" (~22.4% of 36px per BRAND.md)
 * - Cohesive Electric Blue #0052FF, Royal Navy #0B1F5C, Ice Blue #DBE7FF & architectural neutrals
 * - Zero rainbow gradient clutter, zero generic stock wireframe look
 */
export const EkoAppTileIcon: React.FC<EkoAppTileIconProps> = ({ name, size = 36, className = '' }) => {
  if (name === 'ekobot') {
    return (
      <img
        src="/brand/ekotech-appicon-blue.svg"
        alt="EkoBot"
        style={{ width: size, height: size }}
        className={`shrink-0 select-none ${className}`}
      />
    );
  }

  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      style={{ width: size, height: size }}
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      {(() => {
        switch (name) {
          case 'chat':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0052FF" />
                <path d="M8.5 11.5C8.5 9.84 9.84 8.5 11.5 8.5h13c1.66 0 3 1.34 3 3v9c0 1.66-1.34 3-3 3H15l-4.8 3.7v-3.7h-.7c-1.1 0-1-1-1-2V11.5Z" fill="#FFFFFF" />
                <rect x="12.5" y="13.5" width="11" height="2.4" rx="1.2" fill="#0052FF" />
                <rect x="12.5" y="17.8" width="7.2" height="2.4" rx="1.2" fill="#80A8FF" />
              </>
            );
          case 'meetings':
          case 'quick-call':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="7" y="10.5" width="14.5" height="15" rx="3.2" fill="#FFFFFF" />
                <path d="M23 14.5 29.2 10.6v14.8L23 21.5v-7Z" fill="#407DFF" />
                <circle cx="11.8" cy="15.2" r="2" fill="#0052FF" />
              </>
            );
          case 'mail':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#DBE7FF" />
                <rect x="6.5" y="10" width="23" height="16" rx="3" fill="#0B1F5C" />
                <path d="M7.2 11.2 18 19.2l10.8-8" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="27" cy="11.5" r="3.4" fill="#0052FF" stroke="#DBE7FF" strokeWidth="1.4" />
              </>
            );
          case 'calendar':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#F0F5FF" stroke="#C2CFE6" />
                <path d="M0 8C0 3.58 3.58 0 8 0h20c4.42 0 8 3.58 8 8v5H0V8Z" fill="#0052FF" />
                <rect x="8.5" y="16.5" width="5.5" height="5" rx="1.2" fill="#0B1F5C" />
                <rect x="16" y="16.5" width="11.5" height="5" rx="1.2" fill="#B2CBFF" />
                <rect x="8.5" y="23.5" width="19" height="4.5" rx="1.2" fill="#DBE7FF" />
              </>
            );
          case 'notes':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0052FF" />
                <path d="M10 8h10.5L26 13.5V28H10V8Z" fill="#FFFFFF" />
                <path d="M20.5 8v5.5H26L20.5 8Z" fill="#B2CBFF" />
                <rect x="13" y="17" width="10" height="2.2" rx="1.1" fill="#0B1F5C" />
                <rect x="13" y="21.5" width="7" height="2.2" rx="1.1" fill="#80A8FF" />
              </>
            );
          case 'sheets':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="7.5" y="8" width="21" height="20" rx="2.8" fill="#FFFFFF" />
                <rect x="7.5" y="8" width="21" height="5.5" rx="2" fill="#0F9D76" />
                <rect x="10.5" y="16" width="6.5" height="4" rx="1" fill="#0B1F5C" />
                <rect x="19" y="16" width="6.5" height="4" rx="1" fill="#B2CBFF" />
                <rect x="10.5" y="21.5" width="6.5" height="4" rx="1" fill="#B2CBFF" />
                <rect x="19" y="21.5" width="6.5" height="4" rx="1" fill="#0F9D76" fillOpacity="0.45" />
              </>
            );
          case 'base':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0638AE" />
                <rect x="7.5" y="8" width="9.5" height="9" rx="2.2" fill="#FFFFFF" />
                <rect x="19" y="8" width="9.5" height="9" rx="2.2" fill="#80A8FF" />
                <rect x="7.5" y="19" width="9.5" height="9" rx="2.2" fill="#B2CBFF" />
                <rect x="19" y="19" width="9.5" height="9" rx="2.2" fill="#FFFFFF" />
              </>
            );
          case 'workplace':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="7.5" y="7.5" width="9.2" height="9.2" rx="2.4" fill="#FFFFFF" />
                <path d="M21 8.5 28.5 11.5 25.5 18.8 18.2 15.8 21 8.5Z" fill="#0052FF" />
                <rect x="7.5" y="19.5" width="21" height="9" rx="2.6" fill="#407DFF" fillOpacity="0.45" />
                <rect x="10.5" y="22.7" width="8.5" height="2.6" rx="1.3" fill="#FFFFFF" />
              </>
            );
          case 'contacts':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#DBE7FF" />
                <circle cx="15" cy="13.5" r="4.5" fill="#0B1F5C" />
                <path d="M7.5 27c0-3.8 3.3-6.6 7.5-6.6s7.5 2.8 7.5 6.6v1.5H7.5V27Z" fill="#0B1F5C" />
                <circle cx="24.5" cy="15" r="3" fill="#0052FF" />
                <path d="M22.5 21.2c3.2.5 5.8 2.6 5.8 5.8v1.5H24V27c0-2.1-.6-4.1-1.5-5.8Z" fill="#0052FF" />
              </>
            );
          case 'cloud':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#E7EDF7" />
                <path d="M11.5 25.5h13.8a4.8 4.8 0 0 0 .8-9.52A6.5 6.5 0 0 0 13.7 14.5a5.3 5.3 0 0 0-2.2 11Z" fill="#0B1F5C" />
                <path d="M18 15.5v7m0-7-2.8 2.8M18 15.5l2.8 2.8" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </>
            );
          case 'tasks':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="7.5" y="7.5" width="21" height="21" rx="4.5" fill="#0052FF" />
                <path d="m13 18.2 3.3 3.4 6.8-7" stroke="#FFFFFF" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
              </>
            );
          case 'goals':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0052FF" />
                <circle cx="18" cy="18" r="9.5" fill="#FFFFFF" fillOpacity="0.24" />
                <circle cx="18" cy="18" r="6" fill="#FFFFFF" />
                <circle cx="18" cy="18" r="2.6" fill="#0B1F5C" />
              </>
            );
          case 'attendance':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#E7EDF7" />
                <circle cx="18" cy="18" r="10.5" fill="#0B1F5C" />
                <path d="M18 12.2V18l4 2.4" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="26.5" cy="10.5" r="3" fill="#0052FF" />
              </>
            );
          case 'approvals':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <path d="M18 7.2 27.5 11v7.2c0 5.4-4 9.5-9.5 11-5.5-1.5-9.5-5.6-9.5-11V11L18 7.2Z" fill="#0052FF" />
                <path d="m13.8 18.4 3 3 5.8-6" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </>
            );
          case 'leave':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#DBE7FF" />
                <rect x="8.5" y="10" width="19" height="17" rx="3" fill="#0052FF" />
                <path d="m14.2 19 2.8 2.8 5.2-5.4" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </>
            );
          case 'expense':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="6.5" y="10.5" width="23" height="15" rx="3" fill="#FFFFFF" />
                <rect x="6.5" y="14" width="23" height="3.5" fill="#0052FF" />
                <rect x="9.5" y="20" width="7.5" height="2.4" rx="1.2" fill="#0B1F5C" />
              </>
            );
          case 'admin':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <path d="M18 7.5 27 12v12l-9 4.5-9-4.5V12l9-4.5Z" fill="#407DFF" fillOpacity="0.35" stroke="#DBE7FF" strokeWidth="1.6" />
                <circle cx="18" cy="18" r="3.4" fill="#FFFFFF" />
              </>
            );
          case 'moments':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0052FF" />
                <path d="M18.8 8.5c3.5 3 5.7 6 5.7 9.4a6.5 6.5 0 1 1-13 0c0-2.7 1.6-5.2 3.5-7.2.4 1.8 1.4 3 2.6 3.3-.6-1.8.2-3.8 1.2-5.5Z" fill="#FFFFFF" />
                <circle cx="18" cy="20.5" r="2.3" fill="#0B1F5C" />
              </>
            );
          case 'lingo':
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0B1F5C" />
                <rect x="9" y="8" width="18" height="20" rx="3" fill="#FFFFFF" />
                <rect x="12" y="12.5" width="12" height="2.4" rx="1.2" fill="#0052FF" />
                <rect x="12" y="17" width="8.5" height="2.4" rx="1.2" fill="#407DFF" />
                <rect x="9" y="23.5" width="18" height="4.5" rx="1.5" fill="#DBE7FF" />
              </>
            );
          case 'home':
          default:
            return (
              <>
                <rect width="36" height="36" rx="8" fill="#0052FF" />
                <path d="M8.5 16.5 18 8.5l9.5 8v10c0 1.1-.9 2-2 2h-15c-1.1 0-2-.9-2-2v-10Z" fill="#FFFFFF" />
                <rect x="15" y="19" width="6" height="9.5" rx="1.2" fill="#0B1F5C" />
              </>
            );
        }
      })()}
    </svg>
  );
};

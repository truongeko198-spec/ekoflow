import React from 'react';

interface WatermarkOverlayProps {
  userName: string;
  userEmail: string;
  orgName?: string;
  enabled: boolean;
}

export const WatermarkOverlay: React.FC<WatermarkOverlayProps> = ({ userName, userEmail, orgName, enabled }) => {
  if (!enabled) return null;
  const stamp = `${orgName ? `${orgName} · ` : ''}${userName} · ${userEmail}`;
  const tiles = Array.from({ length: 16 }, (_, i) => i);

  return (
    <div
      data-testid="dlp-watermark-overlay"
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 overflow-hidden select-none grid grid-cols-2 sm:grid-cols-4 gap-12 p-8 opacity-[0.055]"
    >
      {tiles.map((idx) => (
        <div
          key={idx}
          className="flex items-center justify-center -rotate-12 text-[11px] font-bold tracking-wider whitespace-nowrap"
          style={{ color: 'var(--text-primary)' }}
        >
          {stamp}
        </div>
      ))}
    </div>
  );
};

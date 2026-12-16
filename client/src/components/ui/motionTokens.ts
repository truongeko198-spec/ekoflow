export const EKO_SPRING = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 34,
  mass: 0.9,
};

export const EKO_EASE = [0.16, 1, 0.3, 1] as const;

const openModalStack: string[] = [];

export function pushModalStack(id: string) {
  if (!openModalStack.includes(id)) {
    openModalStack.push(id);
  }
}

export function popModalStack(id: string) {
  const idx = openModalStack.lastIndexOf(id);
  if (idx !== -1) {
    openModalStack.splice(idx, 1);
  }
}

export function isTopModal(id: string): boolean {
  return openModalStack.length > 0 && openModalStack[openModalStack.length - 1] === id;
}

export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
  );
}

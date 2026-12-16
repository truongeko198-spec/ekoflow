/**
 * Shared Asia/Ho_Chi_Minh (UTC+7) date and OKR cycle helpers.
 * Avoid `new Date().toISOString().slice(0, 10)` for "today", which shifts backwards
 * between 00:00 and 06:59 Vietnam time.
 */

export function vnTodayIso(offsetDays = 0): string {
  const now = new Date(Date.now() + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function getCurrentVnQuarter(offsetQuarters = 0): string {
  const today = vnTodayIso(0);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)); // 1..12
  const currentQ = Math.floor((month - 1) / 3); // 0..3
  const totalQ = year * 4 + currentQ + offsetQuarters;
  const targetYear = Math.floor(totalQ / 4);
  const targetQ = ((totalQ % 4) + 4) % 4 + 1;
  return `Q${targetQ} ${targetYear}`;
}

export function getVnCycleOptions(existing: string[] = []): string[] {
  const today = vnTodayIso(0);
  const year = Number(today.slice(0, 4));
  const base: string[] = [
    `Q1 ${year}`,
    `Q2 ${year}`,
    `Q3 ${year}`,
    `Q4 ${year}`,
    `Cả năm ${year}`,
    `Q1 ${year + 1}`,
    `Q2 ${year + 1}`,
    `Q3 ${year + 1}`,
    `Q4 ${year + 1}`,
    `Cả năm ${year + 1}`,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...existing, ...base]) {
    const clean = String(item || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

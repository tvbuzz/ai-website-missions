// Working days, as the merge rules count them: Monday to Friday; public holidays are not known.
export const WORKING_DAYS = 5;

const day = (s) => new Date(`${s}T00:00:00Z`);

// Weekdays after start, up to and including end (the same count as check_merge.py).
export function workingDaysBetween(start, end) {
  let a = day(start);
  const b = day(end);
  let n = 0;
  while (a < b) {
    a = new Date(a.getTime() + 86400000);
    const d = a.getUTCDay();
    if (d !== 0 && d !== 6) n += 1;
  }
  return n;
}

// The day a wait of five working days from start runs out.
export function deadline(start, days = WORKING_DAYS) {
  let a = day(start);
  let n = 0;
  while (n < days) {
    a = new Date(a.getTime() + 86400000);
    const d = a.getUTCDay();
    if (d !== 0 && d !== 6) n += 1;
  }
  return a.toISOString().slice(0, 10);
}

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

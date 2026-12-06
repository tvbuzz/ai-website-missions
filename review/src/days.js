// Working days. The team's rule: a stakeholder silent for five working days is passed over,
// and a decision-maker silent for five working days can be replaced by the account holder.
//
// A working day is Monday to Friday, counted in UTC. No holiday is known here: a round that
// spans one gives its people a day less than the rule means. The time of day carries over:
// a round opened on a Friday at 15:00 passes its people over on the next Friday at 15:00, and
// one opened on a Saturday or a Sunday on the Friday after.
const DAY = 86400;

export const SILENCE_DAYS = 5;

// The moment `n` working days after `from` (seconds since 1970).
export function workingDaysAfter(from, n = SILENCE_DAYS) {
  let t = from;
  let left = n;
  while (left > 0) {
    t += DAY;
    const d = new Date(t * 1000).getUTCDay();
    if (d !== 0 && d !== 6) left -= 1;
  }
  return t;
}

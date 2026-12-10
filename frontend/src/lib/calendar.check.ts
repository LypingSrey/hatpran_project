// Run: npx tsx src/lib/calendar.check.ts
import { elapsedDays } from "./calendar";

const assert = {
  equal: (actual: number, expected: number) => {
    if (actual !== expected)
      throw new Error(`expected ${expected}, got ${actual}`);
  },
};
const today = new Date(2026, 11, 8); // 8 Dec 2026
assert.equal(elapsedDays({ year: 2026, month: 11 }, today), 8); // current month: up to today
assert.equal(elapsedDays({ year: 2026, month: 10 }, today), 30); // past month: all of it
assert.equal(elapsedDays({ year: 2027, month: 0 }, today), 0); // future month
const since = new Date(2026, 9, 6, 15, 30); // joined 6 Oct, afternoon
assert.equal(elapsedDays({ year: 2026, month: 9 }, today, since), 26); // 6–31 Oct
assert.equal(elapsedDays({ year: 2026, month: 8 }, today, since), 0); // before joining
assert.equal(elapsedDays({ year: 2026, month: 11 }, today, since), 8);
assert.equal(
  elapsedDays({ year: 2026, month: 2 }, new Date(2026, 2, 31, 23), undefined),
  31,
); // DST month
console.log("calendar checks passed");

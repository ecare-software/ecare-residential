import { lockedShiftIndexes, signedShiftIndexes } from "./dailyProgressShiftLock";

const SIG = "data:image/png;base64," + "A".repeat(200);
const staff = { email: "bob@home1.test", jobTitle: "Youth Care Worker" };
const supervisor = { email: "sue@home1.test", jobTitle: "Supervisor" };

test("a shift counts as signed only once its signature image is saved", () => {
  expect(signedShiftIndexes({ signatures: [SIG, "", SIG] })).toEqual([0, 2]);
  expect(signedShiftIndexes({ signatures: ["data:image/png;base64,short", "drawing"] })).toEqual([]);
  expect(signedShiftIndexes(undefined)).toEqual([]);
});

test("signed shifts are locked for direct care staff", () => {
  expect(lockedShiftIndexes({ signatures: [SIG, "", ""] }, staff)).toEqual([0]);
});

test("nothing is locked for admin-level roles", () => {
  expect(lockedShiftIndexes({ signatures: [SIG, SIG, SIG] }, supervisor)).toEqual([]);
});

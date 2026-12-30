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

describe("joinShiftNames", () => {
  const { joinShiftNames } = require("./dailyProgressShiftLock");
  test("joins one, two or three shift names", () => {
    expect(joinShiftNames([0])).toBe("AM");
    expect(joinShiftNames([0, 2])).toBe("AM and NOC");
    expect(joinShiftNames([0, 1, 2])).toBe("AM, PM and NOC");
  });
});

describe("signedElsewhereNotice", () => {
  const { signedElsewhereNotice } = require("./dailyProgressShiftLock");
  const OTHER = "data:image/png;base64," + "B".repeat(200);

  test("is empty when the saved signatures are the ones sent", () => {
    expect(signedElsewhereNotice([SIG, "", ""], { signatures: [SIG, "", ""] }, staff)).toBe("");
    expect(signedElsewhereNotice(["", "", ""], { signatures: ["", "", ""] }, staff)).toBe("");
  });

  test("names shifts signed by someone else, for direct care staff", () => {
    expect(signedElsewhereNotice(["", "", ""], { signatures: [SIG, OTHER, ""] }, staff)).toBe(
      "The AM and PM shifts were signed by someone else while you had this form open, so your changes to those shifts were not saved. The form now shows what was saved."
    );
  });

  test("tells admins only that the signature was kept", () => {
    expect(signedElsewhereNotice(["", OTHER, ""], { signatures: ["", SIG, ""] }, supervisor)).toBe(
      "The PM shift was signed by someone else while you had this form open, so that signature was kept."
    );
  });
});

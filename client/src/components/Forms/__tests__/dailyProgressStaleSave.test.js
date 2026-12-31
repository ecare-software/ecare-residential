// Daily Progress Two: after a save the form shows what the server actually
// stored. A shift signed by someone else while this form was open is locked,
// so the server keeps its values; the form must reload them and say so
// rather than keep showing edits that weren't saved.
import React from "react";
import { render, fireEvent, wait } from "@testing-library/react";
import DailyProgressTwo from "../DailyProgressTwo";

// Replaced per test; plain functions because CRA's resetMocks clears jest.fn.
let mockPutResponse = null;
let mockPutBody = null;
jest.mock("axios", () => {
  const ok = () => Promise.resolve({ data: [] });
  const put = (url, body) => {
    mockPutBody = body;
    return Promise.resolve({ data: mockPutResponse });
  };
  const axios = () => ok();
  Object.assign(axios, { get: ok, put, post: ok, delete: ok });
  return axios;
});

jest.mock("../../../utils/GetUserSig", () => ({
  GetUserSig: () => Promise.resolve({ data: { signature: [] } }),
}));

jest.mock("react-signature-canvas", () => {
  const React = require("react");
  return class SignatureCanvasMock extends React.Component {
    fromData() {}
    fromDataURL() {}
    toData() { return []; }
    toDataURL() { return ""; }
    off() {}
    on() {}
    clear() {}
    isEmpty() { return true; }
    getTrimmedCanvas() { return { toDataURL: () => "" }; }
    render() { return <canvas />; }
  };
});

const SIG = "data:image/png;base64," + "A".repeat(200);
const staff = { _id: "u-bob", email: "bob@home1.test", firstName: "Bob", lastName: "B", jobTitle: "Youth Care Worker", homeId: "home1" };

const sigSection = (signatures) => ({
  signatures,
  initials: signatures.map((s) => (s ? "AA" : "")),
  titles: signatures.map((s) => (s ? "Youth Care Worker" : "")),
  selectedShifts: ["AM", "PM", "NOC"].map((shift, i) => (signatures[i] ? shift : "")),
});

const report = (extra = {}) => ({
  _id: "dp-1",
  homeId: "home1",
  createdBy: "alice@home1.test",
  createDate: "2026-12-28T08:00:00.000Z",
  child: { childId: "c1", name: "Kid One" },
  childMeta_name: "Kid One",
  status: "IN_PROGRESS",
  shiftCount: 3,
  shiftSummary: { shift1: "", shift2: "", shift3: "" },
  levelOfPrecaution: { visuals: { shift1: false, shift2: false, shift3: false } },
  signatureSection: sigSection(["", "", ""]),
  ...extra,
});

const renderForm = (formData) =>
  render(<DailyProgressTwo valuesSet={true} formData={formData} userObj={staff} doUpdateFormDates={() => {}} />);

const summaries = async (utils) => {
  await utils.findByText("Shift Summary");
  return ["1st Shift:", "2nd Shift:", "3rd Shift:"].map((label) =>
    utils.getByText(label).parentElement.querySelector("textarea")
  );
};
const firstCheckRow = (container) =>
  [...container.querySelectorAll('div[style*="cursor"]')].slice(0, 3);

let alerts;
beforeEach(() => {
  alerts = [];
  window.alert = (msg) => alerts.push(msg);
  mockPutResponse = null;
  mockPutBody = null;
});

test("a save that lost edits to a shift signed meanwhile reloads it and says so", async () => {
  const utils = renderForm(report());
  const [am] = await summaries(utils);
  // Bob edits AM, not knowing Alice has just signed it.
  fireEvent.change(am, { target: { value: "Bob's AM edit" } });
  fireEvent.click(firstCheckRow(utils.container)[0]);
  expect(firstCheckRow(utils.container)[0]).toHaveTextContent("✔️");

  // The server kept Alice's signed AM shift.
  mockPutResponse = report({
    shiftSummary: { shift1: "Alice's AM summary", shift2: "", shift3: "" },
    levelOfPrecaution: { visuals: { shift1: false, shift2: false, shift3: false } },
    signatureSection: sigSection([SIG, "", ""]),
    lastEditDate: "2026-12-28T12:00:00.000Z",
  });
  fireEvent.click(utils.getByText("Finish Later"));

  await wait(() => expect(alerts).toHaveLength(1));
  expect(mockPutBody.shiftSummary.shift1).toBe("Bob's AM edit");
  expect(alerts[0]).toContain("Draft saved successfully!");
  expect(alerts[0]).toContain(
    "The AM shift was signed by someone else while you had this form open, so your changes to that shift were not saved."
  );
  const [amAfter] = await summaries(utils);
  expect(amAfter).toHaveValue("Alice's AM summary");
  expect(amAfter).toBeDisabled();
  expect(firstCheckRow(utils.container)[0]).not.toHaveTextContent("✔️");
  expect(firstCheckRow(utils.container)[0]).toHaveStyle("cursor: not-allowed");
});

test("an ordinary save says nothing about other signatures", async () => {
  const utils = renderForm(report({ signatureSection: sigSection([SIG, "", ""]) }));
  const [, pm] = await summaries(utils);
  fireEvent.change(pm, { target: { value: "PM summary" } });
  mockPutResponse = report({
    shiftSummary: { shift1: "", shift2: "PM summary", shift3: "" },
    signatureSection: sigSection([SIG, "", ""]),
  });
  fireEvent.click(utils.getByText("Finish Later"));
  await wait(() => expect(alerts).toHaveLength(1));
  expect(alerts[0]).toBe("Draft saved successfully!");
  const [, pmAfter] = await summaries(utils);
  expect(pmAfter).toHaveValue("PM summary");
});

test("the lock banner names only the shifts the form shows", async () => {
  const utils = renderForm(report({ shiftCount: 2, signatureSection: sigSection(["", "", SIG]) }));
  await utils.findByText("Shift Summary");
  expect(utils.queryByText("3rd Shift:")).toBeNull();
  expect(utils.queryByRole("status")).toBeNull();
});

test("the lock banner lists three shifts readably", async () => {
  const utils = renderForm(report({ signatureSection: sigSection([SIG, SIG, SIG]) }));
  await summaries(utils);
  expect(utils.getByRole("status")).toHaveTextContent("AM, PM and NOC shifts have been signed");
});

describe("Submit needs the AM and PM signatures", () => {
  const submit = async (signatures, shiftCount = 3) => {
    const utils = renderForm(report({ shiftCount, signatureSection: sigSection(signatures) }));
    await utils.findByText("Shift Summary");
    mockPutResponse = report({ status: "COMPLETED", signatureSection: sigSection(signatures) });
    fireEvent.click(utils.getByText("Submit"));
    await wait(() => expect(alerts).toHaveLength(1));
    return utils;
  };

  test("with only AM signed, Submit says PM must be signed and doesn't save", async () => {
    const utils = await submit([SIG, "", ""]);
    expect(alerts[0]).toBe(
      'The PM shift must be signed before submission. Each signature needs initials and a title. Please select "Finish Later" to save progress.'
    );
    expect(mockPutBody).toBeNull();
    expect(utils.getByText("⚠️ The PM shift must be signed before submission.")).toBeInTheDocument();
  });

  test("with only PM signed, Submit says AM must be signed", async () => {
    await submit(["", SIG, ""]);
    expect(alerts[0]).toMatch(/^The AM shift must be signed before submission\./);
    expect(mockPutBody).toBeNull();
  });

  test("with neither signed (NOC alone doesn't count), Submit names both", async () => {
    await submit(["", "", SIG]);
    expect(alerts[0]).toMatch(/^The AM and PM shifts must both be signed before submission\./);
    expect(mockPutBody).toBeNull();
  });

  test("with AM and PM signed, the report is submitted", async () => {
    await submit([SIG, SIG, ""]);
    expect(mockPutBody.status).toBe("COMPLETED");
    expect(alerts[0]).toContain("Form submitted successfully!");
  });

  test("a 2-shift report with AM and PM signed is submitted", async () => {
    await submit([SIG, SIG, ""], 2);
    expect(mockPutBody.status).toBe("COMPLETED");
  });
});

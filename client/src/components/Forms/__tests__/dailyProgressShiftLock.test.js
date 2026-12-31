// Daily Progress Two: a signed shift's column and summary are locked for
// direct care staff, and stay editable for admins and for unsigned shifts.
import React from "react";
import { render } from "@testing-library/react";
import DailyProgressTwo from "../DailyProgressTwo";

// Plain functions, not jest.fn(): CRA's resetMocks clears jest.fn
// implementations before every test.
jest.mock("axios", () => {
  const ok = () => Promise.resolve({ data: [] });
  const axios = () => ok();
  Object.assign(axios, { get: ok, put: ok, post: ok, delete: ok });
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
const supervisor = { _id: "u-sue", email: "sue@home1.test", firstName: "Sue", lastName: "S", jobTitle: "Supervisor", homeId: "home1" };

const report = (signatures) => ({
  _id: "dp-1",
  homeId: "home1",
  createdBy: "alice@home1.test",
  createDate: "2026-12-28T08:00:00.000Z",
  child: { childId: "c1", name: "Kid One" },
  childMeta_name: "Kid One",
  status: "IN_PROGRESS",
  shiftCount: 3,
  shiftSummary: { shift1: "AM summary", shift2: "PM summary", shift3: "" },
  signatureSection: {
    signatures,
    initials: signatures.map((s) => (s ? "AA" : "")),
    titles: signatures.map((s) => (s ? "Youth Care Worker" : "")),
    selectedShifts: ["AM", "PM", "NOC"].map((shift, i) => (signatures[i] ? shift : "")),
  },
});

const renderForm = (formData, userObj) =>
  render(<DailyProgressTwo valuesSet={true} formData={formData} userObj={userObj} doUpdateFormDates={() => {}} />);

// The three Shift Summary boxes (1st, 2nd, 3rd shift), in order.
const summaries = async (utils) => {
  await utils.findByText("Shift Summary");
  return ["1st Shift:", "2nd Shift:", "3rd Shift:"].map((label) =>
    utils.getByText(label).parentElement.querySelector("textarea")
  );
};

// The first checkbox row's cells for the 1st/2nd/3rd shift columns.
const firstCheckRow = (container) => {
  const cells = [...container.querySelectorAll('div[style*="cursor"]')];
  return cells.slice(0, 3);
};

test("a signed shift's summary and column are locked for direct care staff", async () => {
  const utils = renderForm(report([SIG, "", ""]), staff);
  const [am, pm, noc] = await summaries(utils);
  expect(am).toBeDisabled();
  expect(pm).not.toBeDisabled();
  expect(noc).not.toBeDisabled();
  const [amCell, pmCell] = firstCheckRow(utils.container);
  expect(amCell).toHaveStyle("cursor: not-allowed");
  expect(pmCell).toHaveStyle("cursor: pointer");
  expect(utils.getByRole("status")).toHaveTextContent(
    "AM shift has been signed, so its entries are locked. Only an admin can change them."
  );
});

test("several signed shifts are all locked and named", async () => {
  const utils = renderForm(report([SIG, SIG, ""]), staff);
  const [am, pm, noc] = await summaries(utils);
  expect(am).toBeDisabled();
  expect(pm).toBeDisabled();
  expect(noc).not.toBeDisabled();
  expect(utils.getByRole("status")).toHaveTextContent("AM and PM shifts have been signed");
});

test("admins can still edit a signed shift", async () => {
  const utils = renderForm(report([SIG, SIG, ""]), supervisor);
  const [am, pm] = await summaries(utils);
  expect(am).not.toBeDisabled();
  expect(pm).not.toBeDisabled();
  expect(firstCheckRow(utils.container)[0]).toHaveStyle("cursor: pointer");
  expect(utils.queryByRole("status")).toBeNull();
});

test("with no signatures nothing is locked", async () => {
  const utils = renderForm(report(["", "", ""]), staff);
  const boxes = await summaries(utils);
  boxes.forEach((box) => expect(box).not.toBeDisabled());
  expect(utils.queryByRole("status")).toBeNull();
});

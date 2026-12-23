// Renders each form the way the reports viewer does (valuesSet) and checks
// who gets an editable report and who gets a read-only one.
import React from "react";
import { render } from "@testing-library/react";
import IncidentReport from "../IncidentReport";
import SeriousIncidentReport from "../SeriousIncidentReport";

// Plain functions, not jest.fn(): CRA's resetMocks clears jest.fn
// implementations before every test.
jest.mock("axios", () => ({
  get: () => Promise.resolve({ data: [] }),
  put: () => Promise.resolve({ data: {} }),
  post: () => Promise.resolve({ data: {} }),
}));

jest.mock("../../../utils/GetUserSig", () => ({
  GetUserSig: () => Promise.resolve({ data: { signature: [] } }),
}));

// jsdom has no canvas; the report view only loads and freezes the author's
// stored signature.
jest.mock("react-signature-canvas", () => {
  const React = require("react");
  return class SignatureCanvasMock extends React.Component {
    fromData() {}
    toData() { return []; }
    off() {}
    on() {}
    clear() {}
    isEmpty() { return true; }
    render() { return <canvas data-testid="sig" />; }
  };
});

const USERS = {
  alice: { _id: "u-alice", email: "alice@home1.test", firstName: "Alice", lastName: "A", jobTitle: "Youth Care Worker", homeId: "home1" },
  bob: { _id: "u-bob", email: "bob@home1.test", firstName: "Bob", lastName: "B", jobTitle: "Youth Care Worker", homeId: "home1" },
  sue: { _id: "u-sue", email: "sue@home1.test", firstName: "Sue", lastName: "S", jobTitle: "Supervisor", homeId: "home1" },
};

const reportBy = (author, extra = {}) => ({
  _id: "r1",
  homeId: "home1",
  createdBy: author.email,
  createdByName: `${author.firstName} ${author.lastName}`,
  createDate: "2026-12-20T10:00:00.000Z",
  lastEditDate: "2026-12-20T10:00:00.000Z",
  childMeta_name: "Kid One",
  incident_explaination: "what happened",
  result: "the result",
  status: "IN PROGRESS",
  approved: false,
  ...extra,
});

async function renderReport(Form, formData, viewer) {
  const utils = render(
    <Form valuesSet={true} formData={formData} userObj={viewer} id="test-form" />
  );
  // Fields render once the author's signature has loaded.
  const field = await utils.findByDisplayValue("what happened");
  return { ...utils, field };
}

const FORMS = [
  ["Incident Report", IncidentReport, {}],
  ["Serious Incident Report", SeriousIncidentReport, { createdById: "u-alice" }],
];

describe.each(FORMS)("%s report view", (name, Form, ownerFields) => {
  test("is read-only for direct care staff viewing someone else's report", async () => {
    const { field, container, queryByText, getByText } = await renderReport(
      Form, reportBy(USERS.alice, ownerFields), USERS.bob
    );
    expect(field).toBeDisabled();
    expect(container.querySelector("#result")).toBeDisabled();
    container
      .querySelectorAll("fieldset input, fieldset select, fieldset textarea")
      .forEach((el) => expect(el).toBeDisabled());
    expect(queryByText("Submit")).toBeNull();
    expect(queryByText("Finish Later")).toBeNull();
    expect(getByText(/View only - this report was written by\s+Alice A/)).toBeInTheDocument();
  });

  test("is editable by its author", async () => {
    const { field, queryByText } = await renderReport(
      Form, reportBy(USERS.alice, ownerFields), USERS.alice
    );
    expect(field).not.toBeDisabled();
    expect(queryByText("Submit")).not.toBeNull();
    expect(queryByText(/View only/)).toBeNull();
  });

  test("is editable by an admin-level role", async () => {
    const { field, queryByText } = await renderReport(
      Form, reportBy(USERS.alice, ownerFields), USERS.sue
    );
    expect(field).not.toBeDisabled();
    expect(queryByText("Submit")).not.toBeNull();
    expect(queryByText(/View only/)).toBeNull();
  });

  test.each([["the author", "alice"], ["an admin", "sue"], ["other staff", "bob"]])(
    "the signature can't be drawn on by %s",
    async (label, who) => {
      const { container } = await renderReport(
        Form, reportBy(USERS.alice, { ...ownerFields, status: "COMPLETED" }), USERS[who]
      );
      expect(container.querySelector("#sigCanvasDiv")).toHaveStyle("pointer-events: none");
    }
  );

  test("a print of a read-only report still shows its text", async () => {
    const { getAllByText } = await renderReport(
      Form, reportBy(USERS.alice, { ...ownerFields, status: "COMPLETED" }), USERS.bob
    );
    // The print-only copy of each long answer sits outside the textarea.
    expect(getAllByText("the result").length).toBeGreaterThan(0);
  });
});

describe.each([
  ["Incident Report", IncidentReport],
  ["Serious Incident Report", SeriousIncidentReport],
])("%s after its author's email changes", (name, Form) => {
  const report = reportBy(USERS.alice, {
    createdById: "u-alice",
    createdBy: "alice.old@home1.test",
  });

  test("stays editable by its author", async () => {
    const { field } = await renderReport(Form, report, USERS.alice);
    expect(field).not.toBeDisabled();
  });

  test("stays read-only for other direct care staff", async () => {
    const { field } = await renderReport(Form, report, USERS.bob);
    expect(field).toBeDisabled();
  });
});

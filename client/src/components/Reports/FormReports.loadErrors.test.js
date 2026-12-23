// A list request that fails (e.g. an expired login on the authenticated
// Incident Report / Serious Incident Report routes) must be called out, not
// shown as "no reports filed".
import React from "react";
import { render } from "@testing-library/react";
import { FormReports } from "./FormReports";

let mockFailingRoutes = [];

// Plain functions, not jest.fn(): CRA's resetMocks clears jest.fn
// implementations before every test.
jest.mock("axios", () => ({
  get: (url) =>
    mockFailingRoutes.some((route) => url.startsWith(`/api/${route}/`))
      ? Promise.reject(new Error("Request failed with status code 401"))
      : Promise.resolve({ data: [] }),
  all: (requests) => Promise.all(requests),
}));

const viewer = {
  _id: "u-bob",
  email: "bob@home1.test",
  firstName: "Bob",
  lastName: "B",
  jobTitle: "Youth Care Worker",
  homeId: "home1",
};

const renderReports = () =>
  render(<FormReports userObj={viewer} allUsers={[]} resetReports={() => {}} />);

test("warns when Serious Incident Reports fail to load", async () => {
  mockFailingRoutes = ["seriousIncidentReport"];
  const { findByRole } = renderReports();
  const alert = await findByRole("alert");
  expect(alert).toHaveTextContent("Some reports couldn't be loaded");
  expect(alert).toHaveTextContent("Serious Incident Report");
  expect(alert).not.toHaveTextContent(/(^|[^s])Incident Report,/);
});

test("names every form type that failed", async () => {
  mockFailingRoutes = ["seriousIncidentReport", "incidentReport"];
  const { findByRole } = renderReports();
  const alert = await findByRole("alert");
  expect(alert).toHaveTextContent("Incident Report");
  expect(alert).toHaveTextContent("Serious Incident Report");
});

test("shows no warning when everything loads", async () => {
  mockFailingRoutes = [];
  const { findByText, queryByRole } = renderReports();
  await findByText("You have not submitted a form just yet");
  expect(queryByRole("alert")).toBeNull();
});

test("an error from an earlier, superseded load doesn't raise the warning", () => {
  const reports = new FormReports({ userObj: viewer, allUsers: [] });
  reports.setState = jest.fn();

  reports.startLoad();
  const fromFirstSearch = reports.loadErrorHandler("Serious Incident Report");
  reports.startLoad(); // the user ran a second search
  const fromSecondSearch = reports.loadErrorHandler("Incident Report");

  expect(fromFirstSearch(new Error("401"))).toEqual({ data: [] });
  expect(reports.setState).not.toHaveBeenCalled();

  fromSecondSearch(new Error("401"));
  expect(reports.setState).toHaveBeenCalledTimes(1);
});

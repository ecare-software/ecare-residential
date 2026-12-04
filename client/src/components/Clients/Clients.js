import React, { useState, useEffect, useMemo, useRef } from "react";
import { useAsync, IfRejected, IfPending, IfFulfilled } from "react-async";
import "../../App.css";
import "../LogInContainer/LogInContainer.css";
import Axios from "axios";
import FaceSheet from "../Forms/FaceSheet";
import FosterChecklist from "./FosterChecklist";
import IcwaScreening from "./IcwaScreening";
import { Col } from "react-bootstrap";

// The list only needs names/admission dates; full records (with base64
// photos) are fetched one at a time when a client is opened.
const fetchAllClientsInit = async ({ homeId }) => {
  return await Axios.get(`/api/client/${homeId}?summary=true`);
};

const doDeleteClient = async ([homeId, clientId, active]) => {
  return await Axios.put(`/api/client/${homeId}/${clientId}`, {
    active,
  });
};

const fetchAllClients = async ([homeId]) => {
  return await Axios.get(`/api/client/${homeId}?summary=true`);
};

const Clients = ({ showClientForm, userObj, doToggleClientDisplay, openDischargeSummary }) => {
  const [showClients, setShowClients] = useState(showClientForm);
  const [selectedView, setSelectedView] = useState("facesheet");
  const [isClientSelected, setIsClientSelected] = useState(false);
  const [isInit, setIsInit] = useState(true);
  const [selectedClient, setSelectedClient] = useState(null);
  const [clients, setClients] = useState([]);
  const [showActive, setShowActive] = useState(true);
  const [isLoadingClient, setIsLoadingClient] = useState(false);
  const [clientLoadError, setClientLoadError] = useState(null);
  // True while showing the ICWA screening straight after Add New Client.
  const [isNewClientFlow, setIsNewClientFlow] = useState(false);
  // Message shown above the client list after the new-client flow ends.
  const [listNotice, setListNotice] = useState(null);
  // Set by finishNewClient: whether the ICWA screening was saved.
  const newClientIcwaSaved = useRef(false);
  // Guards the full-record fetch in setClient. Each open bumps the ID, and
  // only the response matching the latest ID may touch state - otherwise a
  // slow request for client A could land after the user went Back and
  // opened client B, showing (and letting them save) A's record as B.
  const clientRequestId = useRef(0);
  const clientRequestAbort = useRef(null);

  const cancelClientRequest = () => {
    clientRequestId.current += 1;
    if (clientRequestAbort.current) {
      clientRequestAbort.current.abort();
      clientRequestAbort.current = null;
    }
  };

  useEffect(() => {
    if (showClientForm) {
      // Back to the list: drop any in-flight client fetch.
      cancelClientRequest();
      setIsLoadingClient(false);
      setIsClientSelected(false);
      setSelectedClient(null);
      // Leaving the new-client flow (Save, Skip for now, or Back): say
      // what was submitted. The Face Sheet is saved at this point either way.
      if (isNewClientFlow && selectedClient) {
        const name = selectedClient.childMeta_name;
        setListNotice(
          newClientIcwaSaved.current
            ? {
                type: "success",
                text: `Face Sheet and ICWA screening for ${name} were submitted successfully.`,
              }
            : {
                type: "warning",
                text: `Face Sheet for ${name} was submitted successfully. The ICWA screening hasn't been completed yet - use the ICWA button on ${name}'s row to finish it.`,
              }
        );
      }
      newClientIcwaSaved.current = false;
      setSelectedView("facesheet");
      setClientLoadError(null);
      setIsNewClientFlow(false);
    } else {
      // Opening a client or Add New Client: the old message no longer applies.
      setListNotice(null);
    }

    setShowClients(showClientForm);

    if (showClientForm && !isInit) {
      getAllClients.run([userObj.homeId]);
    }

    setIsInit(false);
  }, [showClientForm]);

  // Leaving the Clients page entirely: drop any in-flight client fetch.
  useEffect(() => cancelClientRequest, []);

  const getAllClients = useAsync({
    promiseFn: fetchAllClientsInit,
    homeId: userObj.homeId,
    deferFn: fetchAllClients,
    onResolve: (data) => {
      setClients(data.data);
    },
  });

  // The server always returns every client for the home regardless of
  // active status, so switching tabs only needs to re-filter data already
  // in memory - refetching here would leave the previous tab's list on
  // screen until the round-trip finished.
  const visibleClients = useMemo(() => {
    if (showActive === true) {
      return clients.filter((client) => {
        return !client.hasOwnProperty("active") || client.active === true;
      });
    } else {
      return clients.filter((client) => {
        return client.active === false;
      });
    }
  }, [clients, showActive]);

  const deleteClient = useAsync({
    deferFn: doDeleteClient,
    onResolve: (data) => {
      getAllClients.run([userObj.homeId]);
    },
  });

  const setClient = async (value, view) => {
    cancelClientRequest();
    const requestId = clientRequestId.current;
    const controller = new AbortController();
    clientRequestAbort.current = controller;

    setIsClientSelected(true);
    doToggleClientDisplay(false);
    setIsNewClientFlow(false);
    setSelectedView(view);
    setSelectedClient(null);
    setClientLoadError(null);
    setIsLoadingClient(true);
    try {
      const { data } = await Axios.get(
        `/api/client/${value._id}/${userObj.homeId}/`,
        { signal: controller.signal }
      );
      if (requestId !== clientRequestId.current) return;
      setSelectedClient(data);
    } catch (e) {
      // Superseded or cancelled - a newer open/Back owns the state now.
      if (requestId !== clientRequestId.current) return;
      // Don't fall back to the summary record: opening the Face Sheet with
      // only a few fields filled in and then saving would blank out the
      // rest of the real record.
      setClientLoadError(
        e.response?.data?.message || "Error loading this client"
      );
    } finally {
      if (requestId === clientRequestId.current) {
        clientRequestAbort.current = null;
        setIsLoadingClient(false);
      }
    }
  };

  // A new client's Face Sheet was just saved: go on to their ICWA screening.
  const handleClientCreated = (client) => {
    cancelClientRequest();
    setSelectedClient(client);
    setIsClientSelected(true);
    setClientLoadError(null);
    setIsLoadingClient(false);
    setIsNewClientFlow(true);
    setSelectedView("icwa");
  };

  // End of the new-client flow: back to the list, where the effect above
  // shows the result.
  const finishNewClient = (icwaSaved) => {
    newClientIcwaSaved.current = icwaSaved;
    window.scrollTo(0, 0);
    doToggleClientDisplay(true);
  };

  const deleteClientCall = async (value, active) => {
    if (
      window.confirm(
        `Are you sure you want to ${
          active ? "activate" : "discharge"
        } this client?`
      )
    ) {
      await deleteClient.run(userObj.homeId, value._id, active);
      doToggleClientDisplay(true);
    }
  };

  const toggleClientFilter = async (value) => {
    if (value !== showActive) {
      await setShowActive(value);
    }
  };

  // Fixed column widths (out of 12), shared by the header and every row so
  // they line up - equal-width Cols let the wide Actions buttons push the
  // row's other cells out of alignment with the header.
  const colWidths = showActive
    ? { actions: 5, name: 4, admission: 3 }
    : { actions: 5, name: 3, admission: 2, discharge: 2 };

  if (showClients) {
    return (
      <div className="formCompNoBg">
        <div className="formTitleDiv">
          <h2 className="formTitle">Clients</h2>
        </div>
        <div className="formFieldsMobile">
          {listNotice && (
            <div
              className={`alert alert-${listNotice.type} inline-notice d-flex align-items-start`}
              role="status"
            >
              <span style={{ flex: 1 }}>{listNotice.text}</span>
              <button
                type="button"
                className="close ml-3"
                aria-label="Dismiss"
                onClick={() => setListNotice(null)}
              >
                <span aria-hidden="true">&times;</span>
              </button>
            </div>
          )}
          <div style={{ height: "25px" }}>
            <IfPending state={getAllClients}>
              <h4>Loading...</h4>
            </IfPending>
            <IfFulfilled state={getAllClients}>
              <h4>
                {visibleClients.length} {showActive ? "Active" : "Inactive"} Clients
              </h4>
            </IfFulfilled>
          </div>
          <div
            className="form-group logInInputField d-flex mt-3 justify-content-center"
            style={{ alignItems: "center" }}
          >
            <h5 style={{ margin: "0px 10px" }}>Filter</h5>
            <button
              onClick={() => {
                toggleClientFilter(true);
              }}
              className={`btn ${showActive ? "btn-light" : ""} extraInfoButton`}
            >
              Active
            </button>
            <button
              onClick={() => {
                toggleClientFilter(false);
              }}
              className={`btn ${
                showActive ? "" : "btn-light"
              } extraInfoButton `}
            >
              Inactive
            </button>
          </div>
          <div className="form-group logInInputField d-flex mt-3 border-bottom">
            <Col xs={colWidths.actions} className="control-label">
               <label style={{ fontWeight: "bold" }}>Actions</label>
            </Col>
            <Col xs={colWidths.name} className="control-label">
              <label>Name</label>
            </Col>
            <Col xs={colWidths.admission}>
              <label className="control-label">Date of Admission</label>
            </Col>
            {!showActive && (
              <Col xs={colWidths.discharge}>
                <label className="control-label">Discharge Date</label>
              </Col>
            )}
          </div>
          {visibleClients.map((client) => (
            <div className="form-group logInInputField d-flex mt-3" key={client._id}>
              <Col
                xs={colWidths.actions}
                className="control-label d-flex"
                style={{ flexWrap: "wrap" }}
              >
                <button
                  className="btn btn-light extraInfoButton"
                  onClick={() => {
                    setClient(client, "facesheet");
                  }}
                >
                  Open
                </button>
                <button
                  className="btn btn-light extraInfoButton ml-2"
                  onClick={() => {
                    setClient(client, "checklist");
                  }}
                >
                  Checklist
                </button>
                <button
                  className="btn btn-light extraInfoButton ml-2"
                  onClick={() => {
                    setClient(client, "icwa");
                  }}
                >
                  ICWA
                </button>
                <button
                  className="btn btn-link extraInfoButton"
                  onClick={() => {
                    // Discharge opens the Discharge Summary for this child;
                    // submitting it is what moves them to Inactive (see
                    // routes/api/dischargeSummary.js). Activate still flips
                    // the flag directly.
                    if (showActive && openDischargeSummary) {
                      openDischargeSummary(client._id);
                    } else {
                      deleteClientCall(client, !showActive);
                    }
                  }}
                >
                  <span
                    style={{
                      textDecoration: "none",
                      color: "#444",
                      cursor: "pointer",
                    }}
                  >
                    {showActive ? "Discharge" : "Activate"}
                  </span>
                </button>
              </Col>
              <Col xs={colWidths.name} className="control-label">
                <label>{client.childMeta_name}</label>
              </Col>
              <Col xs={colWidths.admission}>
                <label className="control-label">
                  {client.childMeta_dateOfAdmission}
                </label>
              </Col>
              {!showActive && (
                <Col xs={colWidths.discharge}>
                  <label className="control-label">
                    {client.childMeta_dischargeDate}
                  </label>
                </Col>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  } else {
    return (
      <div className="formCompNoBg">
        <div className="formTitleDiv">
          <h2 className="formTitle">Clients</h2>
        </div>
        <IfRejected state={getAllClients}>
          <p>Error</p>
        </IfRejected>
        <IfPending state={getAllClients}>
          <p>Loading...</p>
        </IfPending>
        {isLoadingClient && <p>Loading...</p>}
        {clientLoadError && <p>{clientLoadError}</p>}
        <IfFulfilled state={getAllClients}>
          {!isLoadingClient && !clientLoadError && (
          <>
            {selectedView === "facesheet" && (
              <FaceSheet
                valuesSet={isClientSelected}
                userObj={userObj}
                id="facesheet"
                formData={selectedClient}
                onCreated={isClientSelected ? undefined : handleClientCreated}
              />
            )}

            {selectedView === "icwa" && selectedClient && (
              <IcwaScreening
                client={selectedClient}
                userObj={userObj}
                isNewClient={isNewClientFlow}
                onFinish={finishNewClient}
              />
            )}

            {selectedView === "checklist" && (
              <FosterChecklist
                valuesSet={isClientSelected}
                userObj={userObj}
                formData={selectedClient}
              />
            )}
          </>
          )}
        </IfFulfilled>
      </div>
    );
  }
};

export default Clients;

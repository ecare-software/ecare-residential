const createError = require("http-errors");
const express = require("express");
const path = require("path");
const mongoose = require("mongoose");
mongoose.set("useFindAndModify", false);
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const logger = require("morgan");
const methodOverride = require("method-override");
const cors = require("cors");

//routes
const users = require("./routes/api/users");
const treatmentPlans72 = require("./routes/api/treatmentPlans72");
const incidentReport = require("./routes/api/incidentReport");
const seriousIncidentReport = require("./routes/api/seriousIncidentReport");
const restraintReport = require("./routes/api/restraintReport");
const dailyProgressAndActivity = require("./routes/api/dailyProgressAndActivity");
const dailyProgressNoteTwo = require("./routes/api/dailyProgressNoteTwo"); //new route 
const directMessages = require("./routes/api/directMessages");
const discussionMessages = require("./routes/api/discussionMessages");
const illnessInjury = require("./routes/api/illnessInjury");
const admissionAssessment = require("./routes/api/admissionAssessment");
const bodyCheck = require("./routes/api/bodyCheck");
const orientationTraining = require("./routes/api/orientationTraining");
const orientationTrainingMod = require("./routes/api/orientationTrainingMod");
const preServiceTraining = require("./routes/api/preServiceTraining");
const preServiceTrainingMod = require("./routes/api/preServiceTrainingMod");
const firstAidCprTraining = require("./routes/api/firstAidCprTraining");
const firstAidCprTrainingMod = require("./routes/api/firstAidCprTrainingMod");
const annualTraining = require("./routes/api/annualTraining");
const annualTrainingMod = require("./routes/api/AnnualTrainingMod");
const client = require("./routes/api/client");
const email = require("./routes/api/email");
const uploadDocument = require("./routes/api/uploadDocument");
const allForms = require("./routes/api/allFormRoutes");
const homes = require("./routes/api/home");
const awakeNightStaffSignoff = require("./routes/api/awakeNightStaffSignoff");
const nightMonitoring = require("./routes/api/nightMonitoring");
const coinbase = require("./routes/api/coinbase");
const medication = require("./routes/api/medicationRouter");
const fosterChecklist = require("./routes/api/fosterChecklist");
const icwaScreening = require("./routes/api/icwaScreening");
const trainingAttendance = require("./routes/api/trainingAttendance");
const clothingInventory = require("./routes/api/clothingInventory");
const roomCheck = require("./routes/api/roomCheck");
const searchLog = require("./routes/api/searchLog");
const clientRefusal = require("./routes/api/clientRefusal");
const medicationDestruction = require("./routes/api/medicationDestruction");
const cssrsScreening = require("./routes/api/cssrsScreening");
const dischargeSummary = require("./routes/api/dischargeSummary");


//user express
const app = express();
// email test

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);

app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

//  Body Parser middleware
app.use(bodyParser.json());
app.use(methodOverride("_method"));

// get/connet to db
const db = require("./config/keys").mongoURI;
mongoose
  .connect(db, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(() => console.log("connected to db"))
  .catch((err) => {
    "failed-" + console.log(err);
  });

app.use(logger("dev"));
// app.use(express.json());
// app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.use(express.static(path.join(__dirname, "client/build"))); //new

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname + "/client/build/index.html"));
});
app.get("/reports", (req, res) => {
  res.sendFile(path.join(__dirname + "/client/build/index.html"));
});

app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// app.get("/debug-files", (req, res) => {
//   const fs = require("fs");
//   const dir = path.join(__dirname, "uploads/foster-checklists");

//   res.json(fs.readdirSync(dir));
// });

app.get("/debug-files", (req, res) => {
  const fs = require("fs");
  const dir = path.join(__dirname, "uploads/foster-checklists");

  try {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

//use routes
app.use("/api/users", users);
app.use("/api/treatmentPlans72", treatmentPlans72);
app.use("/api/incidentReport", incidentReport);
app.use("/api/seriousIncidentReport", seriousIncidentReport);
app.use("/api/restraintReport", restraintReport);
app.use("/api/dailyProgressAndActivity", dailyProgressAndActivity);
app.use("/api/dailyProgressNoteTwo", dailyProgressNoteTwo); // <-- NEW ROUTE
app.use("/api/directMessages", directMessages);
app.use("/api/discussionMessages", discussionMessages);
app.use("/api/illnessInjury", illnessInjury);
app.use("/api/admissionAssessment", admissionAssessment);
app.use("/api/bodyCheck", bodyCheck);
app.use("/api/orientationTraining", orientationTraining);
app.use("/api/orientationTrainingMod", orientationTrainingMod);
app.use("/api/preServiceTraining", preServiceTraining);
app.use("/api/preServiceTrainingMod", preServiceTrainingMod);
app.use("/api/firstAidCprTraining", firstAidCprTraining);
app.use("/api/firstAidCprTrainingMod", firstAidCprTrainingMod);
app.use("/api/annualTraining", annualTraining);
app.use("/api/annualTrainingMod", annualTrainingMod);
app.use("/api/client", client);
app.use("/api/email", email);
app.use("/api/uploadDocument", uploadDocument);
// app.use("/uploads", express.static("uploads"));
app.use("/api/forms", allForms);
app.use("/api/home", homes);
app.use("/api/awakeNightStaffSignoff", awakeNightStaffSignoff);
app.use("/api/nightMonitoring", nightMonitoring);
app.use("/api/coinbase", coinbase);
app.use("/api/medication", medication);
app.use("/api/fosterChecklist", fosterChecklist);
app.use("/api/trainingAttendance", trainingAttendance);
app.use("/api/clothingInventory", clothingInventory);
app.use("/api/roomCheck", roomCheck);
app.use("/api/searchLog", searchLog);
app.use("/api/clientRefusal", clientRefusal);
app.use("/api/medicationDestruction", medicationDestruction);
app.use("/api/cssrsScreening", cssrsScreening);
app.use("/api/dischargeSummary", dischargeSummary);
app.use("/api/icwaScreening", icwaScreening);

// catch 404 and forward to error handler
app.use(function (req, res, next) {
  next(createError(404));
});

// error handler
app.use(function (err, req, res, next) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get("env") === "development" ? err : {};

  res.status(err.status || 500);
  if (err.status == 404) {
    res.send("Page not found");
  } else {
    res.render("error");
  }
  // render the error page
});

module.exports = app;

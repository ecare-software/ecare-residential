// Runs every tests/server/**/*.test.js file. `node --test <glob>` would do
// this, but the project is pinned to Node 16 (.nvmrc), which has neither the
// --test flag nor glob arguments; node:test runs tests registered by any
// file that's simply required.
const fs = require("fs");
const path = require("path");

function findTestFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findTestFiles(full);
    return entry.name.endsWith(".test.js") ? [full] : [];
  });
}

const files = findTestFiles(__dirname).sort();
if (files.length === 0) {
  console.error("No tests/server/**/*.test.js files found.");
  process.exit(1);
}
files.forEach((file) => require(file));

// Awaits a findOne-style query, treating a malformed id (Mongoose CastError)
// as "no such record" rather than letting it surface as a 500. Any other
// error still throws.
async function findOrNullOnBadId(query) {
  try {
    return await query;
  } catch (err) {
    if (err && err.name === "CastError") return null;
    throw err;
  }
}

module.exports = { findOrNullOnBadId };

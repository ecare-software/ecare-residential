// Express 4 doesn't forward a rejected promise from an async route handler,
// so an unexpected throw (e.g. a DB timeout during the auth lookup) would
// leave the request hanging with no response. Wrapping the handler turns
// that into a clean 500 the client can react to.
function catchAsyncErrors(label, handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      console.error(`Error loading ${label}:`, err);
      if (!res.headersSent) {
        res.status(500).json({ error: `Failed to load ${label}` });
      }
    }
  };
}

module.exports = { catchAsyncErrors };

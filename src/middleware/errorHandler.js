function notFoundHandler(req, res, _next) {
  res.status(404).json({
    message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND',
  });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  console.error('Express error:', err);

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON request body.', code: 'INVALID_JSON' });
  }
  if (err.name === 'ValidationError') {
    const first = Object.values(err.errors || {})[0]?.message || err.message;
    return res.status(400).json({ message: first, code: 'VALIDATION_ERROR' });
  }
  if (err.code === 11000) {
    return res.status(409).json({ message: 'A duplicate record already exists.', code: 'DUPLICATE_KEY' });
  }

  const status = err.statusCode || err.status || 500;
  res.status(status).json({
    message:
      status >= 500 && process.env.NODE_ENV === 'production'
        ? 'Internal server error'
        : err.message || 'Internal server error',
    code: err.code || 'INTERNAL_ERROR',
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};

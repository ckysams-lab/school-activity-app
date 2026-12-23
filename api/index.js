const { handleApiRequest } = require('../lib/router');

module.exports = async function handler(req, res) {
  const host = req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const urlObj = new URL(req.url, `${proto}://${host}`);
  return handleApiRequest(req, res, urlObj);
};

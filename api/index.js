const { createApp } = require('../server/index');
const { createServerlessAppHandler } = require('../shared/blobDbSync');

let cachedHandler = null;

function getHandler() {
  if (!cachedHandler) {
    cachedHandler = createServerlessAppHandler({ createAppFn: createApp });
  }
  return cachedHandler;
}

module.exports = (req, res) => {
  return getHandler().handleRequest(req, res);
};

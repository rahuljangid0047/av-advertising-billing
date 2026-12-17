const { createApp } = require('../server/index');

let cachedApp = null;

function getExpressApp() {
  if (!cachedApp) {
    const instance = createApp({ embedMonitor: false, serverless: true });
    cachedApp = instance.app;
  }
  return cachedApp;
}

module.exports = (req, res) => {
  const app = getExpressApp();
  return app(req, res);
};

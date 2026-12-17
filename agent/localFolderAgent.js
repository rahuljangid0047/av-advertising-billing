/**
 * Secure Local PC Folder Connector Agent (for Online-Hosted Deployments)
 *
 * Why this exists:
 * When the website is hosted online (cloud server), the remote server CANNOT access
 * local drives like D:\Business Data on your Windows PC. Running this lightweight agent
 * locally on Windows binds ONLY to 127.0.0.1:4545, enforces Bearer token authentication,
 * and restricts access strictly to folders you explicitly authorize via Connect Folder.
 */
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../shared/db');
const { createLocalFoldersRouter } = require('../server/routes/localFolders');

function loadOrCreateAgentToken(tokenPath) {
  if (process.env.AV_AGENT_TOKEN) {
    return process.env.AV_AGENT_TOKEN.trim();
  }
  const dir = path.dirname(tokenPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing) return existing;
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(tokenPath, token, 'utf8');
  return token;
}

function createLocalFolderAgentApp(options = {}) {
  const dbPath = options.dbPath || path.resolve(__dirname, '..', 'data', 'local_agent_folders.db');
  const tokenPath = options.tokenPath || path.resolve(__dirname, '..', 'data', '.agent_token');
  const db = options.db || openDatabase(dbPath);
  const authToken = options.authToken || loadOrCreateAgentToken(tokenPath);
  const allowedOrigins = (process.env.AV_ALLOWED_ORIGINS || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // CORS for browser on hosted website connecting to loopback agent
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (allowedOrigins.includes('*')) {
      res.setHeader('Access-Control-Allow-Origin', origin || '*');
    } else if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  app.get('/api/agent/health', (req, res) => {
    res.json({ ok: true, mode: 'local-folder-agent', bind: '127.0.0.1' });
  });

  // Require Bearer token on all folder access endpoints
  app.use('/api/local-folders', (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token || token !== authToken) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing Local Agent token.' });
    }
    next();
  });

  app.use('/api/local-folders', createLocalFoldersRouter(db, null));

  return {
    app,
    db,
    authToken,
    close: () => {
      if (!options.db) db.close();
    },
  };
}

if (require.main === module) {
  const port = Number(process.env.AV_AGENT_PORT || 4545);
  const instance = createLocalFolderAgentApp();
  const server = instance.app.listen(port, '127.0.0.1', () => {
    console.log('==============================================================');
    console.log(`[Local Folder Agent] Listening on http://127.0.0.1:${port}`);
    console.log(`[Local Folder Agent] Security Token: ${instance.authToken}`);
    console.log('[Local Folder Agent] Paste this URL & Token into the website if hosted online.');
    console.log('==============================================================');
  });

  const shutdown = () => {
    server.close();
    instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createLocalFolderAgentApp };

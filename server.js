require('dotenv').config();
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');
const https = require('https');
const http = require('http');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const HTTPS_PORT = process.env.HTTPS_PORT || 3443;

// ─── OWASP Security Headers (required by Zoom Apps) ────────────────
// Zoom will BLOCK the app from rendering without these headers.
app.use((req, res, next) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self' 'unsafe-inline' https://appssdk.zoom.us; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "connect-src 'self' https://*.zoom.us wss://*.zoom.us; " +
    "img-src 'self' data: https:; " +
    "frame-ancestors https://*.zoom.us"
  );
  next();
});

// Session middleware
app.use(session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper: get the base URL (supports ngrok or localhost)
function getBaseUrl(req) {
  if (process.env.NGROK_URL) {
    return process.env.NGROK_URL;
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// ─── Zoom OAuth Routes ─────────────────────────────────────────────

// Step 1: Zoom redirects here after user authorizes the app
app.get('/api/zoomapp/auth', async (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.status(400).send('Missing authorization code');
  }

  try {
    const baseUrl = getBaseUrl(req);

    // Exchange code for access token
    const tokenResponse = await axios.post('https://zoom.us/oauth/token', null, {
      params: {
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: `${baseUrl}/api/zoomapp/auth`
      },
      headers: {
        'Authorization': `Basic ${Buffer.from(
          `${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`
        ).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });

    // Store tokens in session
    req.session.accessToken = tokenResponse.data.access_token;
    req.session.refreshToken = tokenResponse.data.refresh_token;
    req.session.expiresAt = Date.now() + (tokenResponse.data.expires_in * 1000);

    console.log('✅ OAuth successful — tokens stored');

    // Redirect to the main app
    res.redirect('/');
  } catch (error) {
    console.error('❌ OAuth token exchange failed:', error.response?.data || error.message);
    res.status(500).send('Authentication failed. Check your Client ID/Secret.');
  }
});

// Refresh the access token
app.post('/api/zoomapp/refresh', async (req, res) => {
  if (!req.session.refreshToken) {
    return res.status(401).json({ error: 'No refresh token available' });
  }

  try {
    const tokenResponse = await axios.post('https://zoom.us/oauth/token', null, {
      params: {
        grant_type: 'refresh_token',
        refresh_token: req.session.refreshToken
      },
      headers: {
        'Authorization': `Basic ${Buffer.from(
          `${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`
        ).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });

    req.session.accessToken = tokenResponse.data.access_token;
    req.session.refreshToken = tokenResponse.data.refresh_token;
    req.session.expiresAt = Date.now() + (tokenResponse.data.expires_in * 1000);

    res.json({ success: true });
  } catch (error) {
    console.error('❌ Token refresh failed:', error.response?.data || error.message);
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// Check auth status
app.get('/api/zoomapp/status', (req, res) => {
  res.json({
    authenticated: !!req.session.accessToken,
    expiresAt: req.session.expiresAt || null
  });
});

// ─── Install URL (for first-time setup) ─────────────────────────────

app.get('/api/zoomapp/install', (req, res) => {
  const baseUrl = getBaseUrl(req);
  const installUrl = `https://zoom.us/oauth/authorize?response_type=code&client_id=${process.env.ZOOM_CLIENT_ID}&redirect_uri=${encodeURIComponent(`${baseUrl}/api/zoomapp/auth`)}`;
  res.redirect(installUrl);
});

// ─── Catch-all: serve the app ───────────────────────────────────────

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─── Start ──────────────────────────────────────────────────────────

// Start HTTP server
http.createServer(app).listen(PORT, () => {
  console.log('');
  console.log('══════════════════════════════════════════════════');
  console.log('  ⛪  Flow Church — Zoom Auto-Pin');
  console.log('══════════════════════════════════════════════════');
  console.log(`  HTTP  → http://localhost:${PORT}`);
});

// Start HTTPS server if certs exist
const certPath = path.join(__dirname, 'certs', 'cert.pem');
const keyPath = path.join(__dirname, 'certs', 'key.pem');

if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  const httpsOptions = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath)
  };

  https.createServer(httpsOptions, app).listen(HTTPS_PORT, () => {
    console.log(`  HTTPS → https://localhost:${HTTPS_PORT}  ← USE THIS for Zoom`);
    console.log('');
    if (!process.env.ZOOM_CLIENT_ID || !process.env.ZOOM_CLIENT_SECRET) {
      console.log('  ⚠️  Missing ZOOM_CLIENT_ID or ZOOM_CLIENT_SECRET');
      console.log('  Copy .env.example to .env and add your credentials');
    } else {
      console.log('  ✅ Zoom credentials loaded');
    }
    console.log('══════════════════════════════════════════════════');
    console.log('');
  });
} else {
  console.log('');
  console.log('  ⚠️  No SSL certs found. Run:');
  console.log('     mkdir -p certs && openssl req -x509 -newkey rsa:2048 \\');
  console.log('       -keyout certs/key.pem -out certs/cert.pem -days 365 \\');
  console.log('       -nodes -subj "/CN=localhost"');
  console.log('══════════════════════════════════════════════════');
  console.log('');
}

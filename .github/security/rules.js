// Scanner fixtures: parsed as text by Semgrep, never executed.
// ruleid: javascript-dynamic-execution
eval(payload);
// ruleid: javascript-dynamic-execution
new Function(payload);
// ok: javascript-dynamic-execution
JSON.parse(payload);
// ruleid: javascript-insecure-transport
https.request(url, { rejectUnauthorized: false });
// ruleid: javascript-insecure-transport
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
// ok: javascript-insecure-transport
https.request(url, { rejectUnauthorized: true });
// ruleid: electron-unsafe-renderer
new BrowserWindow({ webPreferences: { nodeIntegration: true } });
// ruleid: electron-unsafe-renderer
new BrowserWindow({ webPreferences: { contextIsolation: false } });
// ruleid: electron-unsafe-renderer
new BrowserWindow({ webPreferences: { sandbox: false } });
// ruleid: electron-unsafe-renderer
new BrowserWindow({ webPreferences: { webSecurity: false } });
// ok: electron-unsafe-renderer
new BrowserWindow({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });

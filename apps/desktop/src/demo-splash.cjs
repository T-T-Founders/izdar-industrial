"use strict";
/**
 * Progress window for the first `--demo` start, while the synthetic demo database is
 * created. A static page from memory: no preload, no IPC, no scripts of its own and no
 * network; the main process only replaces the step text.
 */
const TEXT = {
  ru: { title: "IZDAR Industrial — ДЕМО", heading: "Создаётся демо-база", body: "Синтетические данные. Первый запуск занимает 10–20 секунд.", step: "Шаг {n} из {total}" },
  kk: { title: "IZDAR Industrial — ДЕМО", heading: "Демо-база жасалуда", body: "Синтетикалық деректер. Алғашқы іске қосу 10–20 секунд алады.", step: "{total} қадамның {n}-і" },
  en: { title: "IZDAR Industrial — DEMO", heading: "Creating the demo database", body: "Synthetic data. The first start takes 10–20 seconds.", step: "Step {n} of {total}" },
};
const PARTITION = "izdar-demo-splash";
const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(text, dark) {
  const [bg, fg, mute, track] = dark ? ["#141B19", "#E8EEEA", "#A9B6B1", "#2E3A36"] : ["#F7F6F2", "#1B2B28", "#4D5C58", "#DCDAD2"];
  return "<!DOCTYPE html><html><head><meta charset=\"UTF-8\">" +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
    "<title>" + escape(text.title) + "</title><style>" +
    "body{margin:0;font:14px/1.5 system-ui,'Segoe UI',Roboto,Arial,sans-serif;background:" + bg + ";color:" + fg + ";display:grid;place-items:center;height:100vh;user-select:none}" +
    "main{width:360px;display:grid;gap:10px}h1{font-size:18px;margin:0}p{margin:0;color:" + mute + "}" +
    ".bar{height:6px;border-radius:3px;background:" + track + ";overflow:hidden}.bar i{display:block;height:100%;width:100%;transform:scaleX(.04);transform-origin:left;background:#0B6B57;transition:transform .3s}" +
    "</style></head><body><main><h1>" + escape(text.heading) + "</h1><p>" + escape(text.body) + "</p>" +
    "<div class=\"bar\"><i id=\"bar\"></i></div><p id=\"step\">&nbsp;</p></main></body></html>";
}

/** Opens the window; `progress(n, total)` updates it, `close()` removes it. */
async function showDemoSplash(BrowserWindow, session, language, dark) {
  const text = TEXT[language] || TEXT.ru;
  const win = new BrowserWindow({
    title: text.title, width: 460, height: 220, resizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: dark ? "#141B19" : "#F7F6F2", autoHideMenuBar: true, show: false,
    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  // Nothing but the page itself may load.
  session.fromPartition(PARTITION).webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) =>
    callback({ cancel: !details.url.startsWith("data:text/html") }));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show(); });
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page(text, dark)));
  return {
    progress(n, total) {
      if (win.isDestroyed()) return;
      const share = Math.max(0, Math.min(1, n / total)), label = text.step.replace("{n}", n).replace("{total}", total);
      win.setProgressBar(share);
      win.webContents.executeJavaScript("document.getElementById('bar').style.transform=" + JSON.stringify("scaleX(" + Math.max(0.04, share).toFixed(3) + ")") +
        ";document.getElementById('step').textContent=" + JSON.stringify(label) + ";void 0").catch(() => {});
    },
    close() { if (!win.isDestroyed()) win.destroy(); },
  };
}

module.exports = { showDemoSplash };

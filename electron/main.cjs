const { app, BrowserWindow, shell, ipcMain, Notification, dialog } = require('electron');
const path = require('node:path');
const net = require('node:net');
const fs = require('node:fs/promises');
const { fork } = require('node:child_process');

const smoke = process.argv.includes('--smoke');
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.ico');

// Windows bildirimlerinin uygulama adıyla görünmesi için kimlik.
app.setAppUserModelId('com.domainsorgu.app');

let win = null;
let child = null;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startServerProcess(port) {
  return new Promise((resolve, reject) => {
    // Sunucuyu ayrı bir Node sürecinde çalıştır (Electron'un kendi Node'u ile).
    child = fork(path.join(__dirname, '..', 'server.js'), [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let log = '';
    const timer = setTimeout(() => reject(new Error('Sunucu zaman aşımına uğradı.')), 10000);
    const onData = (chunk) => {
      log += chunk.toString();
      if (/çalışıyor/.test(log)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Sunucu kapandı (kod ${code}): ${log.trim()}`));
    });
  });
}

/* ---------------- BİLDİRİM ---------------- */
ipcMain.handle(
  'ds:notify',
  (event, payload) =>
    new Promise((resolve) => {
      const title = String((payload && payload.title) || 'Domain Sorgu');
      const body = String((payload && payload.body) || '');
      const done = (result) => {
        if (smoke) console.log('SMOKE NOTIFY:', JSON.stringify(result));
        resolve(result);
      };
      if (!Notification.isSupported()) {
        done({ ok: false, error: 'unsupported' });
        return;
      }
      let finished = false;
      let note;
      const finish = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(result);
      };
      try {
        note = new Notification({ title, body, icon: ICON_PATH });
      } catch (err) {
        done({ ok: false, error: err && err.message ? err.message : String(err) });
        return;
      }
      note.on('show', () => finish({ ok: true }));
      note.on('failed', (_e, err) => finish({ ok: false, error: String(err) }));
      const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), 6000);
      note.show();
      if (smoke) setTimeout(() => { try { note.close(); } catch {} }, 4000);
    }),
);

/* ---------------- PDF KAYDET ---------------- */
ipcMain.handle('ds:save-pdf', async (event, options = {}) => {
  let filePath = null;
  if (smoke && typeof options.testPath === 'string') {
    filePath = options.testPath;
  } else {
    const name = String(options.defaultName || 'domain-sorgu').replace(/[^a-z0-9._-]+/gi, '-');
    const res = await dialog.showSaveDialog(win, {
      title: 'PDF olarak kaydet',
      defaultPath: path.join(app.getPath('documents'), `${name}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    filePath = res.filePath;
  }
  const data = await event.sender.printToPDF({ printBackground: true, pageSize: 'A4' });
  await fs.writeFile(filePath, data);
  return { saved: filePath, bytes: data.length };
});

async function createWindow() {
  const port = await getFreePort();
  await startServerProcess(port);
  const url = `http://127.0.0.1:${port}`;

  win = new BrowserWindow({
    width: 1100,
    height: 900,
    minWidth: 380,
    minHeight: 520,
    title: 'Domain Süre Sorgu',
    icon: ICON_PATH,
    backgroundColor: '#ece6d9',
    autoHideMenuBar: true,
    show: !smoke,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Dış bağlantılar sistem tarayıcısında açılsın.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });

  await win.loadURL(url);
  return url;
}

function stopServer() {
  if (child) {
    child.kill();
    child = null;
  }
}

if (smoke) {
  // Test modu: pencereyi göstermeden sorguyu, PDF kaydını ve bildirimi dener, sonucu yazar ve çıkar.
  app.whenReady().then(async () => {
    try {
      await createWindow();
      const out = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('domainInput').value = 'google.com';
        document.getElementById('submitBtn').click();
        for (let i = 0; i < 60; i++) {
          await new Promise(r => setTimeout(r, 250));
          const r = document.getElementById('result');
          if (r && r.classList.contains('show')) break;
          const e = document.getElementById('error');
          if (e && e.classList.contains('show')) return 'ERROR: ' + e.textContent;
        }
        return document.getElementById('rDays').textContent + ' | ' + document.getElementById('rExpires').textContent + ' | ' + document.getElementById('rTotal').textContent;
      })()`);
      console.log('SMOKE:', out);

      // 1) PDF kaydı
      const pdfPath = path.join(app.getPath('temp'), `domain-sorgu-test-${Date.now()}.pdf`);
      const pdfOut = await win.webContents.executeJavaScript(
        `window.desktop.savePdf({ defaultName: 'google.com', testPath: ${JSON.stringify(pdfPath)} })`,
      );
      let pdfInfo = 'yok';
      try {
        const buf = await fs.readFile(pdfPath);
        pdfInfo = `bytes=${buf.length} header=${buf.slice(0, 5).toString()} pages=${(buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length}`;
        if (!process.env.DS_KEEP_PDF) await fs.unlink(pdfPath);
      } catch (err) {
        pdfInfo = 'hata: ' + (err && err.message ? err.message : err);
      }
      console.log('SMOKE PDF:', JSON.stringify(pdfOut), pdfInfo);

      // 2) Bildirim: bitişine 12 gün kalmış gibi sahte yanıt döndürüp gerçek arayüz akışını çalıştır.
      const notifyOut = await win.webContents.executeJavaScript(`(async () => {
        try { localStorage.removeItem('ds_notified'); } catch {}
        const realFetch = window.fetch;
        window.fetch = async (url, ...rest) => {
          if (String(url).includes('domain=bitiyor-test.com')) {
            const now = Date.now();
            const data = {
              domain: 'bitiyor-test.com', registrar: 'Test Kayıt', statuses: [], source: 'RDAP',
              createdAt: new Date(now - 354 * 86400000).toISOString(),
              expiresAt: new Date(now + 12 * 86400000).toISOString(),
              daysRemaining: 12, expired: false, elapsedDays: 354, totalDays: 366, progress: 0.967,
              checkedAt: new Date(now).toISOString(),
            };
            return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return realFetch(url, ...rest);
        };
        const inp = document.getElementById('domainInput');
        inp.value = 'bitiyor-test.com';
        document.getElementById('form').requestSubmit();
        for (let i = 0; i < 40; i++) {
          await new Promise(r => setTimeout(r, 100));
          if (document.getElementById('rDomain').textContent === 'bitiyor-test.com') break;
        }
        window.fetch = realFetch;
        return document.getElementById('rDomain').textContent + ' | ' + document.getElementById('rBadge').textContent;
      })()`);
      await new Promise((r) => setTimeout(r, 1800));
      const saved = await win.webContents.executeJavaScript(`localStorage.getItem('ds_notified') || 'bos'`);
      console.log('SMOKE NOTIFY FLOW:', notifyOut, '| kayit:', saved);
    } catch (err) {
      console.error('SMOKE FAIL:', err && err.message ? err.message : err);
      process.exitCode = 1;
    } finally {
      if (win) win.destroy();
      stopServer();
      app.quit();
    }
  });
} else {
  app.whenReady().then(async () => {
    try {
      await createWindow();
    } catch (err) {
      console.error('Pencere açılamadı:', err && err.message ? err.message : err);
      stopServer();
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    stopServer();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', stopServer);

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
}

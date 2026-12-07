const MENU_SEARCH_IMAGE = "fsai-search-image";
const MENU_CAPTURE_REGION = "fsai-capture-region";
const MENU_SCAN_SCREEN = "fsai-scan-screen";

const PENDING_JOB_KEY = "fsai_pending_job";

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SEARCH_IMAGE,
      title: "Search Face with FaceSearchAI",
      contexts: ["image"],
    });
    chrome.contextMenus.create({
      id: MENU_CAPTURE_REGION,
      title: "Screenshot Area & Face Search (Alt+Shift+F)",
      contexts: ["page", "video", "image", "frame"],
    });
    chrome.contextMenus.create({
      id: MENU_SCAN_SCREEN,
      title: "Scan All Faces on This Screen",
      contexts: ["page", "video", "frame"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
});

async function dispatchJobToSidePanel(tab, job) {
  const payload = { ...job, id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, createdAt: Date.now() };
  await chrome.storage.session.set({ [PENDING_JOB_KEY]: payload });
  chrome.runtime.sendMessage({ type: "FSAI_JOB", job: payload }).catch(() => {
    // Side panel may still be mounting; it reads PENDING_JOB_KEY on startup.
  });
}

async function openPanelForTab(tab) {
  if (!tab?.id || !chrome.sidePanel?.open) return;
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch {
    if (tab.windowId != null) {
      await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
  }
}

async function startRegionCapture(tab) {
  if (!tab?.id || tab.windowId == null) return;
  if (!tab.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
    await openPanelForTab(tab);
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: "Chrome blocks screenshots on browser internal pages. Switch to any website or video tab and try again.",
    });
    return;
  }

  let screenshotDataUrl;
  try {
    screenshotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "png",
    });
  } catch (err) {
    await openPanelForTab(tab);
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: `Could not capture tab screenshot: ${err?.message || "Permission unavailable on this page."}`,
    });
    return;
  }

  try {
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id },
      files: ["content/crop-overlay.css"],
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content/crop-overlay.js"],
    });
    await chrome.tabs.sendMessage(tab.id, {
      type: "FSAI_START_CROP",
      screenshotDataUrl,
    });
  } catch (err) {
    // If scripting injection is blocked on a restricted page, fall back to full screen face scan
    await openPanelForTab(tab);
    await dispatchJobToSidePanel(tab, {
      kind: "scan_screen",
      dataUrl: screenshotDataUrl,
      pageUrl: tab.url,
      pageTitle: tab.title || "",
    });
  }
}

async function startFullScreenScan(tab) {
  if (!tab?.id || tab.windowId == null) return;
  await openPanelForTab(tab);
  if (!tab.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: "Switch to any website, social feed, or video tab to scan faces on screen.",
    });
    return;
  }
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "jpeg",
      quality: 92,
    });
    await dispatchJobToSidePanel(tab, {
      kind: "scan_screen",
      dataUrl,
      pageUrl: tab.url,
      pageTitle: tab.title || "",
    });
  } catch (err) {
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: `Screen capture unavailable: ${err?.message || "Try clicking the extension icon on a regular webpage."}`,
    });
  }
}

async function startRightClickImageSearch(tab, srcUrl) {
  if (!tab?.id) return;
  await openPanelForTab(tab);

  // Capture a visible-tab fallback AND extract the clicked image's rendered data/rect in the page
  let capturedDataUrl = null;
  let fallbackTabPng = null;
  try {
    if (tab.windowId != null) {
      fallbackTabPng = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    }
  } catch {
    // ignore
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [srcUrl, fallbackTabPng],
      func: async (targetSrc, tabPng) => {
        const imgs = Array.from(document.querySelectorAll("img"));
        const match = imgs.find((im) => im.currentSrc === targetSrc || im.src === targetSrc);

        // 1. Try direct same-origin / CORS canvas extraction from the live <img>
        if (match && match.naturalWidth > 0 && match.naturalHeight > 0) {
          try {
            const c = document.createElement("canvas");
            const maxDim = 1440;
            const sc = Math.min(1, maxDim / Math.max(match.naturalWidth, match.naturalHeight));
            c.width = Math.max(2, Math.round(match.naturalWidth * sc));
            c.height = Math.max(2, Math.round(match.naturalHeight * sc));
            const ctx = c.getContext("2d");
            ctx.drawImage(match, 0, 0, c.width, c.height);
            return { dataUrl: c.toDataURL("image/jpeg", 0.93) };
          } catch {
            // Tainted cross-origin canvas — fall through to Retina viewport crop
          }
        }

        // 2. Crop the exact rendered element out of the captured Retina tab screenshot
        if (match && tabPng) {
          const rect = match.getBoundingClientRect();
          if (rect.width >= 20 && rect.height >= 20) {
            const dpr = window.devicePixelRatio || 1;
            const shot = await new Promise((resolve, reject) => {
              const i = new Image();
              i.onload = () => resolve(i);
              i.onerror = reject;
              i.src = tabPng;
            });
            const sx = Math.max(0, Math.round(rect.left * dpr));
            const sy = Math.max(0, Math.round(rect.top * dpr));
            const sw = Math.min(shot.naturalWidth - sx, Math.round(rect.width * dpr));
            const sh = Math.min(shot.naturalHeight - sy, Math.round(rect.height * dpr));
            if (sw >= 20 && sh >= 20) {
              const c = document.createElement("canvas");
              c.width = sw;
              c.height = sh;
              c.getContext("2d").drawImage(shot, sx, sy, sw, sh, 0, 0, sw, sh);
              return { dataUrl: c.toDataURL("image/jpeg", 0.93) };
            }
          }
        }
        return { dataUrl: null };
      },
    });
    capturedDataUrl = results?.[0]?.result?.dataUrl || null;
  } catch {
    capturedDataUrl = null;
  }

  await dispatchJobToSidePanel(tab, {
    kind: "image_search",
    dataUrl: capturedDataUrl,
    imageUrl: srcUrl,
    pageUrl: tab.url || "",
    pageTitle: tab.title || "",
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === MENU_SEARCH_IMAGE && info.srcUrl) {
    void startRightClickImageSearch(tab, info.srcUrl);
  } else if (info.menuItemId === MENU_CAPTURE_REGION) {
    void startRegionCapture(tab);
  } else if (info.menuItemId === MENU_SCAN_SCREEN) {
    void startFullScreenScan(tab);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === "capture-region") {
    void startRegionCapture(tab);
  } else if (command === "scan-screen") {
    void startFullScreenScan(tab);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "FSAI_CROP_COMPLETE" && msg.dataUrl) {
    const tab = sender.tab;
    void (async () => {
      if (tab) await openPanelForTab(tab);
      await dispatchJobToSidePanel(tab, {
        kind: "cropped_region",
        dataUrl: msg.dataUrl,
        pageUrl: tab?.url || "",
        pageTitle: tab?.title || "",
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "FSAI_TRIGGER_REGION") {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) await startRegionCapture(tab);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "FSAI_TRIGGER_SCAN_SCREEN") {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) await startFullScreenScan(tab);
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});

const MENU_SEARCH_IMAGE = "fsai-search-image";
const MENU_CAPTURE_REGION = "fsai-capture-region";
const MENU_SCAN_SCREEN = "fsai-scan-screen";

const PENDING_JOB_KEY = "fsai_pending_job";

const RESTRICTED_URL_RE =
  /^(chrome|edge|brave|opera|vivaldi|about|chrome-extension|chrome-search|devtools|view-source):/i;
const WEBSTORE_URL_RE =
  /^https?:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons)\b/i;

function isRestrictedUrl(url) {
  if (!url) return true;
  return RESTRICTED_URL_RE.test(url) || WEBSTORE_URL_RE.test(url);
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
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
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

async function clearActionBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ text: "", ...(tabId != null ? { tabId } : {}) });
  } catch {
    // ignore
  }
}

async function setReadyBadge(tabId) {
  try {
    await chrome.action.setBadgeBackgroundColor({
      color: "#2563eb",
      ...(tabId != null ? { tabId } : {}),
    });
    await chrome.action.setBadgeText({ text: "1", ...(tabId != null ? { tabId } : {}) });
  } catch {
    // ignore
  }
}

async function dispatchJobToSidePanel(tab, job) {
  const payload = {
    ...job,
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
  };
  await chrome.storage.session.set({ [PENDING_JOB_KEY]: payload });
  try {
    await chrome.runtime.sendMessage({ type: "FSAI_JOB", job: payload });
    await clearActionBadge(tab?.id);
  } catch {
    // Side panel may still be mounting; it reads PENDING_JOB_KEY on startup.
  }
}

function openPanelForTab(tab) {
  if (!tab?.id || !chrome.sidePanel?.open) return Promise.resolve(false);
  return chrome.sidePanel
    .open({ tabId: tab.id })
    .then(() => true)
    .catch(() => {
      if (tab.windowId != null) {
        return chrome.sidePanel
          .open({ windowId: tab.windowId })
          .then(() => true)
          .catch(() => false);
      }
      return false;
    });
}

async function startRegionCapture(tab) {
  if (!tab?.id || tab.windowId == null) return;
  if (isRestrictedUrl(tab.url)) {
    const panelPromise = openPanelForTab(tab);
    await panelPromise;
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message:
        "Chrome restricts screenshots on internal and Web Store pages. Switch to any website, social feed, or video tab and try again.",
    });
    return;
  }

  let screenshotDataUrl;
  try {
    screenshotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "png",
    });
  } catch (err) {
    const opened = await openPanelForTab(tab);
    if (!opened) await setReadyBadge(tab.id);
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
  } catch {
    // If scripting injection is blocked on a restricted page, fall back to full screen face scan.
    const opened = await openPanelForTab(tab);
    if (!opened) await setReadyBadge(tab.id);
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
  if (isRestrictedUrl(tab.url)) {
    await openPanelForTab(tab);
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: "Switch to any website, social feed, or video tab to scan faces on screen.",
    });
    return;
  }

  // Kick off capture BEFORE opening the side panel in the same gesture turn so
  // the screenshot grabs the un-reflowed viewport while keeping the user gesture.
  const capturePromise = chrome.tabs.captureVisibleTab(tab.windowId, {
    format: "jpeg",
    quality: 92,
  });
  const panelPromise = openPanelForTab(tab);

  try {
    const [dataUrl] = await Promise.all([capturePromise, panelPromise]);
    await dispatchJobToSidePanel(tab, {
      kind: "scan_screen",
      dataUrl,
      pageUrl: tab.url,
      pageTitle: tab.title || "",
    });
  } catch (err) {
    await panelPromise;
    await dispatchJobToSidePanel(tab, {
      kind: "error",
      message: `Screen capture unavailable: ${err?.message || "Try clicking the extension icon on a regular webpage."}`,
    });
  }
}

async function startRightClickImageSearch(tab, srcUrl) {
  if (!tab?.id) return;

  // Kick off viewport capture and sidePanel.open in the same user-gesture turn
  // so the page geometry matches the clicked image before side-panel reflow.
  const fallbackCapturePromise =
    tab.windowId != null && !isRestrictedUrl(tab.url)
      ? chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => null)
      : Promise.resolve(null);
  const panelPromise = openPanelForTab(tab);

  const [fallbackTabPng] = await Promise.all([fallbackCapturePromise, panelPromise]);
  let capturedDataUrl = null;

  if (!isRestrictedUrl(tab.url)) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [srcUrl, fallbackTabPng],
        func: async (targetSrc, tabPng) => {
          const resolveHref = (raw) => {
            if (!raw) return "";
            try {
              return new URL(raw, window.location.href).href;
            } catch {
              return raw;
            }
          };
          const normalizedTarget = resolveHref(targetSrc);
          const imgs = Array.from(document.querySelectorAll("img"));
          const match =
            imgs.find(
              (im) =>
                im.currentSrc === targetSrc ||
                im.src === targetSrc ||
                resolveHref(im.currentSrc) === normalizedTarget ||
                resolveHref(im.src) === normalizedTarget,
            ) || null;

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
              // Tainted cross-origin canvas — fall through to Retina viewport crop.
            }
          }

          // 2. Crop the exact rendered element out of the captured Retina tab screenshot
          if (match && tabPng) {
            const rect = match.getBoundingClientRect();
            if (rect.width >= 20 && rect.height >= 20) {
              const shot = await new Promise((resolve, reject) => {
                const i = new Image();
                i.onload = () => resolve(i);
                i.onerror = reject;
                i.src = tabPng;
              });
              const scaleX = shot.naturalWidth / Math.max(1, window.innerWidth);
              const scaleY = shot.naturalHeight / Math.max(1, window.innerHeight);
              const sx = Math.max(0, Math.round(rect.left * scaleX));
              const sy = Math.max(0, Math.round(rect.top * scaleY));
              const sw = Math.min(shot.naturalWidth - sx, Math.round(rect.width * scaleX));
              const sh = Math.min(shot.naturalHeight - sy, Math.round(rect.height * scaleY));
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
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    if (command === "capture-region") {
      await startRegionCapture(tab);
    } else if (command === "scan-screen") {
      await startFullScreenScan(tab);
    }
  } catch {
    // ignore command query errors
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "FSAI_CROP_COMPLETE" && msg.dataUrl) {
    const tab = sender.tab;
    void (async () => {
      let opened = false;
      if (tab) {
        opened = await openPanelForTab(tab);
        if (!opened) {
          await setReadyBadge(tab.id);
        }
      }
      await dispatchJobToSidePanel(tab, {
        kind: "cropped_region",
        dataUrl: msg.dataUrl,
        pageUrl: tab?.url || "",
        pageTitle: tab?.title || "",
      });
      sendResponse({ ok: true, panelOpened: opened });
    })();
    return true;
  }

  if (msg?.type === "FSAI_TRIGGER_REGION") {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab) await startRegionCapture(tab);
        sendResponse({ ok: Boolean(tab) });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || "Failed to start region capture" });
      }
    })();
    return true;
  }

  if (msg?.type === "FSAI_TRIGGER_SCAN_SCREEN") {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab) await startFullScreenScan(tab);
        sendResponse({ ok: Boolean(tab) });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || "Failed to start screen scan" });
      }
    })();
    return true;
  }

  if (msg?.type === "FSAI_CLEAR_BADGE") {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      await clearActionBadge(tab?.id);
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});

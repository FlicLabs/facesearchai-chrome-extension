const API_BASE = "https://www.facesearchai.com/api/v1";
const PENDING_JOB_KEY = "fsai_pending_job";
const HISTORY_KEY = "fsai_history_v1";

const elAccountPill = document.getElementById("account-pill");
const elBtnRegion = document.getElementById("btn-region");
const elBtnScanScreen = document.getElementById("btn-scan-screen");
const elDropzone = document.getElementById("dropzone");
const elFileInput = document.getElementById("file-input");
const elBanner = document.getElementById("status-banner");
const elCastSection = document.getElementById("cast-section");
const elCastLabel = document.getElementById("cast-label");
const elCastStrip = document.getElementById("cast-strip");
const elBtnSearchAllCast = document.getElementById("btn-search-all-cast");
const elResultSection = document.getElementById("result-section");
const elHistorySection = document.getElementById("history-section");
const elHistoryList = document.getElementById("history-list");
const elBtnClearHistory = document.getElementById("btn-clear-history");

let currentCast = [];
let activeCastIdx = 0;
let historyItems = [];
let lastProcessedJobId = null;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showBanner(text, kind = "info") {
  if (!text) {
    elBanner.classList.add("hidden");
    return;
  }
  elBanner.textContent = text;
  elBanner.className = `banner ${kind === "error" ? "error" : kind === "warn" ? "warn" : ""}`;
}

function dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(",");
  const mime = (head.match(/data:([^;]+);/) || [])[1] || "image/jpeg";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function checkAccountSession() {
  try {
    const res = await fetch(`${API_BASE}/user/profile`, {
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return;
    const data = await res.json();
    const user = data?.user || data;
    const credits =
      typeof user?.credits === "number"
        ? user.credits + (Number(user?.free_credits) || 0)
        : null;
    const label =
      credits != null
        ? `${credits} cr`
        : user?.email
          ? user.email.split("@")[0]
          : "Signed in";
    elAccountPill.textContent = label;
    elAccountPill.href = "https://www.facesearchai.com/account";
    elAccountPill.classList.add("signed-in");
  } catch {
    // Stay on default Sign in pill
  }
}

async function loadHistory() {
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    historyItems = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
    renderHistory();
  } catch {
    historyItems = [];
  }
}

async function saveToHistory(entry) {
  historyItems = [entry, ...historyItems.filter((h) => h.id !== entry.id)].slice(0, 12);
  renderHistory();
  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: historyItems });
  } catch {
    // Storage quota guard
  }
}

function renderHistory() {
  if (!historyItems.length) {
    elHistorySection.classList.add("hidden");
    return;
  }
  elHistorySection.classList.remove("hidden");
  elHistoryList.innerHTML = historyItems
    .map((item, idx) => {
      const name = item.name || "Face Search";
      const sub = `${item.matchCount ?? 0} matches · ${new Date(item.ts).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })}`;
      return `
        <button type="button" class="history-item" data-hidx="${idx}">
          <img src="${esc(item.cropDataUrl)}" alt="Face" />
          <div>
            <strong>${esc(name)}</strong>
            <span>${esc(sub)}</span>
          </div>
        </button>
      `;
    })
    .join("");

  elHistoryList.querySelectorAll(".history-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-hidx"));
      const item = historyItems[idx];
      if (item?.identity) {
        renderIdentityCard(item.cropDataUrl, item.identity, false);
      }
    });
  });
}

function renderCastStrip() {
  if (!currentCast.length) {
    elCastSection.classList.add("hidden");
    return;
  }
  elCastSection.classList.remove("hidden");
  elCastLabel.textContent = `Detected Faces (${currentCast.length})`;
  if (currentCast.length > 1) {
    elBtnSearchAllCast.classList.remove("hidden");
  } else {
    elBtnSearchAllCast.classList.add("hidden");
  }

  elCastStrip.innerHTML = currentCast
    .map((face, idx) => {
      const id = face.identity;
      const name = id?.dossier?.full_name || id?.likely_name || `Face ${idx + 1}`;
      return `
        <button type="button" class="cast-chip ${idx === activeCastIdx ? "active" : ""}" data-cidx="${idx}">
          <img src="${esc(face.cropDataUrl)}" alt="${esc(name)}" />
          <span>${esc(name)}</span>
        </button>
      `;
    })
    .join("");

  elCastStrip.querySelectorAll(".cast-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-cidx"));
      activeCastIdx = idx;
      renderCastStrip();
      const target = currentCast[idx];
      if (!target) return;
      if (target.identity) {
        renderIdentityCard(target.cropDataUrl, target.identity, target.loading);
      } else {
        void runIdentifyOnFace(idx);
      }
    });
  });
}

function renderIdentityCard(cropDataUrl, identity, isStreaming = false) {
  elResultSection.classList.remove("hidden");

  if (!identity) {
    elResultSection.innerHTML = `
      <div class="dossier-card">
        <div class="dossier-head">
          <img src="${esc(cropDataUrl)}" alt="Face crop" class="query-face" />
          <div class="dossier-meta">
            <h2 class="person-name">Searching web faces…</h2>
            <p class="headline">Running multi-engine reverse face search &amp; live web dossier scraper.</p>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (identity.status === "paywall_required") {
    elResultSection.innerHTML = `
      <div class="dossier-card">
        <div class="dossier-head">
          <img src="${esc(cropDataUrl)}" alt="Face crop" class="query-face" />
          <div class="dossier-meta">
            <h2 class="person-name">Daily Free Limit Reached</h2>
            <p class="headline">${esc(identity.message || "Sign in or upgrade on FaceSearchAI for unlimited searches & unlocked full dossiers.")}</p>
          </div>
        </div>
        <div class="cta-row">
          <a href="https://www.facesearchai.com/pricing" target="_blank" rel="noopener noreferrer" class="cta-link cta-upgrade">
            Unlock Unlimited on FaceSearchAI ↗
          </a>
        </div>
      </div>
    `;
    return;
  }

  const d = identity.dossier || {};
  const bestName = d.full_name || identity.likely_name || null;
  const prob = d.name_probability ?? identity.name_probability;
  const headline = d.headline || identity.role_or_category || "";
  const basis = d.name_basis || identity.name_basis || "";
  const bullets =
    Array.isArray(d.dossier_bullets) && d.dossier_bullets.length
      ? d.dossier_bullets
      : Array.isArray(identity.dossier_bullets)
        ? identity.dossier_bullets
        : [];
  const summary = d.short_summary || identity.summary || "";
  const starters =
    Array.isArray(d.conversation_starters) && d.conversation_starters.length
      ? d.conversation_starters
      : Array.isArray(identity.conversation_starters)
        ? identity.conversation_starters
        : [];
  const photos = Array.isArray(identity.top_photos) ? identity.top_photos : [];
  const profiles = Array.isArray(d.profiles) ? d.profiles : [];
  const sources = Array.isArray(d.scraped_sources) ? d.scraped_sources : [];
  const matchCount = identity.match_count ?? photos.length;
  const isLocked = Boolean(identity.locked || d.locked);

  const nameHeading = bestName
    ? esc(bestName)
    : isStreaming
      ? "Analyzing matches…"
      : isLocked && matchCount > 0
        ? `${matchCount} Web Matches Found`
        : matchCount > 0
          ? "No Verified Name Found"
          : "No Public Web Matches";

  const probBadge =
    bestName && typeof prob === "number"
      ? `<span class="prob-badge">${Math.round(prob)}% sure</span>`
      : isStreaming
        ? `<span class="prob-badge">Streaming…</span>`
        : "";

  const shareUrl = identity.share_id
    ? `https://www.facesearchai.com/search/results/${encodeURIComponent(identity.share_id)}`
    : "https://www.facesearchai.com/search";

  elResultSection.innerHTML = `
    <article class="dossier-card">
      <div class="dossier-head">
        <img src="${esc(cropDataUrl)}" alt="Searched face" class="query-face" />
        <div class="dossier-meta">
          <div class="name-row">
            <h2 class="person-name">${nameHeading}</h2>
            ${probBadge}
          </div>
          ${headline ? `<p class="headline">${esc(headline)}</p>` : ""}
          ${basis ? `<p class="basis">${esc(basis)}</p>` : ""}
          <p class="basis">${matchCount} match${matchCount === 1 ? "" : "es"}${isLocked ? " · Preview mode" : ""}</p>
        </div>
      </div>

      ${
        bullets.length
          ? `<div><div class="section-label">Key Dossier Facts</div><ul class="bullets">${bullets
              .map((b) => `<li>${esc(b)}</li>`)
              .join("")}</ul></div>`
          : summary
            ? `<p class="summary">${esc(summary)}</p>`
            : ""
      }

      ${
        photos.length
          ? `<div>
              <div class="section-label">Matched Photos (${photos.length})</div>
              <div class="photo-grid">
                ${photos
                  .slice(0, 12)
                  .map(
                    (p) => `
                  <a class="photo-tile" href="${esc(p.source_url || shareUrl)}" target="_blank" rel="noopener noreferrer">
                    <img src="${esc(p.image_url || "")}" alt="${esc(p.domain || "Match")}" loading="lazy" />
                    <div class="photo-cap">
                      <span>${esc(p.domain || "web")}</span>
                      ${typeof p.score === "number" ? `<strong>${Math.round(p.score)}%</strong>` : ""}
                    </div>
                  </a>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      ${
        profiles.length
          ? `<div>
              <div class="section-label">Matched Profiles</div>
              <div class="profiles-row">
                ${profiles
                  .map(
                    (pr) => `
                  <a class="profile-pill" href="${esc(pr.url || shareUrl)}" target="_blank" rel="noopener noreferrer">
                    ${esc(pr.platform || "Profile")}${pr.handle ? `: ${esc(pr.handle)}` : ""}
                  </a>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      ${
        starters.length
          ? `<div><div class="section-label">Conversation Context</div><ul class="bullets">${starters
              .map((s) => `<li>${esc(s)}</li>`)
              .join("")}</ul></div>`
          : ""
      }

      ${
        sources.length
          ? `<div>
              <div class="section-label">Scraped Web Sources (${sources.length})</div>
              <div class="sources-list">
                ${sources
                  .slice(0, 5)
                  .map(
                    (s) => `
                  <a class="source-item" href="${esc(s.url || shareUrl)}" target="_blank" rel="noopener noreferrer">
                    <strong>${esc(s.title || s.domain || s.url)}</strong>
                    ${s.excerpt ? `<p>${esc(s.excerpt)}</p>` : ""}
                  </a>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="cta-row">
        <a href="${esc(shareUrl)}" target="_blank" rel="noopener noreferrer" class="cta-link">
          Open Full Report ↗
        </a>
        ${
          isLocked
            ? `<a href="https://www.facesearchai.com/pricing" target="_blank" rel="noopener noreferrer" class="cta-link cta-upgrade">
                Unlock Names &amp; Links
              </a>`
            : ""
        }
      </div>
    </article>
  `;
}

async function runIdentifyOnFace(castIdx) {
  const face = currentCast[castIdx];
  if (!face || face.loading) return;

  face.loading = true;
  if (castIdx === activeCastIdx) {
    renderIdentityCard(face.cropDataUrl, face.identity, true);
  }
  showBanner("Searching face & scraping top web sources…");

  const sessionId = `ext_${Date.now().toString(36)}`;
  const personKey = face.personKey || `f${castIdx + 1}`;

  try {
    const fd = new FormData();
    fd.append("file", dataUrlToBlob(face.cropDataUrl), "face.jpg");
    fd.append("session_id", sessionId);
    fd.append("person_key", personKey);

    const res = await fetch(`${API_BASE}/search/live-identify/stream`, {
      method: "POST",
      credentials: "include",
      body: fd,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.detail || errBody?.message || `Search failed (HTTP ${res.status})`);
    }

    let latest = null;
    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const evt = JSON.parse(trimmed);
            latest = { ...(latest || {}), ...evt };
            face.identity = latest;
            if (castIdx === activeCastIdx) {
              renderIdentityCard(face.cropDataUrl, latest, evt.event !== "done");
            }
            renderCastStrip();
          } catch {
            // ignore partial line
          }
        }
      }
    }

    if (latest) {
      if (typeof latest.credits_remaining === "number") {
        elAccountPill.textContent = `${latest.credits_remaining} cr`;
        elAccountPill.classList.add("signed-in");
      }
      const bestName = latest?.dossier?.full_name || latest?.likely_name || null;
      await saveToHistory({
        id: `${sessionId}_${personKey}`,
        ts: Date.now(),
        cropDataUrl: face.cropDataUrl,
        name: bestName || `${latest.match_count || 0} matches`,
        matchCount: latest.match_count || latest.top_photos?.length || 0,
        identity: latest,
      });
    }
    showBanner("");
  } catch (err) {
    showBanner(err?.message || "Face search failed. Please try again.", "error");
  } finally {
    face.loading = false;
    if (castIdx === activeCastIdx && face.identity) {
      renderIdentityCard(face.cropDataUrl, face.identity, false);
    }
  }
}

async function detectAndSearchImage(dataUrl, { autoSearchAllSingle = true, fallbackDirect = true } = {}) {
  showBanner("Detecting faces in capture…");
  currentCast = [];
  activeCastIdx = 0;
  renderCastStrip();
  elResultSection.classList.add("hidden");

  const sessionId = `extdet_${Date.now().toString(36)}`;
  try {
    const fd = new FormData();
    fd.append("file", dataUrlToBlob(dataUrl), "capture.jpg");
    fd.append("session_id", sessionId);

    const res = await fetch(`${API_BASE}/search/live-detect`, {
      method: "POST",
      credentials: "include",
      body: fd,
    });

    if (res.ok) {
      const det = await res.json();
      const faces = Array.isArray(det?.faces) ? det.faces : [];
      const usable = faces.filter((f) => f.crop_b64);
      if (usable.length > 0) {
        currentCast = usable.map((f, i) => ({
          personKey: f.person_key || `p${i + 1}`,
          cropDataUrl: `data:image/jpeg;base64,${f.crop_b64}`,
          confidence: f.confidence,
          identity: null,
          loading: false,
        }));
        activeCastIdx = 0;
        renderCastStrip();

        if (usable.length === 1 && autoSearchAllSingle) {
          await runIdentifyOnFace(0);
        } else {
          showBanner(`Found ${usable.length} faces — tap any face above to identify or click Search All.`);
        }
        return;
      }
    }
  } catch {
    // Fall through to direct search on tight user crop
  }

  if (fallbackDirect) {
    currentCast = [
      {
        personKey: "crop1",
        cropDataUrl: dataUrl,
        identity: null,
        loading: false,
      },
    ];
    activeCastIdx = 0;
    renderCastStrip();
    await runIdentifyOnFace(0);
  } else {
    showBanner("No clear faces detected on this screen. Try Screenshot Area (⌥⇧F) to drag directly around a face.", "warn");
  }
}

async function handleJob(job) {
  if (!job || job.id === lastProcessedJobId) return;
  lastProcessedJobId = job.id;

  if (job.kind === "error") {
    showBanner(job.message || "Capture failed.", "error");
    return;
  }

  if (job.kind === "cropped_region" && job.dataUrl) {
    await detectAndSearchImage(job.dataUrl, { autoSearchAllSingle: true, fallbackDirect: true });
    return;
  }

  if (job.kind === "scan_screen" && job.dataUrl) {
    await detectAndSearchImage(job.dataUrl, { autoSearchAllSingle: true, fallbackDirect: false });
    return;
  }

  if (job.kind === "image_search") {
    if (job.dataUrl) {
      await detectAndSearchImage(job.dataUrl, { autoSearchAllSingle: true, fallbackDirect: true });
      return;
    }
    if (job.imageUrl) {
      showBanner("Downloading image from page…");
      try {
        const res = await fetch(job.imageUrl);
        if (!res.ok) throw new Error("Protected image URL");
        const blob = await res.blob();
        const url = await fileToDataUrl(blob);
        await detectAndSearchImage(url, { autoSearchAllSingle: true, fallbackDirect: true });
        return;
      } catch {
        showBanner("This site blocks direct image download — use Screenshot Area (⌥⇧F) to drag around the face!", "warn");
      }
    }
  }
}

// Wire controls
elBtnRegion.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "FSAI_TRIGGER_REGION" });
});

elBtnScanScreen.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "FSAI_TRIGGER_SCAN_SCREEN" });
});

elBtnSearchAllCast.addEventListener("click", async () => {
  for (let i = 0; i < currentCast.length; i += 1) {
    if (!currentCast[i].identity) {
      activeCastIdx = i;
      renderCastStrip();
      await runIdentifyOnFace(i);
    }
  }
});

elBtnClearHistory.addEventListener("click", async () => {
  historyItems = [];
  renderHistory();
  await chrome.storage.local.remove(HISTORY_KEY);
});

elFileInput.addEventListener("change", async () => {
  const file = elFileInput.files?.[0];
  elFileInput.value = "";
  if (!file) return;
  const dataUrl = await fileToDataUrl(file);
  await detectAndSearchImage(dataUrl, { autoSearchAllSingle: true, fallbackDirect: true });
});

elDropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  elDropzone.classList.add("dragover");
});
elDropzone.addEventListener("dragleave", () => {
  elDropzone.classList.remove("dragover");
});
elDropzone.addEventListener("drop", async (e) => {
  e.preventDefault();
  elDropzone.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  const dataUrl = await fileToDataUrl(file);
  await detectAndSearchImage(dataUrl, { autoSearchAllSingle: true, fallbackDirect: true });
});

window.addEventListener("paste", async (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const imgItem = items.find((it) => it.type.startsWith("image/"));
  if (!imgItem) return;
  const file = imgItem.getAsFile();
  if (!file) return;
  const dataUrl = await fileToDataUrl(file);
  await detectAndSearchImage(dataUrl, { autoSearchAllSingle: true, fallbackDirect: true });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "FSAI_JOB" && msg.job) {
    void handleJob(msg.job);
  }
});

// Boot
void (async () => {
  await Promise.all([checkAccountSession(), loadHistory()]);
  try {
    const stored = await chrome.storage.session.get(PENDING_JOB_KEY);
    const pending = stored[PENDING_JOB_KEY];
    if (pending && Date.now() - (pending.createdAt || 0) < 30000) {
      await chrome.storage.session.remove(PENDING_JOB_KEY);
      await handleJob(pending);
    }
  } catch {
    // ignore
  }
})();

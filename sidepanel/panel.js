const ATTR = globalThis.FSAI_ATTR;
const API_BASE = ATTR.API_BASE;
const PENDING_JOB_KEY = "fsai_pending_job";
const HISTORY_KEY = "fsai_history_v1";
const TIPS_DISMISSED_KEY = "fsai_tips_dismissed_v1";

const elPassPill = document.getElementById("pass-pill");
const elAccountPill = document.getElementById("account-pill");
const elBtnRegion = document.getElementById("btn-region");
const elBtnScanScreen = document.getElementById("btn-scan-screen");
const elDropzone = document.getElementById("dropzone");
const elFileInput = document.getElementById("file-input");
const elOnboardingTips = document.getElementById("onboarding-tips");
const elBtnDismissTips = document.getElementById("btn-dismiss-tips");
const elBanner = document.getElementById("status-banner");
const elCastSection = document.getElementById("cast-section");
const elCastLabel = document.getElementById("cast-label");
const elCastStrip = document.getElementById("cast-strip");
const elBtnSearchAllCast = document.getElementById("btn-search-all-cast");
const elResultSection = document.getElementById("result-section");
const elHistorySection = document.getElementById("history-section");
const elHistoryList = document.getElementById("history-list");
const elBtnClearHistory = document.getElementById("btn-clear-history");
const elBtnFooterRefer = document.getElementById("btn-footer-refer");

let currentCast = [];
let activeCastIdx = 0;
let historyItems = [];
let lastProcessedJobId = null;
let accessToken = null;
let userProfile = null;
let lastSessionCheckAt = 0;
let activeSearchController = null;
let tipsDismissed = false;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getPersonalRefCode() {
  return userProfile?.referral_code || null;
}

function showBanner(text, kind = "info") {
  if (!text) {
    elBanner.classList.add("hidden");
    return;
  }
  elBanner.textContent = text;
  elBanner.className = `banner ${kind === "error" ? "error" : kind === "warn" ? "warn" : ""}`;
}

function updateTipsVisibility() {
  if (!elOnboardingTips) return;
  const hasVisibleResult = elResultSection && !elResultSection.classList.contains("hidden");
  const shouldHide = tipsDismissed || historyItems.length > 0 || currentCast.length > 0 || hasVisibleResult;
  elOnboardingTips.classList.toggle("hidden", shouldHide);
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

async function compressThumbnail(dataUrl, maxDim = 128) {
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = dataUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(24, Math.round((img.naturalWidth || maxDim) * scale));
    const h = Math.max(24, Math.round((img.naturalHeight || maxDim) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.78);
  } catch {
    return dataUrl;
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

function refreshStaticLinks() {
  const refCode = getPersonalRefCode();
  const linkMap = [
    ["pass-pill", ATTR.buildPricingUrl({ refCode, medium: "topbar_pass" })],
    ["link-footer-creators", ATTR.buildCreatorsUrl({ refCode, medium: "footer_creators" })],
    ["link-footer-live", ATTR.buildWebUrl("/live", { refCode, medium: "footer" })],
    ["link-footer-video", ATTR.buildWebUrl("/video-scan", { refCode, medium: "footer" })],
    ["link-footer-pricing", ATTR.buildPricingUrl({ refCode, medium: "footer" })],
    ["link-footer-privacy", ATTR.buildWebUrl("/privacy", { refCode, medium: "footer" })],
  ];
  for (const [id, href] of linkMap) {
    const el = document.getElementById(id);
    if (el) el.href = href;
  }
}

function renderAccountHeader() {
  const refCode = getPersonalRefCode();
  if (!userProfile) {
    elAccountPill.textContent = "Sign in";
    elAccountPill.href = ATTR.buildLoginUrl({ medium: "topbar_login" });
    elAccountPill.className = "account-pill";
    if (elPassPill) elPassPill.classList.remove("hidden");
    refreshStaticLinks();
    return;
  }

  const { totalCredits, isPremium } = ATTR.normalizeCredits(userProfile);
  if (totalCredits === 0) {
    elAccountPill.textContent = "0 cr · Top up";
    elAccountPill.href = ATTR.buildPricingUrl({ refCode, medium: "topbar_low_credits" });
    elAccountPill.className = "account-pill low-credits";
    if (elPassPill) elPassPill.classList.remove("hidden");
  } else {
    const label =
      totalCredits != null
        ? `${totalCredits} cr`
        : userProfile.email
          ? userProfile.email.split("@")[0]
          : "Account";
    elAccountPill.textContent = label;
    elAccountPill.href = ATTR.buildDashboardUrl({ refCode, medium: "topbar_account" });
    elAccountPill.className = "account-pill signed-in";
    if (elPassPill) {
      elPassPill.classList.toggle("hidden", isPremium && (totalCredits ?? 0) > 2);
    }
  }
  refreshStaticLinks();
}

async function refreshAccessToken() {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh-token`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Auth-Session": "cookie",
      },
      body: "{}",
    });
    if (!res.ok) {
      accessToken = null;
      return null;
    }
    const data = await res.json().catch(() => ({}));
    accessToken = typeof data?.access_token === "string" && data.access_token ? data.access_token : null;
    return accessToken;
  } catch {
    return null;
  }
}

function buildAuthHeaders(extra = {}) {
  const headers = { ...extra };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

async function checkAccountSession({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastSessionCheckAt < 4000) return;
  lastSessionCheckAt = now;

  try {
    const tok = await refreshAccessToken();
    if (!tok) {
      userProfile = null;
      renderAccountHeader();
      return;
    }
    const res = await fetch(`${API_BASE}/users/profile`, {
      method: "GET",
      credentials: "include",
      headers: buildAuthHeaders({ Accept: "application/json", "X-Auth-Session": "cookie" }),
    });
    if (!res.ok) {
      if (res.status === 401) {
        accessToken = null;
        userProfile = null;
      }
      renderAccountHeader();
      return;
    }
    const data = await res.json().catch(() => null);
    userProfile = data?.user || data || null;
    renderAccountHeader();
  } catch {
    renderAccountHeader();
  }
}

async function loadLocalState() {
  try {
    const stored = await chrome.storage.local.get([HISTORY_KEY, TIPS_DISMISSED_KEY]);
    historyItems = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
    tipsDismissed = Boolean(stored[TIPS_DISMISSED_KEY]);
    renderHistory();
    updateTipsVisibility();
  } catch {
    historyItems = [];
  }
}

async function saveToHistory(entry) {
  const thumb = await compressThumbnail(entry.cropDataUrl, 128);
  const compactEntry = { ...entry, cropDataUrl: thumb };
  historyItems = [compactEntry, ...historyItems.filter((h) => h.id !== compactEntry.id)].slice(0, 12);
  renderHistory();
  updateTipsVisibility();
  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: historyItems });
  } catch {
    // Storage quota guard: keep only the newest 6 if needed.
    try {
      await chrome.storage.local.set({ [HISTORY_KEY]: historyItems.slice(0, 6) });
    } catch {
      // ignore
    }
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
    updateTipsVisibility();
    return;
  }
  elCastSection.classList.remove("hidden");
  updateTipsVisibility();
  elCastLabel.textContent = `Detected Faces (${currentCast.length})`;
  elBtnSearchAllCast.classList.toggle("hidden", currentCast.length <= 1);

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

async function handleReferAction(buttonEl, medium) {
  const personalRef = getPersonalRefCode();
  const referUrl = ATTR.buildReferUrl({ refCode: personalRef, medium });
  if (personalRef) {
    const copied = await copyText(referUrl);
    if (copied && buttonEl) {
      const prev = buttonEl.textContent;
      buttonEl.textContent = "Referral Link Copied ✓";
      window.setTimeout(() => {
        buttonEl.textContent = prev;
      }, 2200);
      return;
    }
  }
  window.open(referUrl, "_blank", "noopener,noreferrer");
}

function renderPaywallCard(cropDataUrl, identity) {
  const refCode = getPersonalRefCode();
  const unlockUrl = identity?.share_id
    ? ATTR.buildShareResultUrl(identity.share_id, { refCode, medium: "paywall_unlock" })
    : ATTR.buildPricingUrl({ refCode, medium: "paywall_pass" });
  const plansUrl = ATTR.buildPricingUrl({ refCode, medium: "paywall_plans" });
  const creatorsUrl = ATTR.buildCreatorsUrl({ refCode, medium: "paywall_creators" });
  const referLabel = refCode ? "Copy Referral Link" : "Refer · Free Searches ↗";

  elResultSection.innerHTML = `
    <article class="dossier-card">
      <div class="dossier-head">
        <img src="${esc(cropDataUrl)}" alt="Face crop" class="query-face" />
        <div class="dossier-meta">
          <h2 class="person-name">Free Searches Used</h2>
          <p class="headline">${esc(
            identity?.message ||
              "Unlock full multi-engine deep search right away (no login required), or earn free searches by inviting a friend.",
          )}</p>
        </div>
      </div>

      <div class="bridge-box">
        <a href="${esc(unlockUrl)}" target="_blank" rel="noopener noreferrer" class="cta-link cta-upgrade">
          Unlock Deep Search · $5 Once ↗
        </a>
        <p class="bridge-sub">No account or subscription required · $5 credited toward month 1</p>
      </div>

      <div class="cta-row">
        <a href="${esc(plansUrl)}" target="_blank" rel="noopener noreferrer" class="cta-link cta-secondary">
          View Unlimited Plans ↗
        </a>
      </div>

      <div class="fork-divider">or earn free access</div>

      <div class="fork-grid">
        <button type="button" id="btn-paywall-refer" class="fork-btn">${esc(referLabel)}</button>
        <a href="${esc(creatorsUrl)}" target="_blank" rel="noopener noreferrer" class="fork-btn">
          25% Creator Track ↗
        </a>
      </div>
    </article>
  `;

  const referBtn = document.getElementById("btn-paywall-refer");
  if (referBtn) {
    referBtn.addEventListener("click", () => void handleReferAction(referBtn, "paywall_fork"));
  }
}

function renderIdentityCard(cropDataUrl, identity, isStreaming = false) {
  elResultSection.classList.remove("hidden");
  updateTipsVisibility();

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
    renderPaywallCard(cropDataUrl, identity);
    return;
  }

  const refCode = getPersonalRefCode();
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

  const fullReportUrl = ATTR.buildFullReportUrl(identity.share_id, {
    refCode,
    medium: "sidepanel_report",
  });
  const unlockUrl = identity.share_id
    ? ATTR.buildShareResultUrl(identity.share_id, { refCode, medium: "sidepanel_unlock" })
    : ATTR.buildPricingUrl({ refCode, medium: "sidepanel_unlock" });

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
          <p class="basis">${matchCount} match${matchCount === 1 ? "" : "es"}${isLocked ? " · Free preview" : ""}</p>
        </div>
      </div>

      ${
        isLocked && !isStreaming
          ? `<div class="bridge-box">
              <p class="bridge-copy">
                Free preview hides direct source URLs &amp; skips Pro Deep Search engines. Unlock every link instantly with zero signup.
              </p>
              <a href="${esc(unlockUrl)}" target="_blank" rel="noopener noreferrer" class="cta-link cta-upgrade">
                Unlock All Links · $5 Once ↗
              </a>
              <p class="bridge-sub">No subscription · $5 credited toward month 1 if you upgrade</p>
            </div>`
          : ""
      }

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
                  <a class="photo-tile" href="${esc(p.source_url || (isLocked ? unlockUrl : fullReportUrl))}" target="_blank" rel="noopener noreferrer">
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
                  <a class="profile-pill" href="${esc(pr.url || fullReportUrl)}" target="_blank" rel="noopener noreferrer">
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
                  <a class="source-item" href="${esc(s.url || fullReportUrl)}" target="_blank" rel="noopener noreferrer">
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
        <a href="${esc(fullReportUrl)}" target="_blank" rel="noopener noreferrer" class="cta-link">
          Open Full Report ↗
        </a>
        <button type="button" id="btn-share-dossier" class="cta-btn cta-secondary">
          Share Report
        </button>
      </div>
    </article>
  `;

  const shareBtn = document.getElementById("btn-share-dossier");
  if (shareBtn) {
    shareBtn.addEventListener("click", async () => {
      const snippet = ATTR.buildShareSnippet(identity, { refCode });
      const copied = await copyText(snippet.text);
      if (copied) {
        shareBtn.textContent = "Copied Link ✓";
        window.setTimeout(() => {
          shareBtn.textContent = "Share Report";
        }, 2000);
      } else {
        window.open(snippet.url, "_blank", "noopener,noreferrer");
      }
    });
  }
}

async function fetchWithAutoRefresh(url, makeInit) {
  let res = await fetch(url, makeInit());
  if (res.status === 401 && accessToken) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      res = await fetch(url, makeInit());
    }
  }
  return res;
}

async function runIdentifyOnFace(castIdx) {
  const face = currentCast[castIdx];
  if (!face || face.loading) return;

  if (activeSearchController) {
    try {
      activeSearchController.abort();
    } catch {
      // ignore
    }
  }
  const controller = new AbortController();
  activeSearchController = controller;

  face.loading = true;
  if (castIdx === activeCastIdx) {
    renderIdentityCard(face.cropDataUrl, face.identity, true);
  }
  showBanner("Searching face & scraping top web sources…");

  const sessionId = `ext_${Date.now().toString(36)}`;
  const personKey = face.personKey || `f${castIdx + 1}`;
  const blob = dataUrlToBlob(face.cropDataUrl);

  const makeInit = () => {
    const fd = new FormData();
    fd.append("file", blob, "face.jpg");
    fd.append("session_id", sessionId);
    fd.append("person_key", personKey);
    return {
      method: "POST",
      credentials: "include",
      headers: buildAuthHeaders({ Accept: "application/x-ndjson, application/json" }),
      body: fd,
      signal: controller.signal,
    };
  };

  try {
    const res = await fetchWithAutoRefresh(`${API_BASE}/search/live-identify/stream`, makeInit);

    if (res.status === 402 || res.status === 429) {
      const errBody = await res.json().catch(() => ({}));
      const paywallPayload = {
        status: "paywall_required",
        message:
          errBody?.detail ||
          errBody?.message ||
          "Daily free search limit reached. Unlock deep search for $5 once or refer a friend for free searches.",
      };
      face.identity = paywallPayload;
      if (castIdx === activeCastIdx) {
        renderIdentityCard(face.cropDataUrl, paywallPayload, false);
      }
      showBanner("");
      return;
    }

    if (res.status === 451) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.message || "Face search is not available in your region.");
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.detail || errBody?.message || `Search failed (HTTP ${res.status})`);
    }

    let latest = null;
    const processLine = (rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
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
    };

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
          processLine(line);
        }
      }
      buf += decoder.decode();
      if (buf.trim()) {
        processLine(buf);
      }
    } else {
      const fallbackJson = await res.json().catch(() => null);
      if (fallbackJson) {
        latest = fallbackJson;
        face.identity = latest;
      }
    }

    if (latest) {
      if (typeof latest.credits_remaining === "number") {
        if (userProfile) {
          userProfile.credits = latest.credits_remaining;
          userProfile.premium_remaining_credits = latest.credits_remaining;
          userProfile.free_credits = 0;
          renderAccountHeader();
        } else {
          elAccountPill.textContent = `${latest.credits_remaining} cr`;
          elAccountPill.className =
            latest.credits_remaining === 0 ? "account-pill low-credits" : "account-pill signed-in";
        }
      }
      if (latest.status !== "paywall_required") {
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
    }
    showBanner("");
  } catch (err) {
    if (err?.name === "AbortError") return;
    showBanner(err?.message || "Face search failed. Please try again.", "error");
  } finally {
    face.loading = false;
    if (activeSearchController === controller) {
      activeSearchController = null;
    }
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
  const blob = dataUrlToBlob(dataUrl);
  const makeInit = () => {
    const fd = new FormData();
    fd.append("file", blob, "capture.jpg");
    fd.append("session_id", sessionId);
    return {
      method: "POST",
      credentials: "include",
      headers: buildAuthHeaders({ Accept: "application/json" }),
      body: fd,
    };
  };

  try {
    const res = await fetchWithAutoRefresh(`${API_BASE}/search/live-detect`, makeInit);

    if (res.status === 451) {
      const errBody = await res.json().catch(() => ({}));
      showBanner(errBody?.message || "Face search is not available in your region.", "error");
      return;
    }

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
  chrome.runtime.sendMessage({ type: "FSAI_CLEAR_BADGE" }).catch(() => {});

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
  chrome.runtime.sendMessage({ type: "FSAI_TRIGGER_REGION" }).catch(() => {
    showBanner("Switch to a webpage tab and try Screenshot Area again.", "warn");
  });
});

elBtnScanScreen.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "FSAI_TRIGGER_SCAN_SCREEN" }).catch(() => {
    showBanner("Switch to a webpage tab and try Scan All Faces again.", "warn");
  });
});

elBtnSearchAllCast.addEventListener("click", async () => {
  for (let i = 0; i < currentCast.length; i += 1) {
    if (!currentCast[i].identity) {
      activeCastIdx = i;
      renderCastStrip();
      await runIdentifyOnFace(i);
      if (currentCast[i].identity?.status === "paywall_required") break;
    }
  }
});

elBtnClearHistory.addEventListener("click", async () => {
  historyItems = [];
  renderHistory();
  updateTipsVisibility();
  await chrome.storage.local.remove(HISTORY_KEY);
});

if (elBtnDismissTips) {
  elBtnDismissTips.addEventListener("click", async () => {
    tipsDismissed = true;
    updateTipsVisibility();
    try {
      await chrome.storage.local.set({ [TIPS_DISMISSED_KEY]: true });
    } catch {
      // ignore
    }
  });
}

if (elBtnFooterRefer) {
  elBtnFooterRefer.addEventListener("click", () => void handleReferAction(elBtnFooterRefer, "footer_refer"));
}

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

window.addEventListener("focus", () => {
  void checkAccountSession();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    void checkAccountSession();
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "FSAI_JOB" && msg.job) {
    void handleJob(msg.job);
  }
});

// Boot
void (async () => {
  chrome.runtime.sendMessage({ type: "FSAI_CLEAR_BADGE" }).catch(() => {});
  await Promise.all([checkAccountSession({ force: true }), loadLocalState()]);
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

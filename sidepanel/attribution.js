(() => {
  const WEB_ORIGIN = "https://www.facesearchai.com";
  const API_BASE = `${WEB_ORIGIN}/api/v1`;
  const CHANNEL_REF = "chrome_ext";
  const UTM_SOURCE = "chrome_extension";
  const UTM_CAMPAIGN = "v1_1_0";

  function sanitizeRef(raw) {
    const cleaned = String(raw ?? "").trim().match(/^[A-Za-z0-9_-]+/)?.[0] || "";
    return cleaned || CHANNEL_REF;
  }

  function buildWebUrl(path, { medium = "sidepanel", refCode = null, extraParams = null, hash = "" } = {}) {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(normalizedPath, WEB_ORIGIN);
    url.searchParams.set("ref", sanitizeRef(refCode));
    url.searchParams.set("utm_source", UTM_SOURCE);
    url.searchParams.set("utm_medium", medium);
    url.searchParams.set("utm_campaign", UTM_CAMPAIGN);
    if (extraParams && typeof extraParams === "object") {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v !== undefined && v !== null && String(v).length > 0) {
          url.searchParams.set(k, String(v));
        }
      }
    }
    if (hash) {
      url.hash = hash.startsWith("#") ? hash : `#${hash}`;
    }
    return url.toString();
  }

  function buildShareResultUrl(shareId, { refCode = null, medium = "sidepanel_unlock" } = {}) {
    if (!shareId) {
      return buildWebUrl("/pricing", { refCode, medium });
    }
    return buildWebUrl(`/results/share/${encodeURIComponent(String(shareId).trim())}`, {
      refCode,
      medium,
    });
  }

  function buildFullReportUrl(shareId, { refCode = null, medium = "sidepanel_report" } = {}) {
    if (!shareId) {
      return buildWebUrl("/search", { refCode, medium });
    }
    return buildWebUrl(`/search/results/${encodeURIComponent(String(shareId).trim())}`, {
      refCode,
      medium,
    });
  }

  function buildPricingUrl({ refCode = null, medium = "sidepanel_upgrade", checkoutPlan = null } = {}) {
    return buildWebUrl("/pricing", {
      refCode,
      medium,
      extraParams: checkoutPlan ? { checkout: checkoutPlan } : null,
    });
  }

  function buildReferUrl({ refCode = null, medium = "sidepanel_referral" } = {}) {
    const personal = String(refCode ?? "").trim().match(/^[A-Za-z0-9_-]+/)?.[0] || "";
    if (personal) {
      return buildWebUrl("/", { refCode: personal, medium: "friend_referral" });
    }
    return buildWebUrl("/refer", { refCode: CHANNEL_REF, medium });
  }

  function buildCreatorsUrl({ refCode = null, medium = "sidepanel_creators" } = {}) {
    return buildWebUrl("/creators", { refCode, medium });
  }

  function buildDashboardUrl({ refCode = null, medium = "sidepanel_account" } = {}) {
    return buildWebUrl("/dashboard", { refCode, medium });
  }

  function buildLoginUrl({ refCode = null, medium = "sidepanel_login" } = {}) {
    return buildWebUrl("/login", {
      refCode,
      medium,
      extraParams: { returnUrl: "/dashboard" },
    });
  }

  function buildShareSnippet(identity, { refCode = null } = {}) {
    const d = identity?.dossier || {};
    const bestName = d.full_name || identity?.likely_name || null;
    const prob = d.name_probability ?? identity?.name_probability;
    const headline = d.headline || identity?.role_or_category || "";
    const matchCount = identity?.match_count ?? (Array.isArray(identity?.top_photos) ? identity.top_photos.length : 0);
    const shareUrl = identity?.share_id
      ? buildShareResultUrl(identity.share_id, { refCode, medium: "share_dossier" })
      : buildWebUrl("/search", { refCode, medium: "share_dossier" });

    const lines = [];
    if (bestName) {
      const pct = typeof prob === "number" ? ` (${Math.round(prob)}% match)` : "";
      lines.push(`FaceSearchAI Match: ${bestName}${pct}`);
      if (headline) lines.push(headline);
    } else if (matchCount > 0) {
      lines.push(`FaceSearchAI found ${matchCount} public web match${matchCount === 1 ? "" : "es"}`);
    } else {
      lines.push("FaceSearchAI Reverse Face Search Report");
    }
    lines.push(`Full report & sources: ${shareUrl}`);
    return { text: lines.join("\n"), url: shareUrl };
  }

  function normalizeCredits(profile) {
    if (!profile || typeof profile !== "object") {
      return { totalCredits: null, paidCredits: 0, freeCredits: 0, isPremium: false };
    }
    const rawPaid =
      typeof profile.premium_remaining_credits === "number"
        ? profile.premium_remaining_credits
        : typeof profile.credits === "number"
          ? profile.credits
          : null;
    const rawFree = typeof profile.free_credits === "number" ? profile.free_credits : 0;
    const isPremium = Boolean(profile.subscription?.premium_status ?? profile.premium_status);
    if (rawPaid === null && typeof profile.free_credits !== "number") {
      return { totalCredits: null, paidCredits: 0, freeCredits: 0, isPremium };
    }
    const paid = Math.max(0, Number(rawPaid || 0));
    const free = Math.max(0, Number(rawFree || 0));
    return {
      totalCredits: paid + free,
      paidCredits: paid,
      freeCredits: free,
      isPremium,
    };
  }

  const exported = {
    WEB_ORIGIN,
    API_BASE,
    CHANNEL_REF,
    UTM_SOURCE,
    UTM_CAMPAIGN,
    sanitizeRef,
    buildWebUrl,
    buildShareResultUrl,
    buildFullReportUrl,
    buildPricingUrl,
    buildReferUrl,
    buildCreatorsUrl,
    buildDashboardUrl,
    buildLoginUrl,
    buildShareSnippet,
    normalizeCredits,
  };

  if (typeof globalThis !== "undefined") {
    globalThis.FSAI_ATTR = exported;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})();

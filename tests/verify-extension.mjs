import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "..");

// 1. Validate manifest.json structure & least-privilege MV3 settings
const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
assert.equal(manifest.manifest_version, 3, "manifest_version must be 3");
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "version must be semver");
assert.ok(manifest.minimum_chrome_version, "minimum_chrome_version required for sidePanel.open");
assert.equal(manifest.background?.service_worker, "background.js");
assert.equal(manifest.side_panel?.default_path, "sidepanel/index.html");
assert.ok(!manifest.permissions.includes("<all_urls>"), "must not request <all_urls>");
assert.ok(
  manifest.host_permissions.includes("https://www.facesearchai.com/*"),
  "must include facesearchai.com host permission",
);
assert.ok(
  !manifest.host_permissions.some((h) => h.includes("localhost") || h.includes("127.0.0.1")),
  "no localhost host_permissions allowed",
);

// 2. Verify all referenced files & icons exist
const requiredFiles = [
  manifest.background.service_worker,
  manifest.side_panel.default_path,
  "content/crop-overlay.js",
  "content/crop-overlay.css",
  "sidepanel/attribution.js",
  "sidepanel/panel.js",
  "sidepanel/panel.css",
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
];
for (const rel of requiredFiles) {
  assert.ok(existsSync(resolve(root, rel)), `Missing file: ${rel}`);
}

// 3. Syntax check every JavaScript file via `node --check`
const jsFiles = [
  "background.js",
  "content/crop-overlay.js",
  "sidepanel/attribution.js",
  "sidepanel/panel.js",
];
for (const rel of jsFiles) {
  execFileSync(process.execPath, ["--check", resolve(root, rel)]);
}

// 4. Verify zero dead routes or hardcoded secrets across extension source
const sourceText = [
  "background.js",
  "content/crop-overlay.js",
  "sidepanel/index.html",
  "sidepanel/attribution.js",
  "sidepanel/panel.js",
]
  .map((rel) => readFileSync(resolve(root, rel), "utf8"))
  .join("\n");

assert.ok(!sourceText.includes("/api/v1/user/profile"), "Dead /api/v1/user/profile endpoint found");
assert.ok(!sourceText.includes("facesearchai.com/account"), "Dead /account route found");
assert.ok(!/sk_live_|rk_live_|afsg_[a-zA-Z0-9]{10,}/.test(sourceText), "No hardcoded secrets/tokens allowed");
assert.ok(sourceText.includes("/users/profile"), "Must use real /api/v1/users/profile endpoint");
assert.ok(sourceText.includes("/auth/refresh-token"), "Must refresh Bearer token via /auth/refresh-token");

// 5. Unit-test attribution, App2Web zero-login URLs & WIN-002 / WIN-007 helpers
const attr = require(resolve(root, "sidepanel/attribution.js"));
assert.equal(attr.API_BASE, "https://www.facesearchai.com/api/v1");

const unlockUrl = new URL(attr.buildShareResultUrl("abc_123", { refCode: null, medium: "sidepanel_unlock" }));
assert.equal(unlockUrl.origin, "https://www.facesearchai.com");
assert.equal(unlockUrl.pathname, "/results/share/abc_123");
assert.equal(unlockUrl.searchParams.get("ref"), "chrome_ext");
assert.equal(unlockUrl.searchParams.get("utm_source"), "chrome_extension");
assert.equal(unlockUrl.searchParams.get("utm_medium"), "sidepanel_unlock");

const personalRefer = new URL(attr.buildReferUrl({ refCode: "JACK42" }));
assert.equal(personalRefer.pathname, "/");
assert.equal(personalRefer.searchParams.get("ref"), "JACK42");
assert.equal(personalRefer.searchParams.get("utm_medium"), "friend_referral");

const guestRefer = new URL(attr.buildReferUrl({ refCode: null }));
assert.equal(guestRefer.pathname, "/refer");
assert.equal(guestRefer.searchParams.get("ref"), "chrome_ext");

const pricing = new URL(attr.buildPricingUrl({ refCode: "JACK42", medium: "paywall_pass" }));
assert.equal(pricing.pathname, "/pricing");
assert.equal(pricing.searchParams.get("ref"), "JACK42");

const snippet = attr.buildShareSnippet(
  {
    share_id: "shr_99",
    match_count: 14,
    dossier: { full_name: "Ada Lovelace", name_probability: 96.4, headline: "Mathematician" },
  },
  { refCode: "ADA7" },
);
assert.ok(snippet.text.includes("Ada Lovelace (96% match)"));
assert.ok(snippet.url.includes("/results/share/shr_99"));
assert.ok(snippet.url.includes("ref=ADA7"));

const credits = attr.normalizeCredits({
  credits: 12,
  premium_remaining_credits: 10,
  free_credits: 2,
  subscription: { premium_status: true },
});
assert.deepEqual(credits, { totalCredits: 12, paidCredits: 10, freeCredits: 2, isPremium: true });

console.log("ALL CHROME EXTENSION VERIFICATION CHECKS PASSED (manifest, syntax, routes, attribution, credits)");

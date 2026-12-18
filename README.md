# FaceSearchAI Chrome Extension (Manifest V3)

Right-click any image, drag-screenshot any webpage or paused video frame (`Alt+Shift+F`), or scan every face visible on screen (`Alt+Shift+S`) to run instant reverse face search & AI dossier synthesis in the Chrome Side Panel — with zero signup required.

## Highlights (`v1.1.0`)
- **Zero-Login Instant Value**: Works immediately in preview mode with 1-click App2Web unlock (`$5` One-Time Pro Deep Search Pass, no subscription) on `facesearchai.com`.
- **Automatic Account Sync**: Automatically exchanges your signed-in `www.facesearchai.com` session cookie (`/api/v1/auth/refresh-token` → `/api/v1/users/profile`) so paid credits and personal `?ref=` referral codes stay in sync.
- **Built-In Viral Loops**: 1-click branded shareable dossier links (`WIN-002`) and two-way out-of-credits fork (`$5` pass / plans OR refer a friend for free searches / 25% Creator Track — `WIN-007`).
- **Least-Privilege MV3**: Uses `activeTab`, `contextMenus`, `sidePanel`, `scripting`, and `storage` with zero `<all_urls>` host access.

## Install Locally (Load Unpacked)
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select this folder.

## Verify & Package for Chrome Web Store
```bash
npm run build
```
This runs `tests/verify-extension.mjs` and creates `facesearchai-chrome-extension-v1.1.0.zip` ready for Chrome Web Store Developer Dashboard upload.

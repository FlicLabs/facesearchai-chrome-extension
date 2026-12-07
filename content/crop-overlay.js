(() => {
  if (window.__FSAI_CROP_INSTALLED__) return;
  window.__FSAI_CROP_INSTALLED__ = true;

  let activeCleanup = null;

  function launchOverlay(screenshotDataUrl) {
    if (activeCleanup) activeCleanup();

    const root = document.createElement("div");
    root.id = "fsai-crop-root";

    const banner = document.createElement("div");
    banner.id = "fsai-crop-banner";
    banner.innerHTML =
      '<span class="fsai-dot"></span><span>Drag around any face or video frame to search</span><kbd>ESC</kbd>';

    const box = document.createElement("div");
    box.id = "fsai-crop-box";

    const dims = document.createElement("div");
    dims.id = "fsai-crop-dims";
    box.appendChild(dims);

    root.appendChild(banner);
    root.appendChild(box);
    document.documentElement.appendChild(root);

    let startX = 0;
    let startY = 0;
    let curX = 0;
    let curY = 0;
    let dragging = false;

    const cleanup = () => {
      window.removeEventListener("keydown", onKeyDown, true);
      root.remove();
      activeCleanup = null;
    };
    activeCleanup = cleanup;

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cleanup();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);

    const updateBox = () => {
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      box.style.display = "block";
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      dims.textContent = `${Math.round(width)} × ${Math.round(height)} px`;
    };

    root.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      curX = startX;
      curY = startY;
      updateBox();
    });

    root.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      curX = e.clientX;
      curY = e.clientY;
      updateBox();
    });

    root.addEventListener("mouseup", async (e) => {
      if (!dragging) return;
      dragging = false;
      curX = e.clientX;
      curY = e.clientY;

      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      cleanup();

      if (width < 18 || height < 18) return;

      try {
        const img = await new Promise((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = reject;
          i.src = screenshotDataUrl;
        });
        const scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
        const scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
        const sx = Math.max(0, Math.round(left * scaleX));
        const sy = Math.max(0, Math.round(top * scaleY));
        const sw = Math.min(img.naturalWidth - sx, Math.round(width * scaleX));
        const sh = Math.min(img.naturalHeight - sy, Math.round(height * scaleY));
        if (sw < 16 || sh < 16) return;

        const maxSide = 1440;
        const down = Math.min(1, maxSide / Math.max(sw, sh));
        const outW = Math.max(2, Math.round(sw * down));
        const outH = Math.max(2, Math.round(sh * down));
        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
        const croppedUrl = canvas.toDataURL("image/jpeg", 0.94);

        chrome.runtime.sendMessage({
          type: "FSAI_CROP_COMPLETE",
          dataUrl: croppedUrl,
        });
      } catch {
        // Fallback: send full screenshot
        chrome.runtime.sendMessage({
          type: "FSAI_CROP_COMPLETE",
          dataUrl: screenshotDataUrl,
        });
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "FSAI_START_CROP" && msg.screenshotDataUrl) {
      launchOverlay(msg.screenshotDataUrl);
    }
  });
})();

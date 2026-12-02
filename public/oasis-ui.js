(function () {
  const STORAGE_KEY = "oasis_ui_lang";

  function applyLang(lang) {
    const clean = lang === "hi" ? "hi" : "en";
    document.documentElement.setAttribute("data-lang", clean);
    document.documentElement.setAttribute("lang", clean);
    try {
      localStorage.setItem(STORAGE_KEY, clean);
    } catch (_) {}

    document.querySelectorAll("[data-set-lang]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.setLang === clean));
    });
  }

  function initLang() {
    let saved = "en";
    try {
      saved = localStorage.getItem(STORAGE_KEY) || "en";
    } catch (_) {}
    applyLang(saved);

    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-set-lang]");
      if (!btn) return;
      applyLang(btn.dataset.setLang);
    });
  }

  function showToast(message, tone) {
    const existing = document.querySelector(".so-toast");
    if (existing) existing.remove();

    const el = document.createElement("div");
    el.className = "so-toast" + (tone ? ` so-toast--${tone}` : "");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.textContent = message;
    document.body.appendChild(el);

    setTimeout(() => {
      el.remove();
    }, 2600);
  }

  function skeletonListHtml(count = 3) {
    const items = [];
    for (let i = 0; i < count; i += 1) {
      items.push(`
        <div class="so-skeleton-card" aria-hidden="true">
          <div class="so-skeleton-box so-skeleton-avatar"></div>
          <div class="so-skeleton-lines">
            <div class="so-skeleton-box so-skeleton-line"></div>
            <div class="so-skeleton-box so-skeleton-line so-skeleton-line--short"></div>
          </div>
        </div>
      `);
    }
    return `<div class="so-list">${items.join("")}</div>`;
  }

  function emptyStateHtml(titleEn, titleHi, descEn, descHi) {
    return `
      <div class="so-empty">
        <svg class="so-empty__svg" viewBox="0 0 72 72" fill="none" aria-hidden="true">
          <circle cx="36" cy="36" r="32" fill="#EFF6FF" stroke="#BFDBFE" stroke-width="2" />
          <path d="M20 34L36 21L52 34V49C52 50.1 51.1 51 50 51H22C20.9 51 20 50.1 20 49V34Z" fill="#FFFFFF" stroke="#1E3A8A" stroke-width="2.5" stroke-linejoin="round" />
          <path d="M31 51V39H41V51" stroke="#1E3A8A" stroke-width="2.5" stroke-linejoin="round" />
        </svg>
        <h3 class="so-empty__title">
          <span data-en>${titleEn}</span>
          <span data-hi>${titleHi}</span>
        </h3>
        ${(descEn || descHi) ? `
          <p class="so-empty__desc">
            <span data-en>${descEn || ""}</span>
            <span data-hi>${descHi || ""}</span>
          </p>
        ` : ""}
      </div>
    `;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initLang);
  } else {
    initLang();
  }

  window.OasisUI = {
    setLang: applyLang,
    getLang: () => document.documentElement.getAttribute("data-lang") || "en",
    showToast,
    skeletonListHtml,
    emptyStateHtml,
  };
})();

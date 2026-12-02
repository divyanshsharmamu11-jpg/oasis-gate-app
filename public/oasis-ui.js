(function () {
  const STORAGE_KEY = 'so_lang';

  function setLang(lang) {
    const clean = lang === 'hi' ? 'hi' : 'en';
    document.documentElement.setAttribute('data-lang', clean);
    document.documentElement.setAttribute('lang', clean);
    try { localStorage.setItem(STORAGE_KEY, clean); } catch {}
    document.querySelectorAll('[data-set-lang]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.setLang === clean));
    });
  }

  let toastTimer = null;
  function showToast(message, variant = 'default') {
    let wrap = document.querySelector('.so-toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'so-toast-wrap';
      wrap.setAttribute('aria-live', 'polite');
      wrap.innerHTML = '<div class="so-toast" role="status"></div>';
      document.body.appendChild(wrap);
    }
    const toast = wrap.querySelector('.so-toast');
    toast.className = 'so-toast' + (variant !== 'default' ? ` so-toast--${variant}` : '');
    toast.textContent = message;
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function openSheet(id) {
    const sheet = document.getElementById(id);
    const backdrop = document.querySelector(`[data-sheet-backdrop="${id}"]`);
    if (backdrop) backdrop.classList.add('is-open');
    if (sheet) sheet.classList.add('is-open');
  }

  function closeSheet(id) {
    const sheet = document.getElementById(id);
    const backdrop = document.querySelector(`[data-sheet-backdrop="${id}"]`);
    if (backdrop) backdrop.classList.remove('is-open');
    if (sheet) sheet.classList.remove('is-open');
  }

  document.addEventListener('click', (e) => {
    const langBtn = e.target.closest('[data-set-lang]');
    if (langBtn) setLang(langBtn.dataset.setLang);

    const openBtn = e.target.closest('[data-open-sheet]');
    if (openBtn) openSheet(openBtn.dataset.openSheet);

    const closeBtn = e.target.closest('[data-close-sheet]');
    if (closeBtn) closeSheet(closeBtn.dataset.closeSheet);
  });

  const saved = (() => { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } })();
  setLang(saved || 'en');

  window.OasisUI = { setLang, showToast, openSheet, closeSheet };
})();

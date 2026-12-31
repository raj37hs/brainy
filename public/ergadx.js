(function () {
  'use strict';
  const key = 'brainy.ergadx.analytics-consent';
  window.ergadxAnalyticsConsent = false;
  async function start() {
    try {
      const response = await fetch('/api/ergadx-config', { cache: 'no-store' });
      if (!response.ok) return;
      const config = await response.json();
      if (!config.enabled || config.sdkUrl !== 'https://ergadx-delivery.bronzylens8.chatgpt.site/sdk.js') return;
      const privacy = document.getElementById('ergadx-privacy');
      const button = document.getElementById('ergadx-consent');
      try { window.ergadxAnalyticsConsent = localStorage.getItem(key) === 'yes'; } catch {}
      const update = () => {
        button.textContent = window.ergadxAnalyticsConsent ? 'Disable ad analytics' : 'Allow ad analytics';
        button.setAttribute('aria-pressed', String(window.ergadxAnalyticsConsent));
      };
      button.addEventListener('click', () => {
        window.ergadxAnalyticsConsent = !window.ergadxAnalyticsConsent;
        try { localStorage.setItem(key, window.ergadxAnalyticsConsent ? 'yes' : 'no'); } catch {}
        update();
        document.dispatchEvent(new Event('ergadx:consent'));
      });
      update();
      privacy.hidden = false;
      const sdk = document.createElement('script');
      sdk.src = config.sdkUrl;
      sdk.async = true;
      sdk.referrerPolicy = 'no-referrer';
      sdk.dataset.publisherId = config.publisherId;
      sdk.dataset.installToken = config.installToken;
      document.head.appendChild(sdk);
    } catch { /* Integration failures must never interrupt trivia. */ }
  }
  start();
})();

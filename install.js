(() => {
  const buttons = document.querySelectorAll('[data-install-app]');
  const help = document.querySelector('#install-help');
  const standalone = window.matchMedia('(display-mode: standalone)');
  let installPrompt;

  function hideInstallButtons() {
    buttons.forEach(button => { button.hidden = true; });
  }

  if (standalone.matches || navigator.standalone === true) return;

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
    hideInstallButtons();
  });

  buttons.forEach(button => {
    button.hidden = false;
    button.addEventListener('click', async () => {
      if (!installPrompt) {
        help.showModal();
        return;
      }

      const prompt = installPrompt;
      installPrompt = undefined;
      try {
        const { outcome } = await prompt.prompt();
        if (outcome === 'accepted') hideInstallButtons();
      } catch {
        help.showModal();
      }
    });
  });
})();

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(error => {
    console.warn('Could not register the Car Booking service worker:', error);
  });
}

(() => {
  const button = document.getElementById("installApp");
  if (!button) return;

  let installPrompt = null;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches ||
    navigator.standalone === true;

  if (isStandalone) {
    button.hidden = true;
    return;
  }

  const dialog = document.createElement("dialog");
  dialog.className = "install-dialog";
  dialog.innerHTML = '<div class="install-dialog-content"><button type="button" class="install-close" aria-label="إغلاق">×</button><div class="install-mark">و</div><h2>أضف وصل إلى جهازك</h2><p class="install-help"></p><button type="button" class="primary install-confirm" hidden>تثبيت وصل</button></div>';
  document.body.appendChild(dialog);

  const help = dialog.querySelector(".install-help");
  const confirm = dialog.querySelector(".install-confirm");
  const close = () => dialog.close();
  dialog.querySelector(".install-close").addEventListener("click", close);
  dialog.addEventListener("click", event => {
    if (event.target === dialog) close();
  });

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    button.hidden = false;
    button.textContent = "＋ أضف وصل إلى جهازك";
  });

  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    button.hidden = true;
  });

  button.addEventListener("click", async () => {
    if (installPrompt) {
      const promptEvent = installPrompt;
      installPrompt = null;
      promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice && choice.outcome === "accepted") button.hidden = true;
      return;
    }

    if (isIOS) {
      help.innerHTML = '1. اضغط زر <b>المشاركة</b> <span aria-label="مشاركة">□↑</span> أسفل Safari.<br>2. اختر <b>إضافة إلى الشاشة الرئيسية</b>.<br>3. اضغط <b>إضافة</b>، وستظهر أيقونة وصل على جهازك.<br><small>إذا كنت تفتح وصل من داخل تطبيق آخر، افتح الرابط أولاً في Safari.</small>';
    } else {
      help.textContent = 'افتح قائمة المتصفح ⋮ ثم اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية» لإضافة وصل إلى جهازك.';
    }
    confirm.hidden = true;
    dialog.showModal();
  });
})();

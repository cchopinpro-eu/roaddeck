/* RoadDeck — anti-veille : Wake Lock API si disponible (HTTPS / localhost),
   sinon repli « NoSleep » : petite vidéo muette en boucle, lancée au premier toucher. */
'use strict';

const KeepAwake = (() => {
  // Vidéo H.264 noire 16x16, 6 s, piste audio silencieuse (générée avec ffmpeg, 2,6 Ko).
  // En data: URI car Safari iOS exige les requêtes par plages (Range) pour une vidéo servie en HTTP.
  const VIDEO = 'data:video/mp4;base64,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';
  const KEY = 'rd.keepAwake';
  const listeners = new Set();
  const st = {
    enabled: true,
    gesture: false,     // un geste utilisateur a-t-il eu lieu ?
    method: null,       // 'wakelock' | 'video' | null
    active: false,
    error: '',
  };
  try { st.enabled = localStorage.getItem(KEY) !== '0'; } catch {}

  let sentinel = null;
  let video = null;
  let busy = false;
  let wakeLockFailed = false;
  const hasWakeLock = 'wakeLock' in navigator && window.isSecureContext;

  function emit() { for (const f of listeners) { try { f({ ...st }); } catch {} } }

  function makeVideo() {
    if (video) return video;
    video = document.createElement('video');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('muted', '');
    video.setAttribute('loop', '');
    video.setAttribute('aria-hidden', 'true');
    video.setAttribute('title', 'RoadDeck – anti-veille');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    // Visible (Chrome Android ne garde l'écran allumé que pour une vidéo affichée), mais quasi invisible
    Object.assign(video.style, {
      position: 'fixed', right: '0', bottom: '0', width: '2px', height: '2px',
      opacity: '0.01', pointerEvents: 'none', zIndex: '50', background: '#000',
    });
    video.src = VIDEO;
    // Filet de sécurité : certains navigateurs s'arrêtent à la fin malgré loop
    video.addEventListener('timeupdate', () => { if (video.currentTime > 5.5) video.currentTime = 0.1; });
    video.addEventListener('pause', () => {
      if (st.method === 'video' && st.enabled && document.visibilityState === 'visible') {
        st.active = false; emit();
        setTimeout(() => { if (st.enabled && video && video.paused) startVideo(); }, 600);
      }
    });
    document.body.appendChild(video);
    return video;
  }

  async function startWakeLock() {
    if (sentinel) return true;
    try {
      sentinel = await navigator.wakeLock.request('screen');
      sentinel.addEventListener('release', () => {
        sentinel = null;
        if (st.method === 'wakelock') { st.active = false; emit(); }
      });
      st.method = 'wakelock'; st.active = true; st.error = '';
      return true;
    } catch (e) {
      st.error = (e && e.name) || 'erreur';
      wakeLockFailed = true;
      return false;
    }
  }

  async function startVideo() {
    const v = makeVideo();
    try {
      await v.play();
      st.method = 'video'; st.active = !v.paused; st.error = '';
      return st.active;
    } catch (e) {
      st.active = false;
      st.error = (e && e.name) || 'erreur';
      return false;
    }
  }

  async function acquire() {
    if (!st.enabled || busy || document.visibilityState !== 'visible') return;
    busy = true;
    try {
      let ok = false;
      if (hasWakeLock) ok = await startWakeLock();
      // Repli vidéo (contexte non sécurisé, ou Wake Lock refusé) : il faut un geste utilisateur
      if (!ok && st.gesture) ok = await startVideo();
      if (!ok && !st.gesture) st.active = false;
    } finally {
      busy = false;
      emit();
    }
  }

  function release() {
    if (sentinel) { try { sentinel.release(); } catch {} sentinel = null; }
    if (video) { try { video.pause(); } catch {} }
    st.active = false; st.method = null;
    emit();
  }

  function setEnabled(on) {
    st.enabled = !!on;
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch {}
    if (on) acquire(); else release();
    emit();
  }

  function onGesture() {
    const first = !st.gesture;
    st.gesture = true;
    if (!st.enabled) { if (first) emit(); return; }
    if (st.method === 'wakelock' && st.active) { if (first) emit(); return; }
    if (!hasWakeLock || wakeLockFailed) {
      // play() appelé directement dans le gestionnaire du geste (exigence iOS)
      if (!video || video.paused) startVideo().then(emit);
      else if (first) emit();
      return;
    }
    acquire();
  }

  // Le geste doit déclencher play() de façon synchrone dans le gestionnaire (règle iOS)
  for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) {
    document.addEventListener(ev, onGesture, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquire();
  });
  window.addEventListener('pageshow', () => acquire());
  // Wake Lock ne demande pas de geste : on tente tout de suite
  if (hasWakeLock) acquire();

  return {
    state: () => ({ ...st }),
    onChange(f) { listeners.add(f); f({ ...st }); },
    setEnabled,
    toggle() { setEnabled(!st.enabled); },
    supportsWakeLock: hasWakeLock,
  };
})();

// Keep the real, selectable label in place. Fast changes replace its text at the
// current point of the reveal, so scrolling many PDF pages never queues animations.
export function bindRhineReadouts(...elements) {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const readouts = new Map(elements.map(element => [element, {text:element.textContent, motion:null}]));
  const observer = new MutationObserver(records => {
    for (const {target} of records) {
      const state = readouts.get(target);
      const text = target.textContent;
      if (text === state.text) continue;
      state.text = text;
      if (!text || state.motion?.playState === 'running') continue;
      state.motion = target.animate([
        {translate:'0 .35em', clipPath:'inset(0 0 25% 0)', opacity:.7},
        {translate:'0 0', clipPath:'inset(0)', opacity:1},
      ], {duration:460, easing:'cubic-bezier(.16,1,.3,1)'});
    }
  });

  function sync() {
    observer.disconnect();
    const active = document.documentElement.dataset.theme === 'rhine' && !reduceMotion.matches;
    for (const [element, state] of readouts) {
      state.motion?.cancel();
      state.motion = null;
      state.text = element.textContent;
      if (active) observer.observe(element, {childList:true});
    }
  }
  document.addEventListener('quillmere-theme', sync);
  reduceMotion.addEventListener('change', sync);
  sync();
}

/*
  Puts the 3D configurator into the studio page.

  The frame is only built once the section is near the viewport: a 3D scene is a
  heavy first load and the studio page is often reached by scrolling. The poster
  over it is removed once the frame reports it has loaded, so a slow scene is
  never a blank grey box - and when the section asks for it, the poster is an
  opaque cover held a few seconds longer, because the viewer's own splash screen
  runs on inside the frame after its document has loaded.

  The embed itself is whatever URL the merchant pasted from iJewel's Embedding
  tab (ijewel3d.com/<instance>/files/<id>/embedded, or a drive URL with a tag and
  a scope). Nothing here is iJewel-specific beyond the permissions the viewer
  needs - any configurator handed to us as a URL renders the same way.

  It is a custom element rather than a <script> in the section so it re-arms every
  time the section re-renders in the theme editor.
*/
if (!customElements.get('ijewel-studio')) {
  customElements.define(
    'ijewel-studio',
    class IjewelStudio extends HTMLElement {
      connectedCallback() {
        if (this.built) return;

        this.src = this.dataset.src || '';
        if (!this.src) return;

        // Reopening a saved design. The record kept by assets/eden-design-store.js
        // holds the builder's state string, and feeding it back in as ?state=
        // rebuilds the identical 3D scene - the stone, the head, the metal, the
        // band, exactly as they were saved. The link in the saved-designs list
        // points at this page with that key on it, so the ring comes back here
        // rather than on iJewel's own domain.
        //
        // It is read here rather than in Liquid because Liquid cannot see a
        // query parameter at all, and because this is the one place the frame's
        // address is assembled.
        //
        // With no saved design in the address, the ring the shopper was last
        // working on comes back instead. Every change in the builder is written
        // down as it happens (see autosave below), so leaving the page, a
        // refresh or a dropped connection never costs them their choices - and
        // they never had to press "Save" for that to be true.
        this.draftKey = 'eden-ring-draft:' + this.src.split('?')[0];
        let state = '';
        try {
          state = new URL(window.location.href).searchParams.get('state') || '';
        } catch (error) {
          /* an address we cannot parse - fall through to the draft */
        }
        if (!state && this.dataset.resume !== 'false') state = this.readDraft();
        if (state) {
          this.src += (this.src.indexOf('?') === -1 ? '?' : '&') + 'state=' + encodeURIComponent(state);
        }

        if (this.dataset.lazy === 'false' || !('IntersectionObserver' in window)) {
          this.build();
          return;
        }

        this.observer = new IntersectionObserver(
          (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            this.observer.disconnect();
            this.build();
          },
          { rootMargin: '600px 0px' }
        );
        this.observer.observe(this);
      }

      disconnectedCallback() {
        this.observer?.disconnect();
        if (this.listen) window.removeEventListener('message', this.listen);
      }

      build() {
        if (this.built) return;
        this.built = true;

        const iframe = document.createElement('iframe');
        const guided = this.dataset.guidedMobile === 'true' && window.matchMedia('(max-width: 749px)').matches;

        // The builder's document arrives in a moment but the scene behind it
        // waits for a tap on its own play button, so "the frame loaded" is the
        // wrong moment to take our cover away - it uncovers the vendor's poster
        // and the vendor's logo. When the builder speaks a bridge, its own ready
        // event is the right moment, and our cover takes no clicks (the
        // stylesheet gives it pointer-events: none), so the tap that starts the
        // scene goes straight through it.
        //
        // The same bridge says when the builder's own panel is on screen, and
        // that is the only moment anything of ours may sit over it. Before the
        // tap the frame is the vendor's poster and a full-bleed render: there
        // is no price under our price patch, and the line floats on a
        // photograph. So the first word from the builder, whatever it is, marks
        // the element live and the stylesheet fades the patch in. It is
        // listened for whether or not the cover is waiting on it.
        this.waitReady = this.dataset.waitReady === 'true';
        this.listen = (event) => {
          if (this.dataset.origin && event.origin !== this.dataset.origin) return;
          const message = event.data;
          if (!message || typeof message !== 'object' || message.source !== 'ijewel') return;
          this.setAttribute('data-live', 'true');
          this.progress(0.75, 6000);
          if (this.waitReady && message.event === 'ready') this.ready();

          // The ring is actually on screen. This is the moment the cover was
          // always trying to guess with a fixed hold, so when the builder says
          // it, the guess is dropped and the cover goes now - on a return visit,
          // with the scene in the browser's cache, that is a second or two
          // rather than the full hold every single time.
          if (message.event === 'model:loaded') {
            this.painted = true;
            this.ready();
          }

          // Autosave. The builder announces each new ring with its state key
          // before it starts drawing it, so the draft is always the latest.
          const state = message.data && typeof message.data.state === 'string' ? message.data.state : '';
          if (state && (message.event === 'load:started' || message.event === 'load:complete')) this.writeDraft(state);
        };
        window.addEventListener('message', this.listen);
        if (guided) {
          this.setAttribute('data-guided', 'true');
          // Load the locally owned interface without trying to restyle a remote frame.
          if (!window.edenGuidedDocumentPromise) {
            window.edenGuidedDocumentPromise = new Promise((resolve, reject) => {
              const script = document.createElement('script');
              script.src = this.dataset.guidedDocument;
              script.onload = () => window.edenGuidedDocument ? resolve(window.edenGuidedDocument) : reject(new Error('Missing guided document'));
              script.onerror = reject;
              document.head.appendChild(script);
            });
          }
          window.edenGuidedDocumentPromise.then(html => { iframe.srcdoc = html; }).catch(() => {
            this.removeAttribute('data-guided');
            iframe.src = this.src;
          });
        } else {
          iframe.src = this.src;
        }
        iframe.title = this.dataset.title || 'Design your own jewellery';
        // The viewer asks for these: autoplay to spin the scene, xr-spatial-tracking
        // for view-in-room, camera for try-on, web-share for the share button.
        iframe.setAttribute('allow', 'autoplay; camera; fullscreen; xr-spatial-tracking; web-share');
        iframe.setAttribute('allowfullscreen', '');
        iframe.addEventListener('load', () => {
          if (guided && !iframe.srcdoc && !iframe.hasAttribute('src')) return;
          this.progress(0.5, 8000);
          if (this.waitReady) return;
          this.ready();
        });
        this.appendChild(iframe);
        this.progress(0.08, 300);
        // Creep while the builder's document is on its way.
        requestAnimationFrame(() => setTimeout(() => this.progress(0.4, 6000), 320));

        // A viewer that never fires load - a blocked frame, a slow CDN - would
        // otherwise sit behind the poster for good. Waiting on the bridge gets
        // longer rope, since it is waiting on a person to tap as well.
        this.timer = setTimeout(() => this.ready(), this.waitReady ? 45000 : 12000);
      }

      // Moves the cover's bar towards a share of its length over ms. A new
      // target starts from wherever the bar is, and a lower one is ignored, so
      // the bar only ever goes forward.
      progress(to, ms, easing) {
        const poster = this.parentElement?.querySelector('.ijw-poster');
        const track = poster?.querySelector('.ijw-poster__progress');
        const bar = track?.querySelector('.ijw-poster__progress-bar');
        if (!bar || to <= (this.pct || 0)) return;
        this.pct = to;
        bar.style.transition = `transform ${ms}ms ${easing || 'cubic-bezier(0.1, 0.7, 0.3, 1)'}`;
        bar.style.transform = `scaleX(${to})`;
        track.setAttribute('aria-valuenow', String(Math.round(to * 100)));
      }

      // The last ring this browser had in the builder. Kept in localStorage, the
      // same shelf assets/eden-design-store.js uses for saved designs, and let
      // go after 30 days so a shopper back months later starts fresh.
      readDraft() {
        try {
          const draft = JSON.parse(window.localStorage.getItem(this.draftKey) || 'null');
          if (!draft || typeof draft.state !== 'string') return '';
          if (Date.now() - (draft.at || 0) > 30 * 24 * 60 * 60 * 1000) return '';
          return draft.state;
        } catch (error) {
          return '';
        }
      }

      writeDraft(state) {
        try {
          window.localStorage.setItem(this.draftKey, JSON.stringify({ state: state, at: Date.now() }));
        } catch (error) {
          /* private browsing or a full quota - the builder still works */
        }
      }

      ready() {
        clearTimeout(this.timer);
        if (this.fading) return;
        // The listener stays: the cover is only one of the things the bridge
        // is telling us about, and the price patch is still waiting on it.
        this.setAttribute('data-ready', 'true');

        const poster = this.parentElement?.querySelector('.ijw-poster');
        if (!poster) return;

        // Neither signal means the scene is on screen. The frame's load event
        // only says its document arrived, and the bridge's ready event comes
        // while the builder is still fetching and rendering the model - measured
        // on this studio, ready lands 2-3 seconds before the ring first paints,
        // and the gap is wider on a slow line. Uncovering on either one hands the
        // viewer its own loading screen, logo and progress bar, which is the one
        // thing the cover exists to hide. So the hold applies to both: it is the
        // rope after the signal, not instead of it. Then faded rather than cut,
        // so an early reveal is a soft one.
        //
        // The hold is now only the fallback for a builder that never says
        // model:loaded. When it does, ready() runs again with painted set and
        // the cover goes straight away, cutting the hold short.
        const hold = parseInt(this.dataset.hold || '0', 10) || 0;
        const fade = () => {
          if (this.fading) return;
          this.fading = true;
          clearTimeout(this.holdTimer);
          this.progress(1, 250);
          poster.setAttribute('data-fading', 'true');
          setTimeout(() => poster.remove(), 500);
        };

        if (!poster.classList.contains('ijw-poster--cover')) {
          poster.remove();
        } else if (this.painted) {
          fade();
        } else if (hold > 0) {
          if (this.holdTimer) return;
          this.progress(1, hold, 'cubic-bezier(0.4, 0, 0.6, 1)');
          this.holdTimer = setTimeout(fade, hold);
        } else {
          poster.remove();
        }
      }
    }
  );
}

/* Phone only: the frame runs from the foot of the header to the bottom of the
   screen, so the Contact / Save buttons sit on the bottom edge on every
   device. The CSS fill subtracts --header-group-height, which the theme does
   not measure as the whole header, so the real distance is measured here and
   handed to the stylesheet as --ijw-fill-exact. Desktop is left alone. */
(() => {
  const phone = window.matchMedia('(max-width: 749px)');
  let queued = false;

  function fit() {
    queued = false;
    document.querySelectorAll('.ijewel-studio--fullscreen .ijw-frame').forEach((frame) => {
      if (!phone.matches || document.body.classList.contains('eden-studio-parked')) {
        frame.style.removeProperty('--ijw-fill-exact');
        return;
      }
      const top = frame.getBoundingClientRect().top + window.scrollY;
      const height = Math.max(320, Math.round(window.innerHeight - top));
      frame.style.setProperty('--ijw-fill-exact', `${height}px`);
    });
  }

  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(fit);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', queue);
  else queue();
  window.addEventListener('load', queue);
  window.addEventListener('resize', queue);
  window.addEventListener('orientationchange', queue);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', queue);
  phone.addEventListener('change', queue);

  // The announcement bar and header can change height after load (fonts,
  // rotating messages), which moves the frame's top.
  const headerGroup = document.getElementById('header-group');
  if (headerGroup && 'ResizeObserver' in window) new ResizeObserver(queue).observe(headerGroup);
})();

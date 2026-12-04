/*
  Keeps the 3D ring builder alive while the shopper looks at another page.

  Why this exists. The builder is iJewel's page in a cross-origin frame, and
  every start of it costs a 2.5 MB document iJewel will not let the browser
  cache, plus the 3D start-up. An ordinary link click throws the whole studio
  page away, so "studio -> home -> studio" paid that twice. The browser's own
  back/forward cache cannot help: iJewel's frame makes the page ineligible
  (tested - a plain cross-origin frame is restored, theirs is not), and a
  Shopify page cannot be framed (x-frame-options: DENY) to hold the other page
  instead.

  So the studio page never leaves. A click on a link to another page of the
  shop fetches that page and shows its <main> in place, while the studio's own
  <main> is parked: still in the document, still running, just invisible and
  inert. A link back to the studio, or the Back button, un-parks it - no
  reload, the ring exactly as it was.

  One hop only, on purpose. A page shown this way did not get the full page
  load its scripts were written for; most of the theme is custom elements and
  starts itself, and the few document-level starters are re-run below. Going
  further from that page (anything but back to the studio) is an ordinary
  navigation, so the shopper is never more than one page into a soft-loaded
  state. Search, cart, checkout, account and anything off-site are always
  ordinary navigations.

  Off in the theme editor, inside frames, and when the section setting is off.
*/
(function () {
  if (window.edenStudioKeepAlive) return;
  if (window.top !== window.self) return;
  if (window.Shopify && window.Shopify.designMode) return;

  const section = document.querySelector('[data-studio-keepalive="true"]');
  const studioMain = document.getElementById('MainContent');
  if (!section || !studioMain || !studioMain.contains(section)) return;
  if (!window.fetch || !window.DOMParser || !history.pushState) return;

  window.edenStudioKeepAlive = true;

  const studio = {
    url: window.location.href,
    path: window.location.pathname,
    title: document.title,
    bodyClass: document.body.className,
    scroll: 0
  };
  let soft = null; // { url, main } while another page is on show
  let borrowed = []; // stylesheets added for the page on show
  const cache = new Map();

  const SKIP = /^\/(cart|checkout|checkouts|account|password|challenge|admin|search|apps|tools|services|policies)(\/|$)/;

  history.replaceState(Object.assign({}, history.state, { edenStudio: true }), '', studio.url);

  /* --------------------------------------------------------------- links */

  // Returns the URL to handle softly, or null to leave the click alone.
  function eligible(event, link) {
    if (!link || event.defaultPrevented || event.button !== 0) return null;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
    if (link.target && link.target !== '_self') return null;
    if (link.hasAttribute('download') || link.dataset.noSoft !== undefined) return null;
    const raw = link.getAttribute('href');
    if (!raw || raw.charAt(0) === '#' || /^(javascript|mailto|tel):/i.test(raw)) return null;

    let url;
    try {
      url = new URL(link.href, window.location.href);
    } catch (error) {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    if (/\.[a-z0-9]{2,5}$/i.test(url.pathname) && !/\.html?$/i.test(url.pathname)) return null;
    return url;
  }

  function isStudio(url) {
    const bare = url.pathname.replace(/\/$/, '') === studio.path.replace(/\/$/, '');
    // A saved-design link carries its own ?state= and must open that ring,
    // which only a real load of the studio does.
    return bare && !url.searchParams.get('state');
  }

  document.addEventListener('click', (event) => {
    const link = event.target.closest && event.target.closest('a[href]');
    const url = eligible(event, link);
    if (!url) return;

    if (isStudio(url)) {
      if (!soft) return; // already on the studio: let the theme handle it
      event.preventDefault();
      history.pushState({ edenStudio: true }, '', studio.url);
      showStudio();
      return;
    }

    // Only leaving the studio itself is soft. From a soft page the shopper
    // navigates normally - see the one-hop note at the top.
    if (soft) return;
    if (SKIP.test(url.pathname)) return;
    if (url.pathname === window.location.pathname && url.search === window.location.search) return;

    event.preventDefault();
    showPage(url.href, true);
  });

  // Start fetching when the pointer heads for a link, so most of the wait has
  // gone by the time the click lands.
  const warm = (event) => {
    if (soft) return;
    const link = event.target.closest && event.target.closest('a[href]');
    const url = eligible({ button: 0 }, link);
    if (url && !isStudio(url) && !SKIP.test(url.pathname)) load(url.href);
  };
  document.addEventListener('mouseover', warm, { passive: true });
  document.addEventListener('touchstart', warm, { passive: true });

  window.addEventListener('popstate', (event) => {
    const state = event.state || {};
    if (state.edenStudio) {
      if (soft) showStudio();
    } else if (state.edenSoft) {
      showPage(state.edenSoft, false);
    }
  });

  /* ---------------------------------------------------------------- pages */

  function load(href) {
    if (cache.has(href)) return cache.get(href);
    const request = fetch(href, { credentials: 'same-origin', headers: { Accept: 'text/html' } })
      .then((response) => {
        if (!response.ok) throw new Error('status ' + response.status);
        const finalUrl = new URL(response.url || href);
        if (finalUrl.origin !== window.location.origin || SKIP.test(finalUrl.pathname)) throw new Error('redirected');
        return response.text().then((html) => ({ html: html, url: finalUrl.href }));
      });
    cache.set(href, request);
    request.catch(() => cache.delete(href));
    // Fresh enough for a click a little later; stale after that.
    setTimeout(() => cache.delete(href), 60000);
    return request;
  }

  function showPage(href, push) {
    document.documentElement.classList.add('eden-soft-loading');
    load(href)
      .then((page) => {
        const doc = new DOMParser().parseFromString(page.html, 'text/html');
        const next = doc.getElementById('MainContent');
        if (!next) throw new Error('no main');
        return addStyles(doc)
          .then(() => mount(doc, next, page.url, push));
      })
      .catch(() => {
        // Anything unexpected: be an ordinary link.
        window.location.href = href;
      })
      .finally(() => document.documentElement.classList.remove('eden-soft-loading'));
  }

  // Stylesheets the other page loads in its <head> that this one did not -
  // template CSS is chosen by page type. Waited for, so the page never shows
  // unstyled.
  function addStyles(doc) {
    const have = new Set(Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => l.href));
    const waits = [];
    doc.head.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      const href = new URL(link.getAttribute('href'), window.location.href).href;
      if (have.has(href)) return;
      const copy = document.createElement('link');
      copy.rel = 'stylesheet';
      copy.href = href;
      if (link.media) copy.media = link.media;
      copy.setAttribute('data-soft-style', '');
      borrowed.push(copy);
      waits.push(settled(copy));
      document.head.appendChild(copy);
    });
    return Promise.race([Promise.all(waits), wait(3000)]);
  }

  function mount(doc, next, url, push) {
    const main = document.importNode(next, true);
    main.style.visibility = 'hidden';

    if (soft) soft.main.remove();
    studioMain.after(main);

    // Section stylesheets inside <main> come with it; wait for them too.
    const sheets = Array.from(main.querySelectorAll('link[rel="stylesheet"]')).map(settled);
    return Promise.race([Promise.all(sheets), wait(3000)]).then(() => {
      if (!soft) {
        studio.scroll = window.scrollY;
        park(true);
      }
      soft = { url: url, main: main };
      closeOverlays();
      main.style.visibility = '';

      document.title = doc.title || document.title;
      document.body.className = doc.body.className;
      document.body.classList.add('eden-studio-parked');
      if (push) history.pushState({ edenSoft: url }, '', url);
      window.scrollTo(0, 0);

      return runScripts(main).then(() => restart(main));
    });
  }

  function showStudio() {
    if (!soft) return;
    soft.main.remove();
    soft = null;
    // The other page's template CSS goes with it, so it cannot restyle the studio.
    borrowed.forEach((link) => link.remove());
    borrowed = [];
    park(false);
    document.title = studio.title;
    document.body.className = studio.bodyClass;
    window.scrollTo(0, studio.scroll);
    window.dispatchEvent(new Event('resize'));
  }

  // The studio's <main> stays in the document - removing it would end the
  // builder - but invisible, out of the tab order and out of the way. Its id
  // goes to the page on show, so skip links and theme scripts find that.
  function park(on) {
    if (on) {
      studioMain.id = 'MainContentStudio';
      studioMain.setAttribute('inert', '');
      studioMain.setAttribute('aria-hidden', 'true');
      studioMain.setAttribute('data-parked', '');
    } else {
      studioMain.id = 'MainContent';
      studioMain.removeAttribute('inert');
      studioMain.removeAttribute('aria-hidden');
      studioMain.removeAttribute('data-parked');
    }
  }

  /* -------------------------------------------------------------- scripts */

  // Scripts that arrive through innerHTML/importNode do not run. Each one is
  // replaced with a live copy, in document order, waiting for external files
  // so a section's inline starter still finds the class it needs. A file this
  // page already loaded is not loaded twice: its custom elements are already
  // defined and start themselves as the new markup connects.
  function runScripts(root) {
    const loaded = new Set(Array.from(document.scripts).filter((s) => s.src && !root.contains(s)).map((s) => s.src));
    const list = Array.from(root.querySelectorAll('script'));
    return list.reduce((chain, old) => chain.then(() => {
      const type = (old.getAttribute('type') || '').toLowerCase();
      if (type && !/^(text\/javascript|module|application\/javascript)$/.test(type)) return null;
      if (old.src && loaded.has(old.src)) return null;

      const live = document.createElement('script');
      Array.from(old.attributes).forEach((attr) => live.setAttribute(attr.name, attr.value));
      if (old.src) {
        live.async = false;
        const done = settled(live);
        old.replaceWith(live);
        loaded.add(live.src);
        return Promise.race([done, wait(5000)]);
      }
      live.textContent = old.textContent;
      try {
        old.replaceWith(live);
      } catch (error) {
        /* a broken inline script must not stop the rest */
      }
      return null;
    }), Promise.resolve());
  }

  // The theme's few starters that run once at page load rather than from a
  // custom element. Each is already safe to call twice.
  function restart(root) {
    try {
      if (typeof window.initMoreSwatchButtons === 'function') window.initMoreSwatchButtons(root);
    } catch (error) { /* keep going */ }
    try {
      if (typeof window.initWishlistFromLocalStorage === 'function') window.initWishlistFromLocalStorage();
    } catch (error) { /* keep going */ }
    try {
      // eslint-disable-next-line no-undef
      if (typeof TypingText === 'function') {
        const seen = new IntersectionObserver((entries, observer) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            // eslint-disable-next-line no-undef
            new TypingText(entry.target);
            observer.unobserve(entry.target);
          });
        }, { threshold: 0.2 });
        root.querySelectorAll('.typing-text').forEach((el) => seen.observe(el));
      }
    } catch (error) { /* keep going */ }

    window.dispatchEvent(new Event('resize'));
    document.dispatchEvent(new CustomEvent('eden:page-shown', { detail: { root: root } }));
  }

  // A link tapped inside the phone menu or a mega menu would otherwise leave
  // that menu open over the new page, since nothing navigated.
  function closeOverlays() {
    document.querySelectorAll('#header-group details[open], header-drawer details[open], menu-drawer details[open]').forEach((details) => {
      details.removeAttribute('open');
      details.classList.remove('menu-opening');
    });
    document.querySelectorAll('.menu-opening').forEach((node) => node.classList.remove('menu-opening'));
    document.documentElement.removeAttribute('scroll-lock');
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }

  /* -------------------------------------------------------------- helpers */

  function settled(node) {
    return new Promise((resolve) => {
      node.addEventListener('load', resolve, { once: true });
      node.addEventListener('error', resolve, { once: true });
    });
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
})();

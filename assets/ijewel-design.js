/*
  Save design / Contact support - the two things the studio does with a ring
  somebody has just built.

  THE TWO ACTIONS

    Save design       asks the builder what is on screen, writes the record to
                      assets/eden-design-store.js, shows the reference and a
                      link that reopens the ring, and - when the section names
                      a product to charge it against - puts the design in the
                      Shopify cart with every choice on the line.
    Contact support   saves the design if it is not saved already, then goes to
                      the support page carrying its reference, where the record
                      is shown above a contact form that sends it to us.

  THE CART LINE

  A configured ring is not a product: /cart/add.js takes a variant id and will
  not be told a price, so there is no line to add unless something in the
  catalogue is standing in for it - a bespoke deposit, a design fee, a
  made-to-order placeholder. The section's "Add the design to the cart" names
  that product, and only then does any of this run; with nothing named the
  studio behaves as it did before, saving the design and sending it to us to
  quote. That is deliberate: the wrong product here charges the wrong money.

  What goes on the line is the whole record in the builder's own words, so the
  cart page, the order and whoever makes the ring all read the same thing. The
  machine-readable half - the state key that rebuilds the 3D scene, the link
  that reopens it, and the builder's own figure while the studio is covering
  that figure in the frame - is underscored, which keeps it off the shopper's
  cart and on the order.

  Both end in the same record, and the record carries the builder's state key -
  the string that rebuilds the exact 3D scene. See eden-design-store.js for why
  that key is the design as far as anything outside the frame is concerned.

  WHERE THE DESIGN COMES FROM

  Two ways in, because there are two buttons and only one of them is ours.

  1. Our own buttons ask. The builder speaks an undocumented v2 bridge - the
     same envelope assets/studio-options.js uses - and answers getState,
     getPrice, getAxes, getSelection and getOptions({axis}). So a design can be
     read at any moment, which is what lets "Save design" sit wherever it is
     useful rather than only where the builder put its own button. The readable
     choices come from getAxes, which answers with every axis, the label the
     builder itself shows for it, and its options with the chosen one marked -
     so the words on the record are the vendor's own, never a slug and never a
     word of ours.

  2. The builder's own Add to cart is caught. It lives inside a cross-origin
     frame, so it cannot be relabelled or removed from out here - their page,
     their button. What it does is ours, though: pressing it posts
     cart:requested out to this page and then waits, doing nothing further
     unless something is listening. This listens, and treats the press as a
     save. Nothing is added to any cart. That payload already carries proper
     labels, so it is used as sent.

     On a phone this rarely fires: studio-options.liquid crops the frame to its
     3D stage and the builder's button falls below the cut. That is exactly why
     the mobile bar's own button must be wired to the actions here.

  The bridge cannot answer before the viewer is running, and the viewer waits
  to be tapped, so a press before that is answered with the line asking for the
  tap rather than with a broken button or an empty record.
*/
if (!customElements.get('ijewel-design')) {
  customElements.define(
    'ijewel-design',
    class IjewelDesign extends HTMLElement {
      connectedCallback() {
        if (this.armed) return;
        this.armed = true;

        this.origin = this.dataset.origin || 'https://ijewel3d.com';
        this.seq = 0;
        this.pending = new Map();
        this.live = false;

        this.status = this.querySelector('[data-design-status]');
        this.panel = this.querySelector('[data-design-panel]');
        this.list = this.querySelector('[data-design-list]');

        // Only set when the section names a product to charge the line
        // against. Without it nothing below ever runs.
        this.variant = Number(this.dataset.cartVariant || 0) || 0;

        this.handler = this.receive.bind(this);
        window.addEventListener('message', this.handler);

        this.findFrame();
        this.wire();
        this.paintList();
        this.restore();
      }

      // The panel is built in the browser, so a refresh would leave it closed
      // even though the designs are still sitting in local storage. Every one
      // of them is painted back - quietly, without stealing focus or
      // scrolling the page away from the builder.
      restore() {
        this.paintCards();
      }

      // The link back to a saved ring is rebuilt from this page's own address
      // rather than read off the record: the record keeps the path the studio
      // had on the day it was saved, and a studio page renamed since (it was
      // /pages/design-studio-builder, now /pages/design-your-ring) turns every
      // older record's link into a 404. The state key is what matters.
      reopenHref(row) {
        if (row && row.state) {
          try {
            const url = new URL(this.dataset.studio || window.location.pathname, window.location.origin);
            url.searchParams.set('state', row.state);
            return url.toString();
          } catch (error) {
            /* fall through to whatever the record kept */
          }
        }
        return (row && (row.reopen || row.builder)) || '';
      }

      // True when this page was opened from the design's own link, i.e. the
      // ring in the builder right now is this saved design.
      isOpen(row) {
        if (!row || !row.state) return false;
        try {
          return new URLSearchParams(window.location.search).get('state') === row.state;
        } catch (error) {
          return false;
        }
      }

      disconnectedCallback() {
        window.removeEventListener('message', this.handler);
        clearInterval(this.hunt);
      }

      /* ------------------------------------------------------------ the frame */

      // ijewel-studio.js only builds the iframe once its section is near the
      // viewport, and the theme editor can rebuild it at any moment, so the
      // frame is looked for rather than assumed.
      findFrame() {
        const selector = this.dataset.frame || 'ijewel-studio iframe';
        const look = () => {
          const frame = document.querySelector(selector);
          if (!frame) return false;
          this.frame = frame;
          return true;
        };
        if (look()) return;
        this.hunt = setInterval(() => {
          if (look()) clearInterval(this.hunt);
        }, 400);
      }

      call(method, params) {
        return new Promise((resolve, reject) => {
          if (!this.frame || !this.frame.contentWindow) {
            reject(new Error('no frame'));
            return;
          }
          const id = ++this.seq;
          this.pending.set(id, { resolve: resolve, reject: reject });
          this.frame.contentWindow.postMessage(
            { source: 'ijewel', v: 2, id: id, method: method, params: params || {} },
            this.origin
          );
          setTimeout(() => {
            if (!this.pending.has(id)) return;
            this.pending.delete(id);
            reject(new Error(method + ' timed out'));
          }, 10000);
        });
      }

      receive(event) {
        if (event.origin !== this.origin) return;
        const message = event.data;
        if (!message || typeof message !== 'object' || message.source !== 'ijewel') return;

        if (message.id && this.pending.has(message.id)) {
          const slot = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) slot.reject(new Error((message.error && message.error.code) || 'bridge error'));
          else slot.resolve(message.result);
          return;
        }

        if (!message.event) return;

        // The frame and this element may arrive in either order; the first word
        // from the builder settles which frame is the builder's.
        if (!this.frame && event.source) {
          this.frame =
            Array.from(document.querySelectorAll('iframe')).find((f) => f.contentWindow === event.source) || this.frame;
        }

        // Any word at all means the viewer is running and the bridge will
        // answer. Until then our buttons say so rather than failing.
        this.live = true;
        this.setAttribute('data-live', 'true');

        // Their Add to cart. Caught, and turned into whatever the merchant
        // chose this to mean - never a cart add.
        if (message.event === 'cart:requested') {
          const design = message.data || {};
          if (this.dataset.intercept === 'support') this.support(design);
          else if (this.dataset.intercept === 'save') this.save(design);
        }
      }

      /* ---------------------------------------------------------- the buttons */

      // Buttons are found across the page, not only inside this element, so the
      // mobile bar in studio-options.liquid - which is the only action surface
      // a phone has, the builder's own button being cropped away - drives the
      // same flow by naming the attribute.
      wire() {
        document.querySelectorAll('[data-design-save]').forEach((node) => {
          node.addEventListener('click', (event) => {
            event.preventDefault();
            this.save();
          });
        });

        document.querySelectorAll('[data-design-support]').forEach((node) => {
          node.addEventListener('click', (event) => {
            // A link, so it still works with no JavaScript and still works
            // when the bridge never answers: the support page has a plain
            // enquiry form on it either way. Taken over here only to get the
            // design onto the record first.
            event.preventDefault();
            this.support();
          });
        });
      }

      say(message, tone) {
        if (!this.status) return;
        this.status.textContent = message || '';
        this.status.toggleAttribute('hidden', !message);
        if (tone) this.status.setAttribute('data-tone', tone);
        else this.status.removeAttribute('data-tone');
      }

      /* ----------------------------------------------------------- the design */

      // The axis keys are the builder's slugs - shankMetal, headGem - and they
      // are not for reading. The merchant can name them in the section; a slug
      // with no name is split up and sentence-cased, which is right often
      // enough to be better than printing the slug.
      names() {
        if (this.axisNames) return this.axisNames;
        this.axisNames = {};
        (this.dataset.axisNames || '')
          .split('\n')
          .forEach((line) => {
            const parts = line.split('=');
            if (parts.length < 2) return;
            const axis = parts[0].trim();
            const name = parts.slice(1).join('=').trim();
            if (axis && name) this.axisNames[axis] = name;
          });
        return this.axisNames;
      }

      // The merchant's own wording wins if they have set any, then the label the
      // builder shows, and only then a slug tidied up - which is the last
      // resort rather than the first.
      name(axis, given) {
        const named = this.names()[axis];
        if (named) return named;
        if (given) return String(given);
        const words = String(axis)
          .replace(/[_-]+/g, ' ')
          .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .toLowerCase()
          .trim();
        return words.charAt(0).toUpperCase() + words.slice(1);
      }

      // getPrice answers with the total under either name depending on the
      // build, so both are read and handed on in the shape the store expects.
      price(data) {
        if (!data || typeof data !== 'object') return null;
        const amount = typeof data.total === 'number' ? data.total : data.amount;
        if (typeof amount !== 'number') return null;
        return { amount: amount, currency: data.currency || this.dataset.currency || 'GBP', minorUnits: typeof data.minorUnits === 'number' ? data.minorUnits : 2 };
      }

      // The choices, in the builder's own words.
      //
      // getAxes answers with every axis at once - its key, the label the
      // builder itself shows for it, and its options with the chosen one marked
      // state: 'selected'. So one call reads the whole design, and the names on
      // the record are the vendor's rather than ours: "Center Stone", "Shank
      // Metal", not a slug we tidied up and not a word we invented. That
      // matters - renaming an option is how the words on an order line stop
      // matching the words the shopper was looking at.
      //
      // It is undocumented, like the rest of this bridge, so a build that does
      // not answer it falls back to the way the option rows do it: ask what is
      // selected, then ask each axis for its options and read the label off.
      axes() {
        return this.call('getAxes').then((axes) => {
          if (!Array.isArray(axes) || !axes.length) throw new Error('no axes');
          return axes
            .filter((axis) => axis && axis.key && axis.active !== false)
            .map((axis) => {
              const options = Array.isArray(axis.options) ? axis.options : [];
              const chosen = options.find((option) => option && option.state === 'selected');
              if (!chosen) return null;
              return {
                axis: axis.key,
                label: this.name(axis.key, axis.label),
                option: chosen.key,
                value: chosen.label || chosen.key,
                thumb: this.pictureOf(chosen)
              };
            })
            .filter(Boolean);
        });
      }

      legacyAxes() {
        return this.call('getSelection').then((selection) => {
          const axes = selection && typeof selection === 'object' ? Object.keys(selection) : [];
          return Promise.all(
            axes.map((axis) =>
              this.call('getOptions', { axis: axis })
                .then((options) => {
                  const list = Array.isArray(options) ? options : [];
                  const chosen = list.find((option) => option && option.state === 'selected');
                  if (!chosen) return null;
                  return { axis: axis, label: this.name(axis), option: chosen.key, value: chosen.label || chosen.key };
                })
                .catch(() => null)
            )
          ).then((labels) => labels.filter(Boolean));
        });
      }

      // Ask the builder what is on screen. The state key is the one thing that
      // must arrive - without it there is no design to reopen - so it is the
      // only call that is allowed to fail the whole read.
      collect() {
        return this.call('getState').then((state) => {
          return Promise.all([
            this.call('getPrice').catch(() => null),
            this.axes().catch(() => this.legacyAxes()).catch(() => []),
            this.snapshot()
          ]).then(([price, labels, shot]) => ({
            title: this.dataset.title || '',
            state: typeof state === 'string' ? state : '',
            price: this.price(price),
            labels: labels.map(({ thumb, ...label }) => label),
            image: shot || this.optionPicture(labels)
          }));
        });
      }

      /* ---------------------------------------------------------- the picture */

      // A picture of the ring for its card. The ring is drawn inside iJewel's
      // frame, on their origin, so the page cannot photograph it itself - the
      // builder has to hand one over. Its bridge answers `getImage` with the
      // rendered view as a Blob (an image file), which crosses postMessage
      // intact and is read here into a small JPEG for the record. The other
      // names are kept as a fallback for builds that answer differently.
      snapshot() {
        const names = (this.dataset.snapshotMethods || 'getImage,getScreenshot,captureScreenshot,screenshot')
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean);
        const attempts = names.map((name) =>
          this.callWithin(name, { mimeType: 'image/jpeg' }, 6000)
            .then((answer) => this.toSource(answer))
            .then((src) => src || Promise.reject(new Error('no image')))
        );
        return this.firstOf(attempts)
          .then((src) => this.shrink(src))
          .catch(() => '');
      }

      // A Blob or File is read into a data URL; anything else goes through
      // pictureOf, which knows strings and the usual object shapes.
      toSource(answer) {
        if (typeof Blob !== 'undefined' && answer instanceof Blob) {
          if (!answer.size || (answer.type && !/^image\//.test(answer.type))) return Promise.resolve('');
          return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => resolve('');
            reader.readAsDataURL(answer);
          });
        }
        return Promise.resolve(this.pictureOf(answer));
      }

      callWithin(method, params, within) {
        return Promise.race([
          this.call(method, params),
          new Promise((resolve, reject) => setTimeout(() => reject(new Error(method + ' timed out')), within))
        ]);
      }

      // Resolves with the first attempt that succeeds, rejects once all fail.
      firstOf(attempts) {
        return new Promise((resolve, reject) => {
          let left = attempts.length;
          if (!left) reject(new Error('none'));
          attempts.forEach((attempt) =>
            attempt.then(resolve, () => {
              left -= 1;
              if (!left) reject(new Error('none'));
            })
          );
        });
      }

      // An image out of whatever shape an answer comes in: a data URL or link
      // as a bare string, or one under the usual names on an object.
      pictureOf(answer) {
        const looks = (value) =>
          typeof value === 'string' && (/^data:image\//.test(value) || /^(https?:)?\/\/\S+$/.test(value)) ? value : '';
        if (!answer) return '';
        if (typeof answer === 'string') return looks(answer);
        if (typeof answer !== 'object') return '';
        const keys = ['dataUrl', 'dataURL', 'image', 'src', 'url', 'thumbnail', 'thumb', 'preview', 'icon', 'img'];
        for (const key of keys) {
          const found = looks(answer[key]);
          if (found) return found;
        }
        return '';
      }

      // No render from the builder: the thumbnail of the most telling choice
      // the builder showed for it - the setting first, then the shape.
      optionPicture(labels) {
        const order = ['head', 'setting', 'style', 'shape', 'shank'];
        const withThumb = (labels || []).filter((label) => label && label.thumb);
        if (!withThumb.length) return '';
        const rank = (label) => {
          const name = String(label.axis || label.label || '').toLowerCase();
          const at = order.findIndex((word) => name.indexOf(word) !== -1);
          return at === -1 ? order.length : at;
        };
        withThumb.sort((a, b) => rank(a) - rank(b));
        return withThumb[0].thumb;
      }

      // A render can be a full-size screenshot; the card shows it at 120px.
      // Shrunk to a small JPEG so a dozen designs still fit in local storage.
      // A link (not a data URL) is kept as it is: another origin's picture
      // cannot be read back off a canvas, and a link is small anyway.
      shrink(src) {
        if (!/^data:image\//.test(src)) return Promise.resolve(src);
        return new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            try {
              const edge = 320;
              const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
              const canvas = document.createElement('canvas');
              canvas.width = Math.round(img.naturalWidth * scale);
              canvas.height = Math.round(img.naturalHeight * scale);
              const ctx = canvas.getContext('2d');
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              resolve(canvas.toDataURL('image/jpeg', 0.82));
            } catch (error) {
              resolve(src.length < 200000 ? src : '');
            }
          };
          img.onerror = () => resolve('');
          img.src = src;
        });
      }

      // Both actions need a saved record and neither should save the same ring
      // twice, so this is the one place a record is made. `design` is the
      // builder's own cart:requested payload when the press came from their
      // button, and nothing when it came from ours.
      record(design) {
        const context = {
          embed: this.dataset.embed || '',
          studio: this.dataset.studio || window.location.pathname,
          prefix: this.dataset.prefix || 'ER'
        };

        if (design) return Promise.resolve(window.edenDesignStore.save(design, context));

        // Not "is it live this instant" but "is it live in time". The press can
        // legitimately land before this element has heard its first word from
        // the builder, because what makes our buttons pressable is a DIFFERENT
        // element going live: the price panel takes pointer events off
        // ijewel-studio[data-live] in assets/ijewel-studio.css, and that is the
        // frame reporting its scene, not this bridge completing a handshake.
        // The two settle a moment apart, and rejecting in that gap is what sent
        // somebody to the contact page with no ring attached. So it waits.
        return this.ready(5000).then(() => this.collect()).then((data) => window.edenDesignStore.save(data, context));
      }

      // Resolves once the frame is found AND the builder has spoken, rejecting
      // with the same two reasons trouble() knows how to word if it never does.
      ready(within) {
        if (this.frame && this.live) return Promise.resolve();

        return new Promise((resolve, reject) => {
          const started = Date.now();
          const tick = setInterval(() => {
            if (this.frame && this.live) {
              clearInterval(tick);
              resolve();
              return;
            }
            if (Date.now() - started < within) return;
            clearInterval(tick);
            reject(new Error(this.frame ? 'not ready' : 'no frame'));
          }, 150);
        });
      }

      trouble(error) {
        const reason = error && error.message;
        if (reason === 'not ready' || reason === 'no frame') {
          this.say(this.dataset.waitText || 'Tap the ring to start the designer, then save your design.', 'wait');
        } else {
          // The bridge is undocumented and a build that stops answering is a
          // real possibility, so the way out is named rather than hidden: the
          // support page takes an enquiry with no design attached.
          this.say(this.dataset.failText || 'We could not read the design just now. Contact support and we will pick it up with you.', 'error');
        }
      }

      /* ----------------------------------------------------------- the actions */

      save(design) {
        this.say(this.dataset.savingText || 'Saving your design', 'busy');
        this.setAttribute('data-busy', 'true');

        return this.record(design)
          .then((row) => {
            this.removeAttribute('data-busy');
            this.show(row);
            this.paintList();
            // The panel is already up before the cart is asked anything, so a
            // slow or refused cart never holds up the thing the shopper
            // pressed the button for. cart() resolves either way.
            return this.cart(row);
          })
          .then((row) => this.leave(row))
          .catch((error) => {
            this.removeAttribute('data-busy');
            this.trouble(error);
          });
      }

      /* ------------------------------------------------------------- the cart */

      // The line is written by the store, not here: the saved-designs panel on
      // the cart page adds the same designs, and two surfaces writing the line
      // two different ways would put one ring in the bag twice.
      cartProperties(row) {
        return window.edenDesignStore.properties(row, { price: this.dataset.cartPrice });
      }

      cart(row) {
        if (!row || !this.variant) return Promise.resolve(row);

        this.setAttribute('data-busy', 'true');

        return fetch(this.dataset.cartAdd || '/cart/add.js', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            items: [{ id: this.variant, quantity: 1, properties: this.cartProperties(row) }],
            // Every design carries its own reference, so two rings never merge
            // into one line of quantity two.
            sections: 'cart-icon-bubble',
            sections_url: window.location.pathname
          })
        })
          .then((response) =>
            response.json().then((data) => {
              if (!response.ok) throw new Error((data && data.description) || 'cart refused');
              return data;
            })
          )
          .then((data) => {
            this.removeAttribute('data-busy');
            this.bubble(data);
            this.added(row);
            return row;
          })
          .catch(() => {
            // A deleted, unpublished or sold-out stand-in product is the usual
            // reason, and none of them is the shopper's problem: the design
            // itself is saved and the panel above is showing it.
            this.removeAttribute('data-busy');
            this.say(
              this.dataset.cartFailText ||
                'Your design is saved. We could not put it in your bag just now - contact support and we will pick it up with you.',
              'error'
            );
            return row;
          });
      }

      added(row) {
        this.say(this.dataset.cartText || 'Design saved and added to your bag', 'done');
        return row;
      }

      // Where a save ends up. The saved designs are listed on the cart page,
      // so unless the section says otherwise that is where the shopper is
      // taken once the design is written down - after the cart has been
      // asked, so the list they land on already carries the line. It runs
      // whether or not a line was added: a design with no stand-in product
      // behind it is still saved, and still shown on that page.
      //
      // Nothing navigates in the theme editor. A customiser that jumps to the
      // cart every time the button is pressed cannot be worked in.
      // Whether a save ends on another page. Asked before the panel is
      // scrolled to as well as at the end of the save, so the two never
      // disagree about where the shopper is going.
      goes() {
        if (this.dataset.cartGo !== 'true') return false;
        if (window.Shopify && window.Shopify.designMode) return false;
        return true;
      }

      leave(row) {
        if (!this.goes()) return row;
        // The hash is what tells the cart page a save has just landed, so the
        // saved list scrolls itself into view down there. The list is built in
        // the browser and is still hidden when the page is parsed, so the
        // browser's own anchor jump finds nothing to jump to - it has to be
        // done once there is something to see.
        const url = (this.dataset.cartUrl || '/cart').split('#')[0];
        window.location = url + '#saved-designs';
        return row;
      }

      // The header's count, from the section the cart add was asked for. The
      // studio page can be running with the header hidden on a phone, so this
      // is allowed to find nothing.
      bubble(data) {
        const html = data && data.sections && data.sections['cart-icon-bubble'];
        if (!html) return;
        try {
          const parsed = new DOMParser().parseFromString(html, 'text/html');
          const fresh = parsed.querySelector('#cart-icon-bubble');
          document.querySelectorAll('#cart-icon-bubble').forEach((node) => {
            if (fresh) node.innerHTML = fresh.innerHTML;
          });
        } catch (error) {
          /* the cart page itself is still right - only the count is stale */
        }
      }

      support(design) {
        this.say(this.dataset.savingText || 'Saving your design', 'busy');
        this.setAttribute('data-busy', 'true');

        return this.record(design)
          .then((row) => this.go(row))
          .catch(() => {
            // Still sent, with nothing attached: somebody who pressed "contact
            // support" asked to talk to a person, and a failed read of the
            // builder is not a reason to refuse them.
            //
            // Before settling for nothing, though, the last ring saved on this
            // device is tried. A shopper who pressed Save and then asked about
            // the price is the ordinary way here, and that record IS the ring
            // on screen - so an enquiry that would have arrived empty arrives
            // describing it instead.
            this.removeAttribute('data-busy');
            this.go(this.latest());
          });
      }

      // The most recent record this browser holds. store.save() unshifts, so
      // the newest is first.
      latest() {
        try {
          const rows = window.edenDesignStore.list();
          return (rows && rows[0]) || null;
        } catch (error) {
          return null;
        }
      }

      // The support page reads the record out of local storage by reference.
      // The summary and the state key travel in the URL as well, so the page
      // still has something to show when the link is opened somewhere that has
      // no store to read - a forwarded link, another device, private browsing.
      go(row) {
        const link = this.dataset.support;
        if (!link) {
          this.removeAttribute('data-busy');
          this.say(this.dataset.failText || 'Contact support is not set up on this page yet.', 'error');
          return;
        }

        const url = new URL(link, window.location.origin);
        if (row) {
          url.searchParams.set('design', row.id);
          // Where the studio lives now, so the support page can rebuild the
          // design link even for a record saved under an older page address.
          url.searchParams.set('studio', this.dataset.studio || window.location.pathname);
          const summary = window.edenDesignStore.summary(row);
          if (summary) url.searchParams.set('summary', summary.slice(0, 600));
          // A state key runs to a couple of kilobytes on a complicated ring and
          // the whole URL has to survive being pasted into an email, so it only
          // rides along while it is short enough to be harmless. The record in
          // the store has it in full either way.
          if (row.state && row.state.length <= 1200) url.searchParams.set('state', row.state);
        }
        window.location = url.toString();
      }

      /* ------------------------------------------------------------- the panel */

      // A design has just been saved (or the page is being painted on load):
      // every saved design is drawn as a row, newest on top, and the new one
      // is brought into view.
      show(row, options) {
        if (!row) return;
        const quiet = Boolean(options && options.quiet);

        this.say('', '');

        if (!this.panel) {
          this.say((this.dataset.savedText || 'Design saved') + ' - ' + row.id, 'done');
          return;
        }

        // A design the browser refused to write down is not in the store, so
        // it is held here for as long as the page is open - it is still on
        // screen and its links still work.
        if (row.stored === false) this.unstored = row;

        this.paintCards(row.id);
        if (quiet) return;

        const card = this.cardFor(row.id);
        if (!card) return;
        card.focus({ preventScroll: true });
        this.reveal(card);
      }

      rows() {
        let rows = [];
        try {
          rows = window.edenDesignStore.list() || [];
        } catch (error) {
          rows = [];
        }
        if (this.unstored && !rows.some((row) => row.id === this.unstored.id)) rows = [this.unstored].concat(rows);
        return rows;
      }

      cardFor(id) {
        const cards = this.panel && this.panel.querySelector('[data-design-cards]');
        if (!cards) return null;
        return Array.from(cards.children).find((node) => node.getAttribute('data-design-id') === id) || null;
      }

      paintCards(fresh) {
        if (!this.panel) return;
        const cards = this.panel.querySelector('[data-design-cards]');
        const template = this.panel.querySelector('template[data-design-card]');
        if (!cards || !template) return;

        const rows = this.rows();
        cards.innerHTML = '';
        this.panel.hidden = rows.length === 0;
        if (!rows.length) {
          this.panel.removeAttribute('data-design-id');
          return;
        }
        this.panel.setAttribute('data-design-id', rows[0].id);

        const count = this.panel.querySelector('[data-design-count]');
        if (count) count.textContent = rows.length > 1 ? ' (' + rows.length + ')' : '';

        rows.forEach((row) => {
          const card = this.card(row, template);
          if (row.id === fresh) card.classList.add('is-new');
          cards.appendChild(card);
        });
      }

      card(row, template) {
        const card = template.content.firstElementChild.cloneNode(true);
        card.setAttribute('data-design-id', row.id);

        const ref = card.querySelector('[data-card-ref]');
        if (ref) ref.textContent = row.id;

        const date = card.querySelector('[data-card-date]');
        if (date) {
          const saved = row.saved ? new Date(row.saved) : null;
          date.textContent =
            saved && !isNaN(saved) ? saved.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
        }

        const media = card.querySelector('[data-card-media]');
        if (media) {
          const src = row.image || this.dataset.cardFallback || '';
          const img = media.querySelector('img');
          if (src && img) {
            img.src = src;
            img.alt = window.edenDesignStore.summary(row) || '';
            img.hidden = false;
            img.addEventListener('error', () => {
              img.hidden = true;
              media.classList.add('is-empty');
            });
          } else {
            media.classList.add('is-empty');
          }
        }

        const specs = card.querySelector('[data-card-specs]');
        if (specs) {
          (row.options || []).forEach((option) => {
            const pair = document.createElement('div');
            pair.className = 'ijd-spec';
            const term = document.createElement('dt');
            term.textContent = option.name;
            const value = document.createElement('dd');
            value.textContent = option.value;
            pair.append(term, value);
            specs.appendChild(pair);
          });
          specs.toggleAttribute('hidden', !(row.options || []).length);
        }

        const reopen = card.querySelector('[data-card-reopen]');
        if (reopen) {
          const href = this.reopenHref(row);
          reopen.toggleAttribute('hidden', !href);
          if (this.isOpen(row)) {
            // This design is the one already loaded in the builder, so a
            // "Reopen" button would only reload the same ring. It is shown as
            // a disabled "Currently open" label instead.
            card.classList.add('is-current');
            reopen.removeAttribute('href');
            reopen.setAttribute('aria-disabled', 'true');
            reopen.classList.add('is-disabled');
            const label = reopen.querySelector('span');
            if (label) label.textContent = this.dataset.currentLabel || 'Currently open';
          } else if (href) {
            reopen.setAttribute('href', href);
          }
        }

        const support = card.querySelector('[data-card-support]');
        if (support && this.dataset.support) support.setAttribute('href', this.supportHref(row));

        const warning = card.querySelector('[data-card-unstored]');
        if (warning) warning.toggleAttribute('hidden', row.stored !== false);

        card.querySelector('[data-card-remove]')?.addEventListener('click', () => {
          if (this.unstored && this.unstored.id === row.id) this.unstored = null;
          window.edenDesignStore.remove(row.id);
          this.paintList();
          this.paintCards();
        });

        return card;
      }

      supportHref(row) {
        const url = new URL(this.dataset.support, window.location.origin);
        url.searchParams.set('design', row.id);
        // Where the studio lives now, so the support page can rebuild the
        // design link even for a record saved under an older page address.
        url.searchParams.set('studio', this.dataset.studio || window.location.pathname);
        const summary = window.edenDesignStore.summary(row);
        if (summary) url.searchParams.set('summary', summary.slice(0, 600));
        return url.toString();
      }

      // The save button can be inside the frame's own price panel, and on a
      // studio set to fill the screen that means the new row lands below the
      // fold - a button that looks like it did nothing. So the row is brought
      // to the shopper when it is not already in front of them.
      reveal(target) {
        const node = target || this.panel;
        if (!node) return;
        // Nothing is scrolled to when the page is about to be left: the row
        // would slide into view for a quarter of a second and then be replaced
        // by the cart. saved-designs.js scrolls on the page the shopper lands on.
        if (this.goes()) return;
        try {
          const box = node.getBoundingClientRect();
          const height = window.innerHeight || document.documentElement.clientHeight;
          if (box.top >= 0 && box.bottom <= height) return;
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (error) {
          /* an old browser without scrollIntoView options */
        }
      }

      // Everything saved on this device, so a shopper who comes back to the
      // studio finds the ring they made last week rather than starting again.
      paintList() {
        if (!this.list) return;

        const rows = window.edenDesignStore.list();
        this.list.innerHTML = '';
        this.list.closest('[data-design-saved]')?.toggleAttribute('hidden', rows.length === 0);
        if (!rows.length) return;

        rows.forEach((row) => {
          const item = document.createElement('li');
          item.className = 'ijd-saved__item';

          const name = document.createElement('p');
          name.className = 'ijd-saved__name';
          name.textContent = row.id;
          item.appendChild(name);

          const summary = window.edenDesignStore.summary(row);
          if (summary) {
            const line = document.createElement('p');
            line.className = 'ijd-saved__summary';
            line.textContent = summary;
            item.appendChild(line);
          }

          const actions = document.createElement('p');
          actions.className = 'ijd-saved__actions';

          const href = this.reopenHref(row);
          if (href) {
            const open = document.createElement('a');
            open.className = 'eden-link';
            open.href = href;
            open.textContent = this.dataset.reopenLabel || 'Reopen';
            actions.appendChild(open);
          }

          if (this.dataset.support) {
            const url = new URL(this.dataset.support, window.location.origin);
            url.searchParams.set('design', row.id);
            // Where the studio lives now, so the support page can rebuild the
            // design link even for a record saved under an older page address.
            url.searchParams.set('studio', this.dataset.studio || window.location.pathname);
            const ask = document.createElement('a');
            ask.className = 'eden-link';
            ask.href = url.toString();
            ask.textContent = this.dataset.askLabel || 'Contact support';
            actions.appendChild(ask);
          }

          const drop = document.createElement('button');
          drop.type = 'button';
          drop.className = 'ijd-saved__drop';
          drop.textContent = this.dataset.removeLabel || 'Remove';
          drop.addEventListener('click', () => {
            window.edenDesignStore.remove(row.id);
            this.paintList();
            this.paintCards();
          });
          actions.appendChild(drop);

          item.appendChild(actions);
          this.list.appendChild(item);
        });
      }
    }
  );
}

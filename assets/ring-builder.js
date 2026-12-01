/*
 * 3D Ring Builder — <ring-builder> custom element (sections/ring-builder.liquid)
 *
 * Everything is procedural: the band is a lathe of a superellipse cross-section, stones are faceted
 * lathe solids, and the head (prongs, gallery, halo, side stones, pavé) is built around the stone's
 * outline. No model files are needed. three.js is imported on demand from data-three-url.
 *
 * Units are millimetres. The ring lies in the XY plane (finger along Z) with the stone on top (+Y).
 */

const DEFAULT_THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

// width/length are relative to the round-equivalent stone diameter; n is the outline superellipse
// exponent used for the halo path and prong placement.
const SHAPES = {
  round: { segments: 16, phiStart: 0, profile: 'brilliant', n: 2, width: 1, length: 1, squircle: 2 },
  oval: { segments: 16, phiStart: 0, profile: 'brilliant', n: 2, width: 0.82, length: 1.18, squircle: 2 },
  princess: { segments: 4, phiStart: Math.PI / 4, profile: 'princess', n: 14, width: 0.88, length: 0.88 },
  cushion: { segments: 16, phiStart: 0, profile: 'brilliant', n: 3.4, width: 0.92, length: 0.95, squircle: 3.4 },
  emerald: { segments: 8, phiStart: Math.PI / 8, profile: 'step', n: 6, width: 0.8, length: 1.12 },
};

// Cross-sections: [radius, height] from culet (bottom) to table (top), girdle at y = 0.
const PROFILES = {
  brilliant: [[0.0001, -0.43], [0.3, -0.2], [0.5, -0.012], [0.5, 0.012], [0.41, 0.085], [0.28, 0.155], [0.0001, 0.155]],
  princess: [[0.0001, -0.36], [0.3, -0.21], [0.5, -0.015], [0.5, 0.015], [0.39, 0.09], [0.0001, 0.09]],
  step: [[0.0001, -0.36], [0.22, -0.27], [0.38, -0.15], [0.5, -0.012], [0.5, 0.012], [0.45, 0.06], [0.38, 0.105], [0.0001, 0.105]],
};

const STONE_OPTICS = {
  diamond: { ior: 2.42, dispersion: 0.35 },
  'lab-diamond': { ior: 2.42, dispersion: 0.35 },
  moissanite: { ior: 2.65, dispersion: 0.9 },
  sapphire: { ior: 1.77, dispersion: 0.08 },
  'pink-sapphire': { ior: 1.77, dispersion: 0.08 },
  ruby: { ior: 1.77, dispersion: 0.08 },
  emerald: { ior: 1.58, dispersion: 0.06 },
};

const BAND_THICKNESS = 1.7;
const caratToDiameter = (ct) => 6.5 * Math.cbrt(ct); // 1 ct round ≈ 6.5 mm
const usSizeToInnerRadius = (size) => (11.63 + 0.8128 * size) / 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const signedPow = (v, p) => Math.sign(v) * Math.pow(Math.abs(v), p);

class RingBuilder extends HTMLElement {
  connectedCallback() {
    if (this._init) return;
    this._init = true;

    this.form = this.querySelector('[data-form]');
    this.canvas = this.querySelector('[data-canvas]');
    this.viewer = this.querySelector('[data-viewer]');
    this.priceEl = this.querySelector('[data-price]');
    this.summaryEl = this.querySelector('[data-summary]');
    this.messageEl = this.querySelector('[data-message]');
    this.cartButton = this.querySelector('[data-add-to-cart]');

    const productJson = this.querySelector('[data-product-json]');
    this.product = productJson ? JSON.parse(productJson.textContent) : null;

    this.applyHashState();
    this.state = this.readState();
    this.updatePanel();

    this.form.addEventListener('input', () => this.onChange());
    this.form.addEventListener('change', () => this.onChange());
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.addToCart();
    });
    this.querySelector('[data-action="share"]')?.addEventListener('click', () => this.copyLink());

    // Load three.js only when the viewer is about to be seen.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          this.startViewer();
        }
      },
      { rootMargin: '200px' }
    );
    io.observe(this.viewer);
  }

  disconnectedCallback() {
    this._visibilityObserver?.disconnect();
    this._resizeObserver?.disconnect();
    cancelAnimationFrame(this._raf);
    this.renderer?.dispose();
  }

  /* ------------------------------------------------------------------ state */

  readState() {
    const f = this.form;
    const radio = (name) => f.querySelector(`input[name="${name}"]:checked`) || f.querySelector(`input[name="${name}"]`);
    const metal = radio('metal');
    const stone = radio('stone');
    return {
      style: radio('style').value,
      shape: radio('shape').value,
      stone: stone.value,
      carat: parseFloat(f.elements.carat.value),
      metal: metal.value,
      profile: radio('profile').value,
      width: parseFloat(f.elements.width.value),
      pave: f.elements.pave.checked,
      size: parseFloat(f.elements.size.value),
      engraving: f.elements.engraving.value.trim(),
      // derived, for rendering & pricing
      metalColor: metal.dataset.color,
      metalRoughness: parseFloat(metal.dataset.roughness),
      metalFactor: parseFloat(metal.dataset.priceFactor),
      stoneColor: stone.dataset.color,
      stoneFactor: parseFloat(stone.dataset.priceFactor),
    };
  }

  label(name) {
    return this.form.querySelector(`input[name="${name}"]:checked`)?.dataset.label || '';
  }

  onChange() {
    const prev = this.state;
    this.state = this.readState();
    this.updatePanel();
    if (!this.scene) return;
    const s = this.state;
    const geometryChanged = ['style', 'shape', 'carat', 'profile', 'width', 'pave', 'size'].some((k) => prev[k] !== s[k]);
    this.updateMaterials();
    if (geometryChanged) this.buildRing();
  }

  updatePanel() {
    const s = this.state;
    const set = (key, text) => this.querySelectorAll(`[data-label-for="${key}"]`).forEach((el) => (el.textContent = text));
    set('style', this.label('style'));
    set('shape', this.label('shape'));
    set('stone', this.label('stone'));
    set('metal', this.label('metal'));
    set('profile', this.label('profile'));
    set('carat', `${s.carat.toFixed(2)} ct`);
    set('width', `${s.width.toFixed(1)} mm`);

    this.form.querySelectorAll('.rb-range').forEach((r) => {
      const pct = ((r.value - r.min) / (r.max - r.min)) * 100;
      r.style.setProperty('--rb-fill', `${pct}%`);
    });

    const rows = this.getProperties();
    this.summaryEl.innerHTML = '';
    for (const [k, v] of Object.entries(rows)) {
      if (k.startsWith('_')) continue;
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      this.summaryEl.append(dt, dd);
    }

    this.priceEl.textContent = this.formatMoney(this.getPriceCents());
    if (this.cartButton) {
      const variant = this.matchVariant();
      const available = variant && variant.available;
      this.cartButton.disabled = !available;
      this.cartButton.querySelector('[data-cart-label]').textContent = available ? 'Add to cart' : 'Sold out';
    }
  }

  getProperties() {
    const s = this.state;
    const props = {
      Setting: this.label('style'),
      Shape: this.label('shape'),
      Stone: this.label('stone'),
      Carat: `${s.carat.toFixed(2)} ct`,
      Metal: this.label('metal'),
      Band: `${this.label('profile')}, ${s.width.toFixed(1)} mm${s.pave ? ', pavé' : ''}`,
      'Ring size': `US ${s.size}`,
    };
    if (s.style === 'three-stone') props['Side stones'] = `2 × ${this.sideCarat().toFixed(2)} ct`;
    if (s.engraving) props.Engraving = s.engraving;
    props._design = this.encodeState();
    return props;
  }

  encodeState() {
    const s = this.state;
    const data = [s.style, s.shape, s.stone, s.carat, s.metal, s.profile, s.width, s.pave ? 1 : 0, s.size, s.engraving];
    return btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/=+$/, '');
  }

  applyHashState() {
    const match = location.hash.match(/ring=([A-Za-z0-9+/_-]+)/);
    if (!match) return;
    try {
      const [style, shape, stone, carat, metal, profile, width, pave, size, engraving] = JSON.parse(
        decodeURIComponent(escape(atob(match[1].replace(/-/g, '+').replace(/_/g, '/'))))
      );
      const f = this.form;
      const check = (name, value) => {
        const el = [...f.querySelectorAll(`input[name="${name}"]`)].find((i) => i.value === String(value));
        if (el) el.checked = true;
      };
      check('style', style);
      check('shape', shape);
      check('stone', stone);
      check('metal', metal);
      check('profile', profile);
      if (carat) f.elements.carat.value = carat;
      if (width) f.elements.width.value = width;
      f.elements.pave.checked = !!pave;
      if ([...f.elements.size.options].some((o) => parseFloat(o.value) === size)) {
        f.elements.size.value = [...f.elements.size.options].find((o) => parseFloat(o.value) === size).value;
      }
      if (engraving) f.elements.engraving.value = String(engraving).slice(0, 20);
    } catch (e) {
      /* ignore malformed links */
    }
  }

  async copyLink() {
    const url = new URL(location.href);
    url.hash = `ring=${this.encodeState().replace(/\+/g, '-').replace(/\//g, '_')}`;
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url.href);
      this.showMessage('Link copied — share it or come back to it later.');
    } catch {
      this.showMessage('Link updated in the address bar.');
    }
  }

  showMessage(text, isError = false) {
    this.messageEl.hidden = false;
    this.messageEl.textContent = text;
    this.messageEl.classList.toggle('is-error', isError);
    clearTimeout(this._msgTimer);
    this._msgTimer = setTimeout(() => (this.messageEl.hidden = true), 5000);
  }

  /* ---------------------------------------------------------------- pricing */

  sideCarat() {
    return Math.max(0.15, Math.round(this.state.carat * 0.33 * 20) / 20);
  }

  matchVariant() {
    if (!this.product) return null;
    const s = this.state;
    const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const wanted = [this.label('metal'), this.label('shape'), this.label('stone'), this.label('style'), this.label('profile'), `${s.size}`]
      .filter(Boolean)
      .map(norm);
    let best = null;
    let bestScore = -1;
    for (const v of this.product.variants) {
      let score = 0;
      for (const opt of v.options) {
        const o = norm(opt);
        if (wanted.includes(o)) score += 2;
        else if (wanted.some((w) => w && (o.includes(w) || w.includes(o)))) score += 1;
        const num = parseFloat(String(opt).replace(/[^0-9.]/g, ''));
        if (/ct|carat/i.test(opt) && Math.abs(num - s.carat) < 0.13) score += 2;
      }
      if (v.available) score += 0.5;
      if (score > bestScore) {
        best = v;
        bestScore = score;
      }
    }
    return best;
  }

  getPriceCents() {
    const variant = this.matchVariant();
    if (variant) return variant.price;
    const s = this.state;
    const d = this.dataset;
    const base = parseFloat(d.basePrice) || 0;
    const perCarat = parseFloat(d.caratPrice) || 0;
    let price = base * s.metalFactor * (0.7 + 0.3 * (s.width / 2.2));
    price += perCarat * s.stoneFactor * Math.pow(s.carat, 1.6);
    if (s.style === 'three-stone') price += 2 * perCarat * s.stoneFactor * Math.pow(this.sideCarat(), 1.6) + base * 0.25 * s.metalFactor;
    if (s.style === 'halo') price += parseFloat(d.haloPrice) || 0;
    if (s.pave) price += parseFloat(d.pavePrice) || 0;
    return Math.round(price / 10) * 1000;
  }

  formatMoney(cents) {
    if (window.Shopify?.formatMoney && window.money_format) return window.Shopify.formatMoney(cents, window.money_format);
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: this.dataset.currency || 'USD' }).format(cents / 100);
    } catch {
      return (cents / 100).toFixed(2);
    }
  }

  /* ------------------------------------------------------------------- cart */

  async addToCart() {
    const variant = this.matchVariant();
    if (!variant || !variant.available || !this.cartButton) return;
    const cart = document.querySelector('cart-drawer');
    const fd = new FormData();
    fd.append('id', variant.id);
    fd.append('quantity', 1);
    for (const [k, v] of Object.entries(this.getProperties())) fd.append(`properties[${k}]`, v);
    if (cart?.getSectionsToRender) {
      fd.append('sections', cart.getSectionsToRender().map((sec) => sec.id));
      fd.append('sections_url', location.pathname);
      cart.setActiveElement?.(this.cartButton);
    }

    this.cartButton.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch(window.routes?.cart_add_url || '/cart/add', {
        method: 'POST',
        headers: { Accept: 'application/javascript', 'X-Requested-With': 'XMLHttpRequest' },
        body: fd,
      });
      const data = await res.json();
      if (data.status) {
        this.showMessage(data.description || data.message || 'Could not add to cart.', true);
        return;
      }
      if (typeof publish === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
        publish(PUB_SUB_EVENTS.cartUpdate, { source: 'ring-builder', productVariantId: variant.id, cartData: data });
      }
      if (cart?.renderContents) {
        cart.classList.remove('is-empty');
        cart.renderContents(data);
      } else {
        window.location = window.routes?.cart_url || '/cart';
      }
    } catch (e) {
      console.error(e);
      this.showMessage('Something went wrong. Please try again.', true);
    } finally {
      this.cartButton.removeAttribute('aria-busy');
    }
  }

  /* ----------------------------------------------------------------- viewer */

  async startViewer() {
    const loading = this.querySelector('[data-loading]');
    try {
      this.THREE = await import(this.dataset.threeUrl || DEFAULT_THREE_URL);
      this.initScene();
      this.buildRing(true);
      this.bindControls();
      this.loop();
      loading.classList.add('is-hidden');
      setTimeout(() => (loading.hidden = true), 400);
    } catch (e) {
      console.error('[ring-builder]', e);
      loading.hidden = true;
      this.querySelector('[data-error]').hidden = false;
    }
  }

  initScene() {
    const THREE = this.THREE;
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    const bg = getComputedStyle(this.viewer).backgroundColor || '#f4f1ec';
    scene.background = new THREE.Color(bg);
    this.scene = scene;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(this.createStudio(), 0.02).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(28, 1, 0.5, 500);

    // Persistent materials: rebuilding geometry never recompiles shaders.
    this.metalMaterial = new THREE.MeshPhysicalMaterial({ metalness: 1, roughness: 0.15, envMapIntensity: 1.5, clearcoat: 0.25, clearcoatRoughness: 0.08 });
    this.gemMaterial = new THREE.MeshPhysicalMaterial({
      metalness: 0,
      roughness: 0,
      transmission: 1,
      thickness: 3,
      ior: 2.42,
      dispersion: 0.35,
      specularIntensity: 1,
      envMapIntensity: 2.4,
      flatShading: true,
    });
    // Accent stones (halo, pavé): cheap mirror-facet look, always white.
    this.accentMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.02, envMapIntensity: 2.6, flatShading: true });

    this.shadow = this.createShadow();
    scene.add(this.shadow);

    this.ringGroup = new THREE.Group();
    scene.add(this.ringGroup);

    this.orbit = { theta: 0.75, phi: 1.12, dist: 60, tTheta: 0.75, tPhi: 1.12, zoom: 1, tZoom: 1, target: new THREE.Vector3() };
    this.autoRotate = this.dataset.autoRotate === 'true';
    this.updateMaterials();

    const resize = () => {
      const { width, height } = this.viewer.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    };
    resize();
    this._resizeObserver = new ResizeObserver(resize);
    this._resizeObserver.observe(this.viewer);

    this._visible = true;
    this._visibilityObserver = new IntersectionObserver((entries) => {
      this._visible = entries[0].isIntersecting;
      if (this._visible) this.loop();
    });
    this._visibilityObserver.observe(this.viewer);
  }

  // A small light studio rendered into the environment map: softboxes + bright strips give metal
  // its gradients and stones their sparkle.
  createStudio() {
    const THREE = this.THREE;
    const env = new THREE.Scene();
    const room = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 40), new THREE.MeshBasicMaterial({ color: 0xd9d4cd, side: THREE.BackSide }));
    env.add(room);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x55504a }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -10;
    env.add(floor);
    const panel = (w, h, intensity, pos, look) => {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(intensity), side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
      mesh.position.set(...pos);
      mesh.lookAt(...look);
      env.add(mesh);
    };
    panel(18, 18, 3.2, [0, 19, 0], [0, 0, 0]); // overhead softbox
    panel(3, 22, 7, [-16, 4, 6], [0, 0, 0]); // left strip
    panel(3, 22, 6, [16, 4, -6], [0, 0, 0]); // right strip
    panel(14, 5, 3, [0, 3, 18], [0, 0, 0]); // front fill
    panel(14, 2.5, 5, [0, 8, -18], [0, 0, 0]); // back rim
    for (const [x, y, z] of [[8, 14, 10], [-10, 12, -8], [12, 6, -12], [-6, 15, 12], [3, 18, -4]]) {
      panel(1.2, 1.2, 40, [x, y, z], [0, 0, 0]); // pin-point lights for fire
    }
    return env;
  }

  createShadow() {
    const THREE = this.THREE;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(0,0,0,0.42)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.16)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = -1;
    return mesh;
  }

  updateMaterials() {
    if (!this.metalMaterial) return;
    const THREE = this.THREE;
    const s = this.state;
    this.metalMaterial.color.set(s.metalColor);
    this.metalMaterial.roughness = s.metalRoughness;

    const optics = STONE_OPTICS[s.stone] || STONE_OPTICS.diamond;
    const color = new THREE.Color(s.stoneColor);
    const gem = this.gemMaterial;
    gem.ior = optics.ior;
    gem.dispersion = optics.dispersion;
    const isClear = color.r > 0.9 && color.g > 0.9 && color.b > 0.9;
    gem.color.set(isClear ? 0xffffff : color.clone().lerp(new THREE.Color(0xffffff), 0.35));
    gem.attenuationColor.copy(isClear ? new THREE.Color(0xffffff) : color);
    gem.attenuationDistance = isClear ? Infinity : 7;
  }

  /* -------------------------------------------------------------- geometry */

  getGemGeometry(shapeKey) {
    this._gemCache ||= {};
    if (this._gemCache[shapeKey]) return this._gemCache[shapeKey];
    const THREE = this.THREE;
    const shape = SHAPES[shapeKey];
    const pts = PROFILES[shape.profile].map(([x, y]) => new THREE.Vector2(x, y));
    const geo = new THREE.LatheGeometry(pts, shape.segments, shape.phiStart);
    if (shape.squircle && shape.squircle !== 2) {
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const a = Math.atan2(x, z);
        const k = Math.pow(Math.pow(Math.abs(Math.cos(a)), shape.squircle) + Math.pow(Math.abs(Math.sin(a)), shape.squircle), -1 / shape.squircle);
        pos.setXYZ(i, x * k, pos.getY(i), z * k);
      }
    }
    // Normalise to a 1 × 1 footprint; height keeps its proportion to the width.
    geo.computeBoundingBox();
    const size = new THREE.Vector3();
    geo.boundingBox.getSize(size);
    geo.scale(1 / size.x, 1 / size.x, 1 / size.z);
    geo.computeBoundingBox();
    geo.userData = { pavilion: -geo.boundingBox.min.y, crown: geo.boundingBox.max.y };
    this._gemCache[shapeKey] = geo;
    return geo;
  }

  // Point on the stone outline (unit footprint) at azimuth a, in the XZ plane.
  outlinePoint(shapeKey, a, halfW, halfL) {
    const n = SHAPES[shapeKey].n;
    const s = Math.sin(a);
    const c = Math.cos(a);
    const k = Math.pow(Math.pow(Math.abs(s), n) + Math.pow(Math.abs(c), n), -1 / n);
    return [s * k * halfW, c * k * halfL];
  }

  bandGeometry(rIn, t, w, profile) {
    const THREE = this.THREE;
    const outerN = { dome: 2.3, comfort: 2.3, flat: 7, knife: 1.15 }[profile] || 2.3;
    const innerN = { dome: 9, comfort: 2.8, flat: 9, knife: 9 }[profile] || 9;
    const cx = rIn + t / 2;
    const a = t / 2;
    const b = w / 2;
    const pts = [];
    const N = 72;
    // bottom edge → outer face → top edge → inner face → back to start
    for (let i = 0; i <= N; i++) {
      const th = -Math.PI / 2 + (i / N) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const n = c >= 0 ? outerN : innerN;
      pts.push(new THREE.Vector2(cx + a * signedPow(c, 2 / n), b * signedPow(s, 2 / n)));
    }
    const geo = new THREE.LatheGeometry(pts, 160);
    geo.rotateX(Math.PI / 2); // ring axis → Z
    return geo;
  }

  // One stone with prongs and gallery, built at the top of the ring (+Y).
  buildHead(shapeKey, carat, rOut, bandWidth) {
    const THREE = this.THREE;
    const shape = SHAPES[shapeKey];
    const group = new THREE.Group();
    const d = caratToDiameter(carat);
    const W = d * shape.width;
    const L = d * shape.length;
    const geo = this.getGemGeometry(shapeKey);
    const pav = geo.userData.pavilion * W;
    const crown = geo.userData.crown * W;
    const y0 = rOut + pav + 0.35;

    const gem = new THREE.Mesh(geo, this.gemMaterial);
    gem.scale.set(W, W, L);
    gem.position.y = y0;
    group.add(gem);

    const prongR = clamp(0.055 * W, 0.26, 0.48);
    const angles = shapeKey === 'round' && carat >= 1.5 ? [0, 1, 2, 3, 4, 5].map((i) => Math.PI / 6 + (i * Math.PI) / 3) : [0, 1, 2, 3].map((i) => Math.PI / 4 + (i * Math.PI) / 2);
    const tubes = [];
    for (const a of angles) {
      const [ox, oz] = this.outlinePoint(shapeKey, a, W / 2, L / 2);
      const zBase = clamp(oz * 0.3, -bandWidth * 0.38, bandWidth * 0.38);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ox * 0.28, rOut - 0.35, zBase),
        new THREE.Vector3(ox * 0.72, y0 - pav * 0.7, oz * 0.72),
        new THREE.Vector3(ox * 0.98, y0 - pav * 0.08, oz * 0.98),
        new THREE.Vector3(ox * 0.93, y0 + crown * 0.75, oz * 0.93),
      ]);
      tubes.push(new THREE.TubeGeometry(curve, 28, prongR, 10, false));
      const tip = new THREE.SphereGeometry(prongR * 1.12, 14, 10);
      const end = curve.getPoint(1);
      tip.translate(end.x, end.y, end.z);
      tubes.push(tip);
    }
    for (const g of tubes) group.add(new THREE.Mesh(g, this.metalMaterial));

    // Gallery rails holding the prongs together under the girdle.
    for (const [yFrac, scale, tube] of [[0.4, 0.8, 0.2], [0.82, 0.42, 0.18]]) {
      const pts = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const [x, z] = this.outlinePoint(shapeKey, a, (W / 2) * scale, (L / 2) * scale);
        pts.push(new THREE.Vector3(x, y0 - pav * yFrac, z));
      }
      const rail = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 96, tube, 8, true);
      group.add(new THREE.Mesh(rail, this.metalMaterial));
    }

    group.userData = { W, L, y0, pav, crown };
    return group;
  }

  buildHalo(shapeKey, head) {
    const THREE = this.THREE;
    const { W, L, y0 } = head.userData;
    const s = clamp(W * 0.17, 0.9, 1.6);
    const off = 0.25 + s / 2;
    const samples = [];
    const M = 256;
    for (let i = 0; i <= M; i++) {
      const a = (i / M) * Math.PI * 2;
      samples.push(this.outlinePoint(shapeKey, a, W / 2 + off, L / 2 + off));
    }
    const cum = [0];
    for (let i = 1; i <= M; i++) cum.push(cum[i - 1] + Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1]));
    const total = cum[M];
    const count = Math.max(10, Math.floor(total / (s * 1.1)));
    const gemGeo = this.getGemGeometry('round');
    const mesh = new THREE.InstancedMesh(gemGeo, this.accentMaterial, count);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scl = new THREE.Vector3(s, s, s);
    const railPts = [];
    let j = 1;
    for (let i = 0; i < count; i++) {
      const target = (i / count) * total;
      while (cum[j] < target && j < M) j++;
      const f = (target - cum[j - 1]) / (cum[j] - cum[j - 1] || 1);
      const x = samples[j - 1][0] + (samples[j][0] - samples[j - 1][0]) * f;
      const z = samples[j - 1][1] + (samples[j][1] - samples[j - 1][1]) * f;
      m.compose(new THREE.Vector3(x, y0 - s * 0.3, z), q, scl);
      mesh.setMatrixAt(i, m);
    }
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const [x, z] = this.outlinePoint(shapeKey, a, W / 2 + off, L / 2 + off);
      railPts.push(new THREE.Vector3(x, y0 - s * 0.72, z));
    }
    const rail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts, true), 128, s * 0.46, 10, true), this.metalMaterial);
    const group = new THREE.Group();
    group.add(mesh, rail);
    return group;
  }

  buildPave(rOut, bandWidth, fromAngle) {
    const THREE = this.THREE;
    const s = clamp(bandWidth * 0.55, 0.8, 1.5);
    const step = (s * 1.12) / rOut;
    const toAngle = 1.25;
    const angles = [];
    for (let a = fromAngle + step / 2; a <= toAngle; a += step) angles.push(a, -a);
    if (!angles.length) return null;
    const mesh = new THREE.InstancedMesh(this.getGemGeometry('round'), this.accentMaterial, angles.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scl = new THREE.Vector3(s, s, s);
    const axis = new THREE.Vector3(0, 0, 1);
    const R = rOut - s * 0.14; // seat the stones into the band surface
    angles.forEach((a, i) => {
      q.setFromAxisAngle(axis, -a);
      m.compose(new THREE.Vector3(Math.sin(a) * R, Math.cos(a) * R, 0), q, scl);
      mesh.setMatrixAt(i, m);
    });
    return mesh;
  }

  buildRing(initial = false) {
    const THREE = this.THREE;
    const s = this.state;
    const group = this.ringGroup;

    // dispose previous (cached gem geometries are shared and kept)
    const cached = new Set(Object.values(this._gemCache || {}));
    group.traverse((o) => {
      if (o.geometry && !cached.has(o.geometry)) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    group.clear();

    const rIn = usSizeToInnerRadius(s.size);
    const t = BAND_THICKNESS;
    const rOut = rIn + t;
    group.add(new THREE.Mesh(this.bandGeometry(rIn, t, s.width, s.profile), this.metalMaterial));

    const head = this.buildHead(s.shape, s.carat, rOut, s.width);
    group.add(head);
    const { W, y0 } = head.userData;
    let clearAngle = (W / 2 + 0.6) / rOut;

    if (s.style === 'halo') {
      group.add(this.buildHalo(s.shape, head));
      clearAngle = (W / 2 + clamp(W * 0.17, 0.9, 1.6) + 0.9) / rOut;
    }

    if (s.style === 'three-stone') {
      const sideCarat = this.sideCarat();
      for (const dir of [1, -1]) {
        const side = this.buildHead(s.shape, sideCarat, rOut, s.width);
        const Ws = side.userData.W;
        const theta = (W / 2 + Ws / 2 + 0.45) / ((y0 + side.userData.y0) / 2);
        side.rotation.z = -dir * theta;
        group.add(side);
        clearAngle = theta + (Ws / 2 + 0.6) / rOut;
      }
    }

    if (s.pave) {
      const pave = this.buildPave(rOut, s.width, clearAngle);
      if (pave) group.add(pave);
    }

    // Frame the camera on the new bounds, keeping the user's zoom.
    const box = new THREE.Box3().setFromObject(group);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.orbit.target.copy(sphere.center);
    this.orbit.baseDist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.9;
    if (initial) this.orbit.dist = this.orbit.baseDist * this.orbit.zoom;

    this.shadow.position.set(0, box.min.y + 0.01, 0);
    this.shadow.scale.set(rOut * 2.6, s.width * 3 + 4, 1);
  }

  /* -------------------------------------------------------------- controls */

  bindControls() {
    const el = this.canvas;
    const pointers = new Map();
    let lastPinch = 0;
    const o = this.orbit;

    const interact = () => {
      this._lastInteraction = performance.now();
    };

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      interact();
    });
    el.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const p = pointers.get(e.pointerId);
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (pointers.size === 1) {
        const k = 4 / el.clientHeight;
        o.tTheta -= dx * k;
        o.tPhi = clamp(o.tPhi - dy * k, 0.08, Math.PI - 0.25);
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (lastPinch) o.tZoom = clamp(o.tZoom * (lastPinch / dist), 0.45, 2.2);
        lastPinch = dist;
      }
      interact();
    });
    const end = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) lastPinch = 0;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        o.tZoom = clamp(o.tZoom * Math.exp(e.deltaY * 0.0012), 0.45, 2.2);
        interact();
      },
      { passive: false }
    );
    el.addEventListener('dblclick', () => this.setView(0.75, 1.12, 1));

    const rotateBtn = this.querySelector('[data-action="rotate"]');
    rotateBtn?.addEventListener('click', () => {
      this.autoRotate = !this.autoRotate;
      rotateBtn.setAttribute('aria-pressed', String(this.autoRotate));
    });
    this.querySelector('[data-action="view-top"]')?.addEventListener('click', () => this.setView(o.tTheta, 0.12, 0.9));
    this.querySelector('[data-action="view-side"]')?.addEventListener('click', () => this.setView(0, Math.PI / 2 - 0.05, 1));
    this.querySelector('[data-action="snapshot"]')?.addEventListener('click', () => this.snapshot());
  }

  setView(theta, phi, zoom) {
    const o = this.orbit;
    // take the short way round
    const twoPi = Math.PI * 2;
    o.tTheta = o.theta + ((((theta - o.theta) % twoPi) + twoPi + Math.PI) % twoPi) - Math.PI;
    o.tPhi = phi;
    o.tZoom = zoom;
    this._lastInteraction = performance.now();
  }

  snapshot() {
    if (!this.renderer) return;
    this.renderer.render(this.scene, this.camera);
    const link = document.createElement('a');
    link.download = 'my-ring.png';
    link.href = this.canvas.toDataURL('image/png');
    link.click();
  }

  loop() {
    cancelAnimationFrame(this._raf);
    let last = performance.now();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tick = (now) => {
      if (!this._visible || document.hidden) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const o = this.orbit;
      const idle = !this._lastInteraction || now - this._lastInteraction > 3500;
      if (this.autoRotate && idle && !reduceMotion) o.tTheta += dt * 0.35;
      const k = 1 - Math.pow(0.0015, dt); // frame-rate independent damping
      o.theta += (o.tTheta - o.theta) * k;
      o.phi += (o.tPhi - o.phi) * k;
      o.zoom += (o.tZoom - o.zoom) * k;
      o.dist += (o.baseDist * o.zoom - o.dist) * k;

      const sp = Math.sin(o.phi);
      this.camera.position.set(
        o.target.x + o.dist * sp * Math.sin(o.theta),
        o.target.y + o.dist * Math.cos(o.phi),
        o.target.z + o.dist * sp * Math.cos(o.theta)
      );
      this.camera.lookAt(o.target);
      this.renderer.render(this.scene, this.camera);
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }
}

if (!customElements.get('ring-builder')) customElements.define('ring-builder', RingBuilder);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) document.querySelectorAll('ring-builder').forEach((el) => el.renderer && el.loop());
});

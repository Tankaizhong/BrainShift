(() => {
  const canvas = document.getElementById('bowlCanvas');
  const ctx = canvas.getContext('2d', { alpha: true });

  const prefersReducedMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    width: 0,
    height: 0,
    dpr: 1,
    radius: 150,
    cx: 0,
    cy: 0,
    angle: 0,
    speed: prefersReducedMotion ? 0.90 : 1.65, // rad/sec (~3.8s per revolution)
    tiltDeg: 22,
    count: 5200,
    running: true,
    rafId: null,
    lastTime: performance.now()
  };

  // Pre-rendered glow sprites for silky 60fps mobile rendering
  const spriteSize = 24;
  function makeGlowSprite(inner, mid, outer) {
    const c = document.createElement('canvas');
    c.width = spriteSize;
    c.height = spriteSize;
    const g = c.getContext('2d');
    const half = spriteSize * 0.5;
    const grad = g.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, inner);
    grad.addColorStop(0.28, mid);
    grad.addColorStop(0.65, outer);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, spriteSize, spriteSize);
    return c;
  }

  const spriteCyan = makeGlowSprite(
    'rgba(225, 249, 255, 1)',
    'rgba(128, 224, 255, 0.72)',
    'rgba(48, 165, 215, 0.16)'
  );
  const spriteDim = makeGlowSprite(
    'rgba(182, 224, 242, 0.92)',
    'rgba(92, 168, 200, 0.50)',
    'rgba(34, 118, 152, 0.10)'
  );
  const spriteSpark = makeGlowSprite(
    'rgba(255, 255, 255, 1)',
    'rgba(195, 245, 255, 0.85)',
    'rgba(92, 215, 255, 0.25)'
  );

  // Generate uniformly distributed particles on the lower unit hemisphere (Archimedes' theorem)
  const pCount = state.count;
  const px = new Float32Array(pCount);
  const py = new Float32Array(pCount);
  const pz = new Float32Array(pCount);
  const pSize = new Float32Array(pCount);
  const pAlpha = new Float32Array(pCount);
  const pType = new Uint8Array(pCount);
  const pPhase = new Float32Array(pCount);

  for (let i = 0; i < pCount; i++) {
    let y, theta;
    if (i < pCount * 0.085) {
      // Subtle glowing concentration near the rim lip
      const rimU = Math.random();
      y = -rimU * rimU * 0.055;
      theta = Math.random() * Math.PI * 2;
    } else {
      y = -Math.random();
      theta = Math.random() * Math.PI * 2;
    }

    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const rr = r + (Math.random() - 0.5) * 0.008;
    px[i] = rr * Math.cos(theta);
    py[i] = y;
    pz[i] = rr * Math.sin(theta);

    const rand = Math.random();
    if (rand > 0.90) {
      pType[i] = 2;
      pSize[i] = 1.45 + Math.random() * 1.15;
      pAlpha[i] = 0.72 + Math.random() * 0.28;
    } else if (rand > 0.42) {
      pType[i] = 1;
      pSize[i] = 0.95 + Math.random() * 0.95;
      pAlpha[i] = 0.44 + Math.random() * 0.40;
    } else {
      pType[i] = 0;
      pSize[i] = 0.72 + Math.random() * 0.75;
      pAlpha[i] = 0.22 + Math.random() * 0.30;
    }

    pPhase[i] = Math.random() * Math.PI * 2;
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    state.width = Math.max(1, rect.width);
    state.height = Math.max(1, rect.height);
    state.dpr = Math.min(window.devicePixelRatio || 1, 2.25);

    canvas.width = Math.round(state.width * state.dpr);
    canvas.height = Math.round(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    const maxByW = state.width * 0.41;
    const maxByH = state.height * 0.41;
    state.radius = Math.max(88, Math.min(maxByW, maxByH, 260));
    state.cx = state.width * 0.5;

    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const visualMidOffset = (1.0 - Math.sin(tiltRad)) * 0.5;
    state.cy = state.height * 0.48 - visualMidOffset * state.radius * 0.78;
  }

  window.addEventListener('resize', resize, { passive: true });
  resize();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      state.running = false;
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
    } else if (!state.running) {
      state.running = true;
      state.lastTime = performance.now();
      state.rafId = requestAnimationFrame(loop);
    }
  });

  // Orthographic projection of a point on the rotating hemisphere surface
  // lat: angle downward from rim (0 = rim, PI/2 = bottom pole)
  // localLon: azimuth fixed on the bowl wall (0 = front center at angle=0)
  function projectSurfacePoint(lat, localLon, radialScale = 0.994) {
    const R = state.radius * radialScale;
    const r = Math.cos(lat);
    const worldLon = localLon + state.angle;
    const x1 = r * Math.sin(worldLon);
    const y0 = -Math.sin(lat);
    const z1 = r * Math.cos(worldLon);

    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const cosT = Math.cos(tiltRad);
    const sinT = Math.sin(tiltRad);
    const y2 = y0 * cosT - z1 * sinT;
    const z2 = y0 * sinT + z1 * cosT;

    return {
      x: state.cx + x1 * R,
      y: state.cy - y2 * R,
      z: z2,
      z1
    };
  }

  // Build the exact closed 2D silhouette path of the tilted lower hemisphere
  function traceHemisphereSilhouette() {
    const R = state.radius;
    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const ry = Math.max(0.5, R * Math.sin(tiltRad));
    ctx.beginPath();
    // Upper (back) rim from left (-R, 0) over top to right (+R, 0)
    ctx.ellipse(state.cx, state.cy, R, ry, 0, Math.PI, Math.PI * 2, false);
    // Outer lower contour from right (+R, 0) under bottom to left (-R, 0)
    ctx.arc(state.cx, state.cy, R, 0, Math.PI, false);
    ctx.closePath();
  }

  // Draw translucent cyan aura & crisp front/back rim arcs
  function drawBowlShell(pass) {
    const R = state.radius;
    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const rx = R;
    const ry = Math.max(0.5, R * Math.sin(tiltRad));

    if (pass === 'aura') {
      const aura = ctx.createRadialGradient(
        state.cx,
        state.cy + R * 0.25,
        R * 0.1,
        state.cx,
        state.cy + R * 0.25,
        R * 1.48
      );
      aura.addColorStop(0, 'rgba(32, 116, 148, 0.15)');
      aura.addColorStop(0.52, 'rgba(18, 72, 96, 0.08)');
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(state.cx, state.cy + R * 0.25, R * 1.48, 0, Math.PI * 2);
      ctx.fill();
    } else if (pass === 'backRim') {
      ctx.save();
      ctx.strokeStyle = 'rgba(110, 226, 255, 0.50)';
      ctx.lineWidth = Math.max(1.1, R * 0.0075);
      ctx.shadowColor = 'rgba(84, 214, 255, 0.65)';
      ctx.shadowBlur = Math.max(8, R * 0.065);
      ctx.beginPath();
      ctx.ellipse(state.cx, state.cy, rx, ry, 0, Math.PI, Math.PI * 2, false);
      ctx.stroke();
      ctx.restore();
    } else if (pass === 'frontShell') {
      ctx.save();
      // Front lip (0 -> PI: right -> bottom/front -> left)
      ctx.strokeStyle = 'rgba(110, 226, 255, 0.58)';
      ctx.lineWidth = Math.max(1.1, R * 0.0075);
      ctx.shadowColor = 'rgba(84, 214, 255, 0.78)';
      ctx.shadowBlur = Math.max(8, R * 0.065);
      ctx.beginPath();
      ctx.ellipse(state.cx, state.cy, rx, ry, 0, 0, Math.PI, false);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(190, 245, 255, 0.24)';
      ctx.lineWidth = Math.max(0.7, R * 0.004);
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.ellipse(state.cx, state.cy, rx * 0.996, Math.max(0.4, ry * 0.996), 0, 0, Math.PI, false);
      ctx.stroke();

      // Outer lower bowl silhouette arc seamlessly connecting rim tips
      ctx.strokeStyle = 'rgba(112, 222, 255, 0.26)';
      ctx.lineWidth = Math.max(1.6, R * 0.012);
      ctx.shadowColor = 'rgba(64, 198, 255, 0.50)';
      ctx.shadowBlur = Math.max(11, R * 0.085);
      ctx.beginPath();
      ctx.arc(state.cx, state.cy, R * 0.998, 0, Math.PI, false);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Arrow half-height (in latitude radians) at normalized longitudinal position u in [-1, 1]
  function arrowHalfLat(u) {
    const neckU = 0.28;
    const shaftHalf = 0.056;
    const headHalf = 0.132;
    if (u <= neckU) return shaftHalf;
    const t = Math.min(1, (u - neckU) / (1 - neckU));
    return headHalf * (1 - t);
  }

  // Exact worldLon magnitude in (0, PI) where a point at latitude `lat` crosses
  // the true camera-space silhouette boundary z2 = 0 (NOT z1 = 0!)
  function silhouetteLon(lat) {
    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const c = Math.tan(lat) * Math.tan(tiltRad);
    if (c >= 1) return 0;
    if (c <= -1) return Math.PI;
    return Math.acos(c);
  }

  // Clamp a sample latitude's azimuth offset onto the exact visible side (front z2>=0 / back z2<0)
  function clampLonToSide(lat, localLon, isBack) {
    const wSil = silhouetteLon(lat);
    // Normalize worldLon = localLon + state.angle into (-PI, PI]
    let w = localLon + state.angle;
    w = ((w + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const absW = Math.abs(w);
    if (isBack) {
      if (absW < wSil) w = (w >= 0 ? 1 : -1) * wSil;
    } else {
      if (absW > wSil) w = (w >= 0 ? 1 : -1) * wSil;
    }
    return w - state.angle;
  }

  // Collect contiguous u intervals inside [-1, 1] where ANY part of the arrow cross-section
  // (top or bottom latitude) lies on the requested camera-space side (front z2>=0 / back z2<0).
  function getVisibleSpan(centerLat, halfArc, isBack) {
    const checkCount = 120;
    let uMin = null;
    let uMax = null;
    for (let i = 0; i <= checkCount; i++) {
      const u = -1 + 2 * (i / checkCount);
      const h = arrowHalfLat(u);
      const topZ = projectSurfacePoint(centerLat - h, u * halfArc).z;
      const botZ = projectSurfacePoint(centerLat + h, u * halfArc).z;
      const visible = isBack ? (topZ < 0 || botZ < 0) : (topZ >= 0 || botZ >= 0);
      if (visible) {
        if (uMin === null) uMin = u;
        uMax = u;
      }
    }
    if (uMin === null || uMax - uMin < 1e-4) return null;
    return [uMin, uMax];
  }

  // Draw glowing golden pointer wrapped onto the true 3D curved bowl wall.
  // Split at the EXACT camera-space silhouette z2 = 0 (cos(w) = tan(lat)*tan(tilt))
  // so the arrow hugs the outer cyan contour seamlessly with ZERO fold or misalignment!
  function drawRotatingArrow(side) {
    const R = state.radius;
    const centerLat = 0.45;
    const halfArc = 0.34;
    const neckU = 0.28;
    const isBack = side === 'back';
    const span = getVisibleSpan(centerLat, halfArc, isBack);
    if (!span) return;

    const [uStart, uEnd] = span;
    const tailPt = projectSurfacePoint(centerLat, -halfArc);
    const tipPt = projectSurfacePoint(centerLat, halfArc);
    const opacity = isBack ? 0.80 : 0.92;

    // Sample densely across [uStart, uEnd], duplicating neckU for crisp arrowhead shoulder
    const us = [uStart];
    const totalSegs = 36;
    for (let i = 1; i < totalSegs; i++) {
      const u = uStart + (uEnd - uStart) * (i / totalSegs);
      if (u < neckU - 1e-4 || u > neckU + 1e-4) us.push(u);
    }
    if (uStart < neckU && uEnd > neckU) {
      us.push(neckU - 1e-4, neckU + 1e-4);
    }
    us.push(uEnd);
    us.sort((a, b) => a - b);

    const topPts = [];
    const botPts = [];
    for (let i = 0; i < us.length; i++) {
      const u = us[i];
      const h = arrowHalfLat(u);
      const latT = centerLat - h;
      const latB = centerLat + h;
      const rawLon = u * halfArc;
      const lonT = clampLonToSide(latT, rawLon, isBack);
      const lonB = clampLonToSide(latB, rawLon, isBack);
      topPts.push(projectSurfacePoint(latT, lonT));
      botPts.push(projectSurfacePoint(latB, lonB));
    }

    ctx.save();
    traceHemisphereSilhouette();
    ctx.clip();

    // One continuous silky-smooth fill polygon (zero seams, zero fold, exact silhouette edge)
    ctx.beginPath();
    ctx.moveTo(topPts[0].x, topPts[0].y);
    for (let i = 1; i < topPts.length; i++) {
      ctx.lineTo(topPts[i].x, topPts[i].y);
    }
    for (let i = botPts.length - 1; i >= 0; i--) {
      ctx.lineTo(botPts[i].x, botPts[i].y);
    }
    ctx.closePath();

    ctx.shadowColor = isBack ? 'rgba(255, 200, 68, 0.72)' : 'rgba(255, 206, 76, 0.90)';
    ctx.shadowBlur = Math.max(12, R * (isBack ? 0.08 : 0.105));
    const fillGrad = ctx.createLinearGradient(tailPt.x, tailPt.y, tipPt.x, tipPt.y);
    fillGrad.addColorStop(0, `rgba(255, 220, 108, ${(0.52 * opacity).toFixed(3)})`);
    fillGrad.addColorStop(0.55, `rgba(255, 228, 128, ${(0.76 * opacity).toFixed(3)})`);
    fillGrad.addColorStop(1, `rgba(255, 238, 160, ${(0.92 * opacity).toFixed(3)})`);
    ctx.fillStyle = fillGrad;
    ctx.fill();

    ctx.restore();
  }

  function render(now) {
    const dt = Math.min(0.15, Math.max(0.001, (now - state.lastTime) / 1000));
    state.lastTime = now;
    const timeSec = now * 0.001;

    state.angle += state.speed * dt;

    ctx.clearRect(0, 0, state.width, state.height);

    drawBowlShell('aura');
    drawBowlShell('backRim');

    const R = state.radius;
    const cx = state.cx;
    const cy = state.cy;
    const cosA = Math.cos(state.angle);
    const sinA = Math.sin(state.angle);
    const tiltRad = (state.tiltDeg * Math.PI) / 180;
    const cosT = Math.cos(tiltRad);
    const sinT = Math.sin(tiltRad);
    const sizeScale = Math.max(0.75, Math.min(1.38, R / 155));

    const drawParticleLayer = (frontSide) => {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (let i = 0; i < pCount; i++) {
        const x0 = px[i];
        const y0 = py[i];
        const z0 = pz[i];

        const x1 = x0 * cosA + z0 * sinA;
        const z1 = -x0 * sinA + z0 * cosA;
        const z2 = y0 * sinT + z1 * cosT;
        if (frontSide ? z2 < 0 : z2 >= 0) continue;

        const y2 = y0 * cosT - z1 * sinT;
        const screenX = cx + x1 * R;
        const screenY = cy - y2 * R;

        // Purely 2D radial limb brightening (preserves front/back ambiguity)
        const r2d = Math.sqrt(x1 * x1 + y2 * y2);
        const rimBoost = 0.85 + 0.48 * Math.pow(Math.min(1, r2d), 3.0);
        const twinkle = 0.88 + 0.12 * Math.sin(timeSec * 3.1 + pPhase[i]);

        const alpha = pAlpha[i] * rimBoost * twinkle;
        if (alpha <= 0.02) continue;
        ctx.globalAlpha = Math.min(0.95, alpha);

        const drawSize = pSize[i] * sizeScale * 2.05;
        const half = drawSize * 0.5;
        const t = pType[i];
        const sprite = t === 2 ? spriteSpark : (t === 1 ? spriteCyan : spriteDim);
        ctx.drawImage(sprite, screenX - half, screenY - half, drawSize, drawSize);
      }

      ctx.restore();
    };

    // True 3D painter's order:
    // 1. Back half particles -> 2. Back arrow slices -> 3. Front half particles -> 4. Front rim -> 5. Front arrow slices
    drawParticleLayer(false);
    drawRotatingArrow('back');
    drawParticleLayer(true);
    drawBowlShell('frontShell');
    drawRotatingArrow('front');
  }

  function loop(now) {
    if (!state.running) {
      state.rafId = null;
      return;
    }
    render(now);
    state.rafId = requestAnimationFrame(loop);
  }

  state.rafId = requestAnimationFrame(loop);
})();

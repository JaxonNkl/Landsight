/* Editorial terrain view. Report calculations and source interpretation stay in app.js. */
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rgb = a => 'rgb(' + a.map(Math.round).join(',') + ')';
const random = (x, y) => {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function rasterImage(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  return { pixels: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
}

export function mount(host, report, options) {
  const find = id => host.querySelector("#atlas-" + id);
  const { t, gray, photo, solar, today, name, openDetails, layerNote } = options;
  const canvas = find("canvas"), ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const status = find("status"), clock = find("clock"), date = find("date"), time = find("time");
  const hour = find("hour"), solarLabel = find("solar"), history = find("history"), year = find("year");
  const yearOutput = find("year-out"), title = find("note-title"), note = find("note-text"), detail = find("detail"), sound = find("sound");
  const buttons = [...host.querySelectorAll("[data-atlas]")];
  const listeners = new AbortController();
  const listen = (target, event, fn) => target.addEventListener(event, fn, { signal: listeners.signal });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const Audio = window.AudioContext || window.webkitAudioContext;
  let mode = "land", elevation, mesh = [], currentPhoto, photoPending = false, photoFailed = false;
  let hazard, flooded, hazardRequested = false, hazardPending = false, dead = false, queued = 0, frame = 0, drawnMinutes = 930, terrainFailed = false;
  let audio, oscillators, gain, soundOn = false, soundFailed = false;
  const photos = new Map();
  const years = report.years;
  const parcel = () => report.parcel?.ring?.length > 2 ? report.parcel : null;

  date.value = today();
  date.min = "1900-01-01";
  date.max = "2100-12-31";
  time.value = String(drawnMinutes);
  year.max = String(years.length - 1);
  year.value = year.max;
  year.disabled = years.length < 2;
  sound.disabled = false;
  sound.hidden = !Audio;
  sound.setAttribute("aria-pressed", "false");
  sound.textContent = "♪";
  find("location").textContent = name();
  clock.hidden = true;
  history.hidden = true;
  status.hidden = false;

  function elevationAt(x, y) {
    const n = report.px;
    return elevation[Math.min(n - 1, Math.floor(y * n)) * n + Math.min(n - 1, Math.floor(x * n))];
  }
  const extent = Math.max(1, report.bounds[2] - report.bounds[0]);
  const relief = Math.min(.81, (report.dem.max - report.dem.min) / extent * 3.2);
  const terrain = (x, y) => .035 + elevationAt(x, y) / 255 * relief;
  const grid = 68;
  function prepare(data) {
    if (data.length !== report.px ** 2) throw new Error("Unexpected terrain size");
    elevation = data;
    const step = 1 / grid;
    mesh = Array.from({ length: grid * grid }, (_, i) => {
      const x = (i % grid) * step, y = Math.floor(i / grid) * step;
      const corners = [[x, y], [x + step, y], [x + step, y + step], [x, y + step]].map(([a, b]) => [a, b, terrain(a, b)]);
      const mx = x + step / 2, my = y + step / 2;
      return { mx, my, corners, center: terrain(mx, my), noise: random(x, y),
        sx: (corners[1][2] - corners[0][2]) * grid, sy: (corners[3][2] - corners[0][2]) * grid };
    }).sort((a, b) => (a.my - a.mx) - (b.my - b.mx));
  }

  function imagePixel(image, x, y) {
    const i = (Math.floor(y * image.height) * image.width + Math.floor(x * image.width)) * 4;
    return [image.pixels[i], image.pixels[i + 1], image.pixels[i + 2]];
  }

  function shape(points, fill, stroke, width = 1) {
    ctx.beginPath();
    points.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
  }

  function paint() {
    if (dead) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const [altitude, azimuth] = solar(date.value, drawnMinutes);
    const daylight = clamp((altitude + 8) / 51, 0, 1);
    const dusk = clamp(1 - Math.abs(altitude - 4) / 25, 0, 1);
    const backdrop = ctx.createLinearGradient(0, 0, w * .95, h * .93);
    backdrop.addColorStop(0, rgb(mix([18, 24, 41], [49, 56, 69], daylight)));
    backdrop.addColorStop(.56, rgb(mix([42, 43, 65], [111, 102, 109], daylight)));
    backdrop.addColorStop(1, rgb(mix([30, 39, 51], [147, 105, 108], dusk * .64 + daylight * .25)));
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, w, h);
    if (altitude >= -4 && (mode === "land" || mode === "sun")) {
      const x = w * (.48 + clamp((azimuth - 45) / 275, 0, 1) * .41);
      const y = h * (.39 - clamp(altitude / 70, -.05, 1) * .29);
      const radius = Math.min(w, h) * .056;
      const glow = ctx.createRadialGradient(x, y, radius * .35, x, y, radius * 4.7);
      glow.addColorStop(0, "rgba(255,194,130,.55)");
      glow.addColorStop(1, "rgba(255,162,114,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = rgb(mix([255, 159, 112], [255, 224, 170], daylight));
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 440; i++) {
      ctx.fillStyle = 'rgba(255,235,210,' + (random(i, 4) * .15) + ')';
      ctx.fillRect(random(i, 5) * w, random(i, 8) * h, 1, 1);
    }
    if (!elevation) return;

    const wide = w > 620, width = w * (wide ? .60 : .73), depth = h * (wide ? .25 : .18), lift = h * .45;
    const project = (x, y, z = 0) => [w * (wide ? .625 : .51) + (x + y - 1) * width * .60, h * (wide ? .60 : .56) + (y - x) * depth - z * lift];
    const ground = (x, y, z = 0) => project(x, y, terrain(x, y) + z);
    const direction = azimuth * Math.PI / 180, lx = Math.sin(direction), ly = -Math.cos(direction);
    for (const side of [0, 1]) {
      for (let i = 0; i < grid; i++) {
        const a = i / grid, b = (i + 1) / grid;
        const hiA = side ? ground(0, a) : ground(a, 1), hiB = side ? ground(0, b) : ground(b, 1);
        const loA = side ? project(0, a, -.095) : project(a, 1, -.095), loB = side ? project(0, b, -.095) : project(b, 1, -.095);
        const color = side ? "#544450" : "#756064";
        shape([hiA, hiB, loB, loA], color, color);
        for (const z of [-.074, -.046, -.016]) {
          const p = side ? project(0, a, z) : project(a, 1, z), q = side ? project(0, b, z) : project(b, 1, z);
          ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.strokeStyle = "rgba(255,216,182,.26)"; ctx.stroke();
        }
      }
    }
    for (const tile of mesh) {
      const { mx, my, corners, center, noise, sx, sy } = tile;
      const shade = clamp(.58 + daylight * .44 - (lx * sx + ly * sy) * daylight * .65, .40, 1.19);
      const img = currentPhoto ? imagePixel(currentPhoto, mx, my) : null;
      const vegetation = img ? img[1] - img[0] : 0;
      let color = mix([70, 107, 93], [221, 178, 130], clamp(center * .84 + noise * .12 - vegetation * .013, 0, 1));
      let marked = 0;
      if (mode === "water" && (hazard || flooded)) {
        // Keep features narrower than a display cell visible in the overview.
        const n = report.px, x = Math.floor(mx * n), y = Math.floor(my * n);
        const rad = Math.floor(n / (grid * 2));
        for (let row = Math.max(0, y - rad); row <= Math.min(n - 1, y + rad) && marked < 2; row++) {
          for (let col = Math.max(0, x - rad); col <= Math.min(n - 1, x + rad); col++) {
            const index = row * n + col;
            if (flooded?.[index] > 32) { marked = 2; break; }
            if (hazard?.[index] > 32) marked = 1;
          }
        }
      }
      if (mode === "history" && img) color = mix(img, [164, 148, 130], .12);
      if (mode === "sun" && shade > .72) color = mix(color, [247, 185, 116], (shade - .72) * .9);
      if (mode === "planning") color = mix(color, [165, 152, 137], .30);
      const tone = marked ? (marked === 2 ? "#7697ff" : "#6ccbea") : rgb(color.map((v, i) => clamp(v * (mode === "history" ? 1 : shade) + [18, 11, 16][i] * (1 - daylight), 0, 255)));
      const polygon = corners.map(q => project(...q));
      shape(polygon, tone, tone, .59);
      if (!marked && mode !== "history" && Math.floor(center * 31) !== Math.floor(corners[0][2] * 31)) {
        ctx.beginPath();ctx.moveTo(...polygon[0]);ctx.lineTo(...polygon[3]);ctx.strokeStyle="rgba(255,231,194,.22)";ctx.lineWidth=.65;ctx.stroke();
      }
    }
    const p = parcel();
    ctx.save();
    ctx.shadowColor = "#ffdb9e";
    ctx.shadowBlur = 9;
    if (p) shape(p.ring.map(([x, y]) => ground(clamp(x / report.px, 0, 1), clamp(y / report.px, 0, 1), .009)), "rgba(255,213,153,.26)", "#ffebbb", 1.6);
    ctx.restore();

    const [px, py] = ground(...report.pin.map(v => clamp(v, 0, 1)), .01);
    const line = py - (wide ? 40 : 30);
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, line); ctx.strokeStyle = "#fff0c8"; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = "#ffdfaa"; ctx.beginPath(); ctx.arc(px, line, 3, 0, Math.PI * 2); ctx.fill();
    ctx.font = "600 12px system-ui";
    const label = p && (p.number || p.id) ? t("atlas.parcel", { id: p.number || p.id }) : t("atlas.pin");
    const tw = Math.min(w - 26, ctx.measureText(label).width), tx = clamp(px + 9, 10, w - tw - 12);
    ctx.fillStyle = "#222631"; ctx.fillRect(tx - 4, line - 10, tw + 8, 21);
    ctx.fillStyle = "#fff1d2"; ctx.fillText(label, tx, line + 4, tw);
  }

  const draw = () => {
    if (dead || queued) return;
    queued = requestAnimationFrame(() => { queued = 0; paint(); });
  };

  function refresh() {
    if (dead) return;
    if (mode === "water") readHazard();
    const extra = layerNote(mode);
    const text = mode === "water" ? (hazardPending ? t("atlas.loading")
      : hazard && flooded ? extra.text || t("atlas.waterSource")
      : hazard || flooded ? t("atlas.waterPartial") : t("atlas.waterMissing"))
      : mode === "history" && photoPending ? t("atlas.loading")
      : mode === "history" && photoFailed ? t("atlas.historyFailed")
      : mode === "planning" ? extra.text || t("atlas.planningMissing")
      : t("atlas." + mode + "Note");
    title.textContent = t("atlas." + mode + "Title");
    if (note.textContent !== text) note.textContent = text;
    detail.hidden = !extra.open;
    find("water-legend").hidden = mode !== "water" || (!hazard && !flooded);
    find("hazard-key").hidden = !hazard;
    find("flooded-key").hidden = !flooded;
    canvas.setAttribute("aria-label", t("atlas.scene", { name: name() }));
    sound.setAttribute("aria-label", t(soundFailed ? "atlas.soundFailed" : soundOn ? "atlas.soundOff" : "atlas.soundOn"));
    if (!elevation) status.textContent = t(terrainFailed ? "atlas.failed" : "atlas.loading");
    updateTimeLabels();
    if (oscillators && soundOn) {
      const base = mode === "water" ? 87.31 : mode === "sun" ? 110 : 98;
      oscillators.forEach((voice, i) => voice.frequency.setTargetAtTime(base * [1, 1.5, 2][i], audio.currentTime, .55));
    }
    draw();
  }

  function readHazard() {
    if (!report.isok || hazardRequested) return;
    hazardRequested = hazardPending = true;
    Promise.allSettled([gray("isok_haz.png"), gray("isok_hist.png")]).then(([zones, events]) => {
      const valid = result => result.status === "fulfilled" && result.value.length === report.px ** 2 ? result.value : null;
      hazard = valid(zones);
      flooded = valid(events);
      hazardPending = false;
      refresh();
    });
  }

  function choosePhoto(index) {
    const selected = years[index].year;
    const pending = photos.get(selected) || photo("rgb_" + selected + ".jpg").then(rasterImage);
    photos.set(selected, pending);
    photoFailed = false;
    photoPending = true;
    pending.then(image => {
      if (selected === years[mode === "history" ? Number(year.value) : years.length - 1].year) {
        currentPhoto = image; photoPending = false; photoFailed = false; refresh();
      }
    }, () => {
      photos.delete(selected);
      if (selected === years[mode === "history" ? Number(year.value) : years.length - 1].year) {
        photoPending = false; photoFailed = true; refresh();
      }
    });
  }

  function updateTimeLabels() {
    const minutes = Number(time.value), [altitude] = solar(date.value, minutes);
    const display = new Intl.NumberFormat(options.locale(), { maximumFractionDigits: 0 });
    hour.value = String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
    time.setAttribute("aria-valuetext", hour.value);
    solarLabel.textContent = altitude > 0 ? t("atlas.sunAbove", { angle: display.format(altitude) }) : t("atlas.sunBelow");
  }

  function changeLight() {
    updateTimeLabels();
    const target = Number(time.value);
    cancelAnimationFrame(frame);
    if (reduced.matches) { drawnMinutes = target; draw(); return; }
    const previous = drawnMinutes, start = performance.now();
    const tick = now => {
      const proportion = Math.min(1, (now - start) / 210);
      drawnMinutes = previous + (target - previous) * (1 - (1 - proportion) ** 3);
      draw();
      if (proportion < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function updateYear() {
    const index = Number(year.value);
    yearOutput.value = String(years[index].year);
    year.setAttribute("aria-valuetext", yearOutput.value);
    currentPhoto = null;
    choosePhoto(index);
    refresh();
  }

  function changeMode(button) {
    const previous = mode;
    mode = button.dataset.atlas;
    buttons.forEach(item => item.setAttribute("aria-pressed", item === button));
    clock.hidden = (mode !== "land" && mode !== "sun") || !elevation;
    history.hidden = mode !== "history" || !elevation;
    if (mode === "history") updateYear();
    else if (previous === "history") { currentPhoto = null; choosePhoto(years.length - 1); }
    refresh();
  }

  async function toggleSound() {
    if (!Audio || soundFailed) return;
    try {
      if (!audio) {
        audio = new Audio();
        gain = audio.createGain();
        gain.gain.value = 0;
        gain.connect(audio.destination);
        oscillators = [.55, .27, .13].map(volume => {
          const voice = audio.createOscillator(), level = audio.createGain();
          voice.frequency.value = 98;
          level.gain.value = volume;
          voice.connect(level).connect(gain);
          voice.start();
          return voice;
        });
      }
      const on = !soundOn;
      if (on) await audio.resume();
      if (dead) return;
      soundOn = on;
      gain.gain.setTargetAtTime(on ? .053 : 0, audio.currentTime, .16);
      sound.setAttribute("aria-pressed", on);
    } catch {
      soundFailed = true;
      sound.disabled = true;
    }
    refresh();
  }

  buttons.forEach(button => listen(button, "click", () => changeMode(button)));
  listen(time, "input", changeLight);
  listen(date, "input", () => { if (date.validity.valid && date.value) changeLight(); });
  listen(year, "input", updateYear);
  listen(detail, "click", () => openDetails(mode, Number(year.value)));
  listen(sound, "click", toggleSound);
  listen(document, "visibilitychange", () => {
    if (audio && soundOn) {
      if (document.hidden) audio.suspend().catch(() => {});
      else audio.resume().catch(() => {});
    }
  });
  buttons.forEach(button => { button.disabled = true; });
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  gray("dem.png").then(data => {
    if (dead) return;
    prepare(data);
    status.hidden = true;
    clock.hidden = false;
    buttons.forEach(button => { button.disabled = false; });
    choosePhoto(years.length - 1);
    refresh();
  }).catch(() => { terrainFailed = true; refresh(); });
  refresh();
  return {
    refresh,
    destroy() {
      dead = true;
      listeners.abort();
      observer.disconnect();
      cancelAnimationFrame(queued);
      cancelAnimationFrame(frame);
      if (audio) audio.close().catch(() => {});
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
}

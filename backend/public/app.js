/* Map hardening: OSM rejects tile requests without a Referer; also report when tiles/Leaflet fail to load. */
if (typeof L === "undefined") {
  addEventListener("DOMContentLoaded", () =>
    setTimeout(
      () =>
        toast(
          "Map library could not load. Check your internet connection and reload.",
        ),
      500,
    ),
  );
} else {
  const _tl = L.tileLayer;
  let bad = 0;
  L.tileLayer = function (u, o = {}) {
    /* Swap OpenStreetMap for Google when a key is set and Google loaded; this covers every map in the app. */
    if (
      u.includes("openstreetmap") &&
      !gmFailed &&
      window.google?.maps?.Map &&
      L.gridLayer.googleMutant
    )
      return L.gridLayer.googleMutant({ type: "roadmap", maxZoom: 19 });
    const t = _tl.call(L, u, {
      referrerPolicy: "strict-origin-when-cross-origin",
      crossOrigin: true,
      ...o,
    });
    t.on("tileerror", () => {
      if (++bad === 4)
        toast(
          "Map tiles are not loading. Check internet and reload (Ctrl+F5).",
        );
    });
    return t;
  };
}
/* Google Maps loader. The key comes from /maps-config.js (backend .env). Without it, OpenStreetMap is used. */
let gmFailed = false;
window.gm_authFailure = () => {
  gmFailed = true;
  toast("Google Maps rejected the API key. Using OpenStreetMap.");
  render();
};
function loadGoogleMaps() {
  const key = window.GOOGLE_MAPS_API_KEY;
  if (!key) return Promise.resolve();
  return new Promise((done) => {
    const giveUp = setTimeout(done, 8000),
      end = () => {
        clearTimeout(giveUp);
        done();
      };
    window.gmReady = async () => {
      try {
        await google.maps.importLibrary("core");
        await google.maps.importLibrary("maps");
      } catch {
        gmFailed = true;
      }
      end();
    };
    const s = document.createElement("script");
    s.async = true;
    s.onerror = end;
    s.src =
      "https://maps.googleapis.com/maps/api/js?loading=async&callback=gmReady&key=" +
      encodeURIComponent(key);
    document.head.append(s);
  });
}
let U = null;
const $ = (s) => document.querySelector(s),
  M = $("#m");
const toast = (t) => {
  const e = $("#msg");
  e.textContent = t;
  e.style.display = "block";
  setTimeout(() => (e.style.display = "none"), 3500);
};
async function api(p, o = {}) {
  const f = o.body instanceof FormData;
  const r = await fetch("/api" + p, {
    method: o.method || (o.body ? "POST" : "GET"),
    credentials: "include",
    headers: o.body && !f ? { "Content-Type": "application/json" } : {},
    body: o.body ? (f ? o.body : JSON.stringify(o.body)) : undefined,
  });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && U && !p.startsWith("/auth/")) {
      U = null;
      go("login");
      render();
      j.error = "Session expired. Please log in again.";
    }
    const e = new Error(j.error || "Request failed");
    e.data = j;
    throw e;
  }
  return j;
}
const run = async (fn) => {
  try {
    await fn();
  } catch (e) {
    toast(
      e.message +
        (e.data?.fields
          ? ": " + Object.values(e.data.fields).flat().join(", ")
          : ""),
    );
  }
};
const H = (h, ev = {}) => {
  const d = document.createElement("div");
  d.innerHTML = h;
  const e = d.firstElementChild;
  for (const [k, fn] of Object.entries(ev))
    e.querySelectorAll(k).forEach((x) => (x.onclick = () => run(() => fn(x))));
  return e;
};
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const val = (e, id) => e.querySelector("#" + id).value;
const dl = (path) => (location.href = "/api" + path);
const CATS = {
  PLASTIC: "Plastic",
  FOOD: "Food",
  TEXTILE: "Textile",
  RELIGIOUS: "Religious",
  MEDICAL: "Medical",
  HAZARDOUS: "Hazardous",
  MIXED: "Mixed",
  OTHER: "Other",
};
const IC = {
  home: "🏠",
  report: "📸",
  mine: "📋",
  map: "🗺️",
  groups: "👥",
  campaigns: "🌿",
  certs: "🏅",
  notes: "🔔",
  admin: "🛡️",
  liveproof: "🛰️",
  lpadmin: "✅",
  login: "🔑",
  register: "✨",
};
const routes = {};
const go = (r) => (location.hash = r);
function nav() {
  const u = U
    ? [
        ["home", "Home"],
        ["report", "Report"],
        ["map", "Map"],
      ]
    : [
        ["login", "Login"],
        ["register", "Register"],
      ];
  const cur = location.hash.slice(1) || "home";
  $("#nav").innerHTML =
    u
      .map(
        ([k, l]) =>
          `<a href="#${k}" class="${cur === k ? "on" : ""}"><i>${IC[k] || "•"}</i><span>${l}</span></a>`,
      )
      .join("") + (U ? `<a id="lo"><i>🚪</i><span>Logout</span></a>` : "");
  if (U)
    $("#lo").onclick = () =>
      run(async () => {
        await api("/auth/logout", { method: "POST", body: {} });
        U = null;
        go("login");
        render();
      });
}
async function render() {
  nav();
  M.innerHTML = "";
  const r = location.hash.slice(1) || (U ? "home" : "login");
  M.className = ["login", "register", "forgot"].includes(r) ? "narrow" : "";
  window.scrollTo(0, 0);
  if (!U && !["login", "register"].includes(r)) return go("login");
  const f = routes[r];
  if (f)
    await run(async () => {
      const el = await f();
      if (U && r !== "home" && !["login", "register", "forgot"].includes(r))
        M.append(H(`<a class="b a sm backhome" href="#home">← Home</a>`));
      M.append(el);
    });
}
addEventListener("hashchange", render);
const form = (title, fields, btn, fn, extra = "") =>
  H(
    `<div class="c"><h2>${title}</h2>${fields.map(([id, l, t = "text", x = ""]) => (t === "select" ? `<label>${l}<select id="${id}">${x}</select></label>` : t === "area" ? `<label>${l}<textarea id="${id}" rows="3"></textarea></label>` : `<label>${l}<input id="${id}" type="${t}" ${x}></label>`)).join("")}<button id="go">${btn}</button> ${extra}</div>`,
    { "#go": async (b) => fn(b.closest(".c")) },
  );
routes.login = () =>
  form(
    "Login",
    [
      ["email", "Email", "email"],
      ["pw", "Password", "password"],
    ],
    "Login",
    async (e) => {
      U = (
        await api("/auth/login", {
          body: { email: val(e, "email"), password: val(e, "pw") },
        })
      ).user;
      go("home");
      render();
    },
    `<a href="#register">Create account</a> · <a href="#forgot">Forgot password</a>`,
  );
routes.register = () =>
  form(
    "Create account",
    [
      ["name", "Full name"],
      ["email", "Email", "email"],
      ["mobile", "Mobile"],
      ["district", "District"],
      ["org", "Organization (optional)"],
      ["pw", "Password (10+ chars, letters and a number)", "password"],
    ],
    "Register",
    async (e) => {
      U = (
        await api("/auth/register", {
          body: {
            fullName: val(e, "name"),
            email: val(e, "email"),
            mobile: val(e, "mobile") || undefined,
            district: val(e, "district") || undefined,
            organization: val(e, "org") || undefined,
            password: val(e, "pw"),
          },
        })
      ).user;
      go("home");
      render();
    },
  );
routes.forgot = () =>
  form(
    "Reset password",
    [["email", "Email", "email"]],
    "Send reset link",
    async (e) => {
      await api("/auth/forgot-password", { body: { email: val(e, "email") } });
      toast("If the account exists, a reset link was sent.");
    },
  );
routes.home = async () => {
  const s = await api("/users/me/stats");
  const adm = U.role === "ADMINISTRATOR";
  const T = [
    ["report", "📸", "Report garbage", "Live photo + GPS"],
    ["liveproof", "🛰️", "LiveProof", "Verified evidence"],
    ["mine", "📋", "My reports", "Track status"],
    ["map", "🗺️", "Pollution map", "Reports & hotspots"],
    ["groups", "👥", "Groups", "Join or lead"],
    ["campaigns", "🌿", "Campaigns", "Clean-up drives"],
    ["certs", "🏅", "Certificates", "Download PDF"],
    ["notes", "🔔", "Notifications", "Alerts & settings"],
    ...(adm
      ? [
          ["admin", "🛡️", "Admin", "Review & analytics"],
          ["lpadmin", "✅", "Evidence review", "LiveProof admin"],
        ]
      : []),
  ];
  const e =
    H(`<div><div class="c"><h2>Welcome, ${esc(U.profile?.fullName)}</h2><span class="t">${U.role.replace("_", " ")}</span></div>
 <div class="g stats">${[
   ["reports", "Reports"],
   ["groups", "Groups"],
   ["campaigns", "Campaigns"],
   ["volunteerHours", "Volunteer hours"],
   ["certificates", "Certificates"],
 ]
   .map(([k, l]) => `<div class="c"><b>${s[k]}</b>${l}</div>`)
   .join("")}</div>
 <h3>All options</h3><div class="tiles">${T.map(([k, i, t, d]) => `<a class="tile" href="#${k}"><span class="ti">${i}</span><b>${t}</b><small>${d}</small></a>`).join("")}<a class="tile" href="/verify.html" target="_blank" rel="noopener"><span class="ti">🔎</span><b>Verify certificate</b><small>Public check</small></a><a class="tile out" id="tlo" href="#login"><span class="ti">🚪</span><b>Logout</b><small>Sign out</small></a></div></div>`);
  e.querySelector("#tlo").onclick = (ev) => {
    ev.preventDefault();
    run(async () => {
      await api("/auth/logout", { method: "POST", body: {} });
      U = null;
      go("login");
      render();
    });
  };
  return e;
};
routes.report = () => {
  let lastAcc = 0,
    liveShot = false,
    pos = null,
    file = null,
    stream = null,
    facing = "environment",
    watch = null,
    manual = false,
    map,
    mk,
    circ;
  const geo = navigator.geolocation,
    GO = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
  const stopStream = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };
  const stopGPS = () => {
    if (watch != null) {
      geo?.clearWatch(watch);
      watch = null;
    }
  };
  addEventListener(
    "hashchange",
    () => {
      stopStream();
      stopGPS();
    },
    { once: true },
  );
  const e = H(
    `<div>
 <div class="c"><h2>Report garbage</h2><p class="sub">Take a live photo at the spot. Your location is pinned automatically when you capture.</p>
  <div class="cam"><video id="vid" playsinline muted autoplay hidden></video><img id="shot" alt="Captured photo" hidden><span class="live" id="live" hidden>LIVE</span>
   <div class="ph" id="ph"><span class="ic">📷</span><p>No photo yet. Open the camera to begin.</p></div></div>
  <div class="bar" id="b0"><button id="open">📷 Open live camera</button><button class="a file" type="button">🖼️ Upload from gallery<input id="gal" type="file" accept="image/jpeg,image/png,image/webp"></button></div>
  <div class="bar" id="b1" hidden><button class="a" id="flip">🔄 Switch camera</button><button class="shutter" id="snap" aria-label="Capture photo"></button><button class="a" id="shut">✕ Close camera</button></div>
  <div class="bar" id="b2" hidden><button class="a" id="retake">↺ Retake photo</button></div>
  <span class="chip wait" id="gs">📍 Waiting for location…</span> <a class="b a sm" href="#liveproof" style="margin-left:6px">🛰️ LiveProof verified evidence</a></div>
 <div class="c"><h3 style="margin-top:0">Pinned location</h3><p class="sub">Drag the pin or tap the map to correct it.</p><div id="map"></div></div>
 <div class="c"><h3 style="margin-top:0">Details</h3>
  <label>Category<select id="cat">${Object.entries(CATS)
    .map(([k, v]) => `<option value="${k}">${v}</option>`)
    .join("")}</select></label>
  <label>Waste volume: <span id="vl">1</span> of 5<input id="vol" type="range" min="1" max="5" value="1"></label>
  <label>Address / landmark<input id="addr" maxlength="300" placeholder="Near the bridge, east bank…"></label>
  <label>Description<textarea id="desc" rows="3" maxlength="1000"></textarea></label>
  <button class="big" id="go">Submit report</button></div></div>`,
    {
      "#open": async () => openCam(),
      "#flip": async () => {
        facing = facing === "environment" ? "user" : "environment";
        await openCam();
      },
      "#shut": () => closeCam(),
      "#snap": () => snap(),
      "#retake": async () => {
        reset();
        await openCam();
      },
      "#go": async () => {
        if (!file) throw new Error("Take or upload a photo first");
        if (!pos)
          throw new Error("Location is not set. Tap the map to place the pin.");
        const fd = new FormData(),
          q = (s) => e.querySelector(s).value;
        fd.append("photo", file, file.name || "report.jpg");
        fd.append("latitude", pos.lat);
        fd.append("longitude", pos.lng);
        fd.append("category", q("#cat"));
        fd.append("wasteVolume", q("#vol"));
        if (q("#addr")) fd.append("address", q("#addr"));
        if (q("#desc")) fd.append("description", q("#desc"));
        const btn = e.querySelector("#go");
        btn.disabled = true;
        try {
          try {
            await api("/reports", { body: fd });
          } catch (x) {
            if (
              x.data?.duplicateOf &&
              confirm(x.message + ". Submit anyway?")
            ) {
              fd.append("confirmDuplicate", "true");
              await api("/reports", { body: fd });
            } else throw x;
          }
          FOCUS = { lat: pos.lat, lng: pos.lng, acc: lastAcc };
          stopStream();
          stopGPS();
          toast("Report submitted. Your location is marked in red on the map.");
          go("map");
        } finally {
          btn.disabled = false;
        }
      },
    },
  );
  const $e = (s) => e.querySelector(s),
    show = (s, v) => ($e(s).hidden = !v);
  $e("#vol").oninput = (x) => ($e("#vl").textContent = x.target.value);
  const chip = (t, c) => {
    const g = $e("#gs");
    g.textContent = t;
    g.className = "chip " + c;
  };
  function setPos(ll, acc, zoom) {
    lastAcc = acc || 0;
    pos = { lat: ll.lat, lng: ll.lng };
    if (!map) return;
    mk
      ? mk.setLatLng(ll)
      : (mk = L.marker(ll, { draggable: true })
          .addTo(map)
          .on("dragend", () => {
            manual = true;
            stopGPS();
            setPos(mk.getLatLng());
          }));
    circ && map.removeLayer(circ);
    circ = null;
    if (acc)
      circ = L.circle(ll, {
        radius: acc,
        color: "#16a34a",
        weight: 1,
        fillOpacity: 0.12,
      }).addTo(map);
    if (zoom || !map._pinned) {
      map.setView(ll, 17);
      map._pinned = 1;
    }
    chip(
      `📍 ${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}` +
        (acc ? ` · ±${Math.round(acc)} m` : " · set manually"),
      acc && acc > 100 ? "wait" : "ok",
    );
  }
  function startGPS() {
    if (!geo) return chip("📍 GPS not supported. Tap the map.", "bad");
    if (watch != null || manual) return;
    watch = geo.watchPosition(
      (p) => {
        if (!manual)
          setPos(
            { lat: p.coords.latitude, lng: p.coords.longitude },
            p.coords.accuracy,
          );
      },
      (er) =>
        chip(
          er.code === 1
            ? "📍 Location permission denied. Tap the map to pin."
            : "📍 Could not get GPS. Tap the map to pin.",
          "bad",
        ),
      GO,
    );
  }
  const freshFix = async () => {
    if (manual) return;
    const f = await bestFix(9000, 15);
    if (f) setPos({ lat: f.lat, lng: f.lng }, f.acc, 1);
  };
  async function openCam() {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error(
        "Live camera needs HTTPS or localhost. Use gallery upload instead.",
      );
    stopStream();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
    } catch (x) {
      throw new Error(
        x.name === "NotAllowedError"
          ? "Camera permission denied. Allow it in browser settings."
          : x.name === "NotFoundError"
            ? "No camera found on this device."
            : "Could not open the camera.",
      );
    }
    const v = $e("#vid");
    v.srcObject = stream;
    await v.play().catch(() => {});
    v.style.transform = facing === "user" ? "scaleX(-1)" : "";
    show("#vid", 1);
    show("#live", 1);
    show("#shot", 0);
    show("#ph", 0);
    show("#b0", 0);
    show("#b1", 1);
    show("#b2", 0);
    startGPS();
  }
  function closeCam() {
    stopStream();
    show("#vid", 0);
    show("#live", 0);
    show("#b1", 0);
    show("#b0", 1);
    show("#ph", !file);
    show("#shot", !!file);
    show("#b2", !!file);
  }
  function reset() {
    liveShot = false;
    manual = false;
    mk?.dragging.enable();
    startGPS();
    file = null;
    $e("#shot").removeAttribute("src");
    show("#shot", 0);
    show("#b2", 0);
  }
  async function snap() {
    const v = $e("#vid");
    if (!v.videoWidth) throw new Error("Camera is not ready yet");
    const btn = $e("#snap");
    btn.disabled = true;
    try {
      await freshFix();
      const sc = Math.min(1, 1280 / v.videoWidth),
        w = Math.round(v.videoWidth * sc),
        h = Math.round(v.videoHeight * sc),
        c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const x = c.getContext("2d");
      if (facing === "user") {
        x.translate(w, 0);
        x.scale(-1, 1);
      }
      x.drawImage(v, 0, 0, w, h);
      x.setTransform(1, 0, 0, 1, 0, 0);
      const txt =
          (pos ? `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}  ` : "") +
          new Date().toLocaleString(),
        fs = Math.max(13, Math.round(w / 48));
      x.fillStyle = "rgba(0,0,0,.55)";
      x.fillRect(0, h - fs * 2, w, fs * 2);
      x.fillStyle = "#fff";
      x.font = `600 ${fs}px sans-serif`;
      x.textBaseline = "middle";
      x.fillText("📍 " + txt, fs * 0.6, h - fs);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
      if (!blob) throw new Error("Could not capture the photo");
      file = new File([blob], "report-" + Date.now() + ".jpg", {
        type: "image/jpeg",
      });
      $e("#shot").src = URL.createObjectURL(blob);
      stopGPS();
      closeCam();
      liveShot = true;
      mk?.dragging.disable();
      toast("Photo captured. Location locked to your camera position");
    } finally {
      btn.disabled = false;
    }
  }
  $e("#gal").onchange = (x) =>
    run(async () => {
      const f = x.target.files[0];
      if (!f) return;
      if (f.size > 5 * 1024 * 1024)
        throw new Error("Image is larger than 5 MB");
      file = f;
      liveShot = false;
      stopStream();
      show("#vid", 0);
      show("#live", 0);
      show("#b1", 0);
      show("#b0", 1);
      show("#ph", 0);
      $e("#shot").src = URL.createObjectURL(f);
      show("#shot", 1);
      show("#b2", 1);
      if (!pos) startGPS();
    });
  setTimeout(() => {
    map = L.map("map").setView([8.7, 77.7], 9);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);
    map.on("click", (x) => {
      if (liveShot)
        return toast(
          "Location is locked to your camera position. Retake the photo to change it.",
        );
      manual = true;
      stopGPS();
      setPos(x.latlng);
    });
    startGPS();
  });
  return e;
};
routes.mine = async () => {
  const { items } = await api("/reports/mine");
  return H(
    `<div class="c"><h2>My reports</h2>${items.length ? items.map((r) => `<div class="r"><span>${CATS[r.category]} · ${new Date(r.createdAt).toLocaleDateString()} <small>${esc(r.address)}</small></span><span><button class="a sm lp" data-r="${r.id}">+ LiveProof</button> <button class="a sm mp" data-la="${r.location.latitude}" data-lo="${r.location.longitude}">📍 Map</button> <span class="t">${r.status.replace(/_/g, " ")}</span></span></div>`).join("") : "<small>No reports yet.</small>"}</div>`,
    {
      ".lp": (x) => {
        LP_REPORT = x.dataset.r;
        go("lpnew");
      },
      ".mp": (x) => {
        FOCUS = { lat: +x.dataset.la, lng: +x.dataset.lo, acc: 0 };
        go("map");
      },
    },
  );
};
routes.map = async () => {
  const [{ items }, ev] = await Promise.all([
    api("/reports"),
    api("/liveproof/mine").catch(() => ({ items: [] })),
  ]);
  const e = H(
    `<div class="c"><h2>Pollution map</h2><p class="sub"><span class="dot r" style="margin-left:0"></span>Your submitted locations <span class="dot o"></span>Hotspots <span class="dot g"></span>Verified reports</p><div id="map" style="height:480px"></div></div>`,
  );
  setTimeout(() => {
    const map = L.map("map").setView([8.7, 77.7], 9);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);
    const pts = [];
    items.forEach((r) => {
      const c = r.mine ? "#dc2626" : r.hotspot ? "#d97706" : "#14532d";
      L.circleMarker([r.lat, r.lng], {
        radius: r.mine ? 12 : r.hotspot ? 12 : 7,
        color: c,
        weight: r.mine ? 3 : 2,
        fillColor: c,
        fillOpacity: r.mine ? 0.35 : 0.55,
      })
        .addTo(map)
        .bindPopup(
          `${r.mine ? "<b>Your report</b><br>" : ""}${CATS[r.category]}<br>${r.status.replace(/_/g, " ")}<br>Priority ${r.priority.toFixed(1)}`,
        );
      pts.push([r.lat, r.lng]);
    });
    ev.items.forEach((x) => {
      L.circle([x.latitude, x.longitude], {
        radius: Math.max(x.gpsAccuracy, 8),
        color: "#dc2626",
        weight: 2,
        fillColor: "#dc2626",
        fillOpacity: 0.15,
      })
        .addTo(map)
        .bindPopup(
          `<b>LiveProof ${esc(x.ref)}</b><br>±${Math.round(x.gpsAccuracy)} m · ${LPS[x.status][0]}`,
        );
      pts.push([x.latitude, x.longitude]);
    });
    if (FOCUS) {
      const f = FOCUS;
      FOCUS = null;
      L.circle([f.lat, f.lng], {
        radius: Math.max(f.acc || 0, 15),
        color: "#dc2626",
        weight: 3,
        fillColor: "#dc2626",
        fillOpacity: 0.25,
      }).addTo(map);
      L.circleMarker([f.lat, f.lng], {
        radius: 8,
        color: "#fff",
        weight: 2,
        fillColor: "#dc2626",
        fillOpacity: 1,
      })
        .addTo(map)
        .bindPopup(
          "<b>Submitted location</b><br>" +
            f.lat.toFixed(5) +
            ", " +
            f.lng.toFixed(5),
        )
        .openPopup();
      map.setView([f.lat, f.lng], 17);
    } else if (pts.length)
      map.fitBounds(pts, { maxZoom: 16, padding: [30, 30] });
    setTimeout(() => map.invalidateSize(), 200);
  });
  return e;
};
routes.groups = async () => {
  const [a, b] = await Promise.all([api("/groups"), api("/groups/mine")]);
  const T = [
    "NCC",
    "NSS",
    "SCHOOL",
    "COLLEGE",
    "NGO",
    "YOUTH_CLUB",
    "ENVIRONMENTAL_ORG",
    "INDEPENDENT",
    "OTHER",
  ];
  const w = H(
    `<div><div class="c"><h2>My groups</h2>${b.items.map((m) => `<div class="r"><span>${esc(m.group.name)} <span class="t">${m.role}</span></span>${m.role === "LEADER" ? `<button data-g="${m.groupId}" class="lead">Manage</button>` : ""}</div>`).join("") || "<small>You have not joined a group.</small>"}</div><div class="c"><h2>Directory</h2><input id="q" placeholder="Search"><div id="l">${a.items.map((g) => `<div class="r"><span><b>${esc(g.name)}</b> <span class="t">${g.type}</span><br><small>${esc(g.location)} · ${g._count.members} members · ${esc(g.leader.profile?.fullName)}</small></span><button data-j="${g.id}" class="a jn">Request to join</button></div>`).join("")}</div></div><div id="slot"></div></div>`,
    {
      ".jn": async (x) => {
        await api(`/groups/${x.dataset.j}/requests`, { body: {} });
        toast("Request sent");
      },
      ".lead": (x) => leader(x.dataset.g, w.querySelector("#slot")),
    },
  );
  w.querySelector("#q").oninput = (e) =>
    run(async () => {
      const r = await api("/groups?q=" + encodeURIComponent(e.target.value));
      w.querySelector("#l").innerHTML = r.items
        .map(
          (g) =>
            `<div class="r"><span><b>${esc(g.name)}</b> <span class="t">${g.type}</span></span><button class="a" data-j="${g.id}">Request to join</button></div>`,
        )
        .join("");
      w.querySelectorAll("[data-j]").forEach(
        (x) =>
          (x.onclick = () =>
            run(async () => {
              await api(`/groups/${x.dataset.j}/requests`, { body: {} });
              toast("Request sent");
            })),
      );
    });
  w.append(
    form(
      "Create a group",
      [
        ["n", "Group name"],
        ["t", "Type", "select", T.map((t) => `<option>${t}</option>`).join("")],
        ["loc", "Location"],
        ["d", "Description", "area"],
        ["ce", "Contact email", "email"],
        [
          "p",
          "Privacy",
          "select",
          "<option>PUBLIC</option><option>PRIVATE</option>",
        ],
      ],
      "Create group",
      async (e) => {
        await api("/groups", {
          body: {
            name: val(e, "n"),
            type: val(e, "t"),
            location: val(e, "loc") || undefined,
            description: val(e, "d") || undefined,
            contactEmail: val(e, "ce") || undefined,
            privacy: val(e, "p"),
          },
        });
        toast("Group created. You are the leader.");
        U = (await api("/auth/me")).user;
        render();
      },
    ),
  );
  return w;
};
async function leader(gid, slot) {
  const [d, rq, iv] = await Promise.all([
    api(`/groups/${gid}/dashboard`),
    api(`/groups/${gid}/requests`),
    api(`/groups/${gid}/invitations`),
  ]);
  slot.replaceChildren(
    H(
      `<div class="c"><h2>Leader dashboard</h2><div class="g">${Object.entries(
        d,
      )
        .map(([k, v]) => `<div class="c"><b>${v}</b>${k}</div>`)
        .join(
          "",
        )}</div><h3>Pending requests</h3>${rq.items.map((r) => `<div class="r"><span>${esc(r.user.profile?.fullName)}</span><span><button data-r="${r.id}" data-a="1" class="dc">Accept</button> <button class="a dc" data-r="${r.id}" data-a="0">Reject</button></span></div>`).join("") || "<small>None.</small>"}<h3>Invitations</h3><button id="ni">New invite link</button>${iv.items.map((i) => `<div class="r"><small>${i.revokedAt ? "revoked" : "expires " + new Date(i.expiresAt).toLocaleDateString()} · used ${i.uses}</small>${i.revokedAt ? "" : `<button class="a rv" data-i="${i.id}">Revoke</button>`}</div>`).join("")}<div id="il"></div></div>`,
      {
        ".dc": async (x) => {
          await api(`/groups/${gid}/requests/${x.dataset.r}/decision`, {
            body: { approve: x.dataset.a === "1" },
          });
          leader(gid, slot);
        },
        ".rv": async (x) => {
          await api(`/groups/${gid}/invitations/${x.dataset.i}`, {
            method: "DELETE",
          });
          leader(gid, slot);
        },
        "#ni": async () => {
          const r = await api(`/groups/${gid}/invitations`, {
            body: { days: 7 },
          });
          slot.querySelector("#il").innerHTML =
            `<p><input readonly value="${r.url}"> <a class="b" target="_blank" href="${r.whatsapp}">Share on WhatsApp</a></p>`;
          navigator.clipboard?.writeText(r.url);
        },
      },
    ),
  );
}
routes.join = async () => {};
routes.campaigns = async () => {
  const [l, mine] = await Promise.all([
    api("/campaigns?view=upcoming"),
    api("/campaigns/participations/mine"),
  ]);
  return H(
    `<div><div class="c"><h2>Campaigns</h2>${l.items.map((c) => `<div class="r"><span><b>${esc(c.title)}</b> <span class="t">${c.status}</span> <span class="t">${c.priority}</span><br><small>${new Date(c.startsAt).toLocaleString()} · ${esc(c.group || "Awaiting group")} · ${c.slotsLeft} slots</small></span>${c.status === "RESERVED" ? `<button class="jc" data-c="${c.id}">Join campaign</button>` : ""}</div>`).join("") || "<small>No upcoming campaigns.</small>"}</div>
 <div class="c"><h2>My participation</h2>${
   mine.items
     .map((r) => {
       const t = mine.tickets.find((x) => x.campaignId === r.campaignId);
       return `<div class="r"><span>${esc(r.campaign.title)} <span class="t">${r.status}</span></span><span>${t ? `<button class="a qr" data-q="${t.qrToken}">Show my QR</button> ` : ""}${["PENDING", "ACCEPTED", "WAITLISTED"].includes(r.status) ? `<button class="a cx" data-c="${r.campaignId}">Cancel</button>` : ""}</span></div>`;
     })
     .join("") || "<small>None.</small>"
 }<div id="q"></div></div></div>`,
    {
      ".jc": async (x) => {
        const r = await api(`/campaigns/${x.dataset.c}/join`, { body: {} });
        toast("Request " + r.status.toLowerCase());
        render();
      },
      ".cx": async (x) => {
        await api(`/campaigns/${x.dataset.c}/join`, { method: "DELETE" });
        render();
      },
      ".qr": (x) => {
        $("#q").innerHTML = "";
        new QRCode($("#q"), { text: x.dataset.q, width: 200, height: 200 });
      },
    },
  );
};
routes.certs = async () => {
  const { items } = await api("/certificates/mine");
  return H(
    `<div class="c"><h2>My certificates</h2>${items.map((c) => `<div class="r"><span>${esc(c.campaign.title)} <small>${c.serial} · ${c.hours} h</small> <span class="t">${c.status}</span></span>${c.status === "ISSUED" ? `<span><button class="dw" data-i="${c.id}">Download PDF</button> <a href="/verify.html?s=${c.serial}" target="_blank">Verify</a></span>` : ""}</div>`).join("") || "<small>No certificates yet. They are issued after verified attendance and leader approval.</small>"}</div>`,
    { ".dw": (x) => dl(`/certificates/${x.dataset.i}/pdf`) },
  );
};
routes.notes = async () => {
  const [{ items }, { prefs }] = await Promise.all([
    api("/users/me/notifications"),
    api("/users/me/preferences"),
  ]);
  return H(
    `<div><div class="c"><h2>Notifications</h2>${items.map((n) => `<div class="r"><span><b>${esc(n.title)}</b><br><small>${esc(n.body)}</small></span>${n.readAt ? "" : `<button class="a rd" data-i="${n.id}">Mark read</button>`}</div>`).join("") || "<small>Nothing yet.</small>"}</div><div class="c"><h3>Preferences</h3>${[
      ["inApp", "In-app"],
      ["reminders", "Campaign reminders"],
    ]
      .map(
        ([k, l]) =>
          `<label><input type="checkbox" id="${k}" ${prefs[k] !== false ? "checked" : ""} style="width:auto"> ${l}</label><br>`,
      )
      .join("")}<button id="sp">Save</button></div></div>`,
    {
      ".rd": async (x) => {
        await api(`/users/me/notifications/${x.dataset.i}/read`, { body: {} });
        render();
      },
      "#sp": async () => {
        await api("/users/me/preferences", {
          method: "PUT",
          body: {
            inApp: $("#inApp").checked,
            reminders: $("#reminders").checked,
            push: false,
          },
        });
        toast("Saved");
      },
    },
  );
};
routes.admin = async () => {
  if (U.role !== "ADMINISTRATOR") throw new Error("Administrators only");
  const [s, rp, rs, cp, an] = await Promise.all([
    api("/admin/stats"),
    api("/admin/reports?status=SUBMITTED"),
    api("/campaigns/reservations/pending"),
    api("/admin/completions/pending"),
    api("/admin/analytics"),
  ]);
  return H(
    `<div><div class="g">${Object.entries(s)
      .filter(([k]) => k !== "measuredWasteKg")
      .map(
        ([k, v]) =>
          `<div class="c"><b>${v}</b>${k.replace(/([A-Z])/g, " $1")}</div>`,
      )
      .join(
        "",
      )}<div class="c"><b>${s.measuredWasteKg.value} kg</b>Measured waste<br><small>${esc(s.measuredWasteKg.basis)}</small></div></div>
 <div class="c"><h3>Reports awaiting review</h3>${rp.items.map((r) => `<div class="r"><span>${CATS[r.category]} · ${r.location.latitude.toFixed(4)}, ${r.location.longitude.toFixed(4)} · <a target="_blank" href="${r.photoUrls[0]}">photo</a></span><span><button class="rs" data-i="${r.id}" data-s="VERIFIED">Verify</button> <button class="a ev" data-i="${r.id}">Evidence</button> <button class="a rs" data-i="${r.id}" data-s="CLOSED">Reject</button></span></div>`).join("") || "<small>None.</small>"}</div>
 <div class="c"><h3>Reservations</h3>${rs.items.map((r) => `<div class="r"><span>${esc(r.group.name)} → ${esc(r.campaign.title)}</span><span><button class="rv" data-i="${r.id}" data-d="APPROVE">Approve</button> <button class="a rv" data-i="${r.id}" data-d="RESCHEDULE">Reschedule</button> <button class="a rv" data-i="${r.id}" data-d="REJECT">Reject</button></span></div>`).join("") || "<small>None.</small>"}</div>
 <div class="c"><h3>Completion evidence</h3>${cp.items.map((r) => `<div class="r"><span>${esc(r.campaign.title)} · ${r.durationHours} h · ${r.wasteKg ?? "not measured"} kg · <a target="_blank" href="${r.beforePhotos[0]}">before</a> / <a target="_blank" href="${r.afterPhotos[0]}">after</a></span><span><button class="cv" data-i="${r.campaignId}" data-a="1">Verify</button> <button class="a cv" data-i="${r.campaignId}" data-a="0">Reject</button></span></div>`).join("") || "<small>None.</small>"}</div>
 <div class="c"><h3>Analytics</h3><button class="a" id="e1">Reports CSV</button> <button class="a" id="e2">Campaigns CSV</button> <button class="a" id="e3">Summary PDF</button><pre>${esc(JSON.stringify(an, null, 1))}</pre></div></div>`,
    {
      ".ev": (x) => {
        LPA_REPORT = x.dataset.i;
        go("lpadmin");
      },
      ".rs": async (x) => {
        await api(`/reports/${x.dataset.i}/status`, {
          method: "PATCH",
          body: { status: x.dataset.s },
        });
        render();
      },
      ".rv": async (x) => {
        const note =
          x.dataset.d === "APPROVE" ? undefined : prompt("Reason / note");
        await api(`/campaigns/reservations/${x.dataset.i}/decision`, {
          body: { decision: x.dataset.d, note },
        });
        render();
      },
      ".cv": async (x) => {
        const a = x.dataset.a === "1";
        await api(`/campaigns/${x.dataset.i}/completion/verify`, {
          body: { approve: a, note: a ? undefined : prompt("Reason") },
        });
        render();
      },
      "#e1": () => dl("/admin/export/reports.csv"),
      "#e2": () => dl("/admin/export/campaigns.csv"),
      "#e3": () => dl("/admin/export/summary.pdf"),
    },
  );
};
addEventListener("load", async () => {
  await loadGoogleMaps();
  try {
    U = (await api("/auth/me")).user;
  } catch {}
  render();
});

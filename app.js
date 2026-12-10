"use strict";
const RT_URL = "https://api-public.odpt.org/api/v4/gtfs/realtime/ToeiBus";
const STALE_SEC = 120;      // これより古い位置情報は「古い情報」扱い
const INTERVAL_MS = 30000;
const $ = id => document.getElementById(id);
let S, last = null, lastOkAt = 0, timer = null, map, vLayer;
let waitName = (() => { try { return localStorage.getItem("wait"); } catch { return null; } })();

/* ---- 最小限のprotobufデコーダ（GTFS-RT VehiclePosition に必要な分だけ） ---- */
function pb(buf) {
  const out = {}; let p = 0;
  const vint = () => { let r = 0, m = 1, b; do { b = buf[p++]; r += (b & 127) * m; m *= 128; } while (b & 128); return r; };
  while (p < buf.length) {
    const k = vint(), f = Math.floor(k / 8), t = k & 7; let v;
    if (t === 0) v = vint();
    else if (t === 2) { const l = vint(); v = buf.subarray(p, p + l); p += l; }
    else if (t === 5) { v = new DataView(buf.buffer, buf.byteOffset + p, 4).getFloat32(0, true); p += 4; }
    else if (t === 1) { v = new DataView(buf.buffer, buf.byteOffset + p, 8).getFloat64(0, true); p += 8; }
    else throw new Error("未対応のwire type " + t);
    (out[f] ??= []).push(v);
  }
  return out;
}
const td = new TextDecoder();
const str = x => x ? td.decode(x) : undefined;
const sub = (m, f) => m[f] ? pb(m[f][0]) : {};

function parseFeed(buf) {
  const m = pb(buf), h = sub(m, 1), vs = [];
  for (const e of m[2] || []) {
    const E = pb(e); if (!E[4]) continue;
    const V = pb(E[4][0]), T = sub(V, 1), D = sub(V, 8), P = sub(V, 2);
    vs.push({
      tripId: str(T[1]?.[0]), routeId: str(T[5]?.[0]),
      id: str(D[1]?.[0]), label: str(D[2]?.[0]),
      lat: P[1]?.[0], lon: P[2]?.[0], bearing: P[3]?.[0],      // bearingは無ければundefinedのまま
      seq: V[3]?.[0], stopId: str(V[7]?.[0]),
      status: V[4]?.[0] ?? 2,                                    // 0=INCOMING_AT 1=STOPPED_AT 2=IN_TRANSIT_TO(既定)
      ts: V[5]?.[0],
    });
  }
  return { ts: h[3]?.[0], vs };
}

/* ---- 静的データと結合 ---- */
function analyze(v, feedTs, now) {
  const age = now - (v.ts ?? feedTs ?? 0);
  const r = { ...v, age, old: !(age <= STALE_SEC) };
  const pi = S.trips[v.tripId];
  if (pi === undefined) return { ...r, unknown: true };
  const P = S.patterns[pi];
  r.P = P;
  let i = v.seq != null ? P.seqs.indexOf(v.seq) : -1;      // stop_sequenceは値で照合（連番前提なし）
  if (i < 0 && v.stopId) i = P.stops.indexOf(v.stopId);
  if (i < 0) return { ...r, noStop: true };
  const next = v.status === 1 ? i + 1 : i;
  r.nextName = next < P.stops.length ? S.stops[P.stops[next]].n : "（終点到着）";
  if (v.status === 1) r.atName = S.stops[P.stops[i]].n;
  const t = P.stops.findIndex((s, j) => j >= i && S.stops[s].n === waitName);
  if (t < 0) return r;                                        // 通過済み or 経由しない
  if (v.status === 1 && t === i) r.rem = 0;
  else if (t >= next) r.rem = t - next + 1;
  return r;
}

async function refresh() {
  $("reload").disabled = true;
  try {
    const res = await fetch(RT_URL, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    last = parseFeed(new Uint8Array(await res.arrayBuffer()));
    lastOkAt = Date.now();
    hideMsg();
  } catch (e) {
    showMsg("err", `リアルタイム情報の取得に失敗しました（${e.message}）。` +
      (lastOkAt ? `表示中の内容は ${fmt(lastOkAt / 1000)} 取得の古い情報です。` : ""));
  } finally { $("reload").disabled = false; }
  render();
}

function render() {
  if (!last) { $("status").textContent = "リアルタイム情報なし"; return; }
  const now = Date.now() / 1000;
  const failed = !$("msg").hidden && $("msg").classList.contains("err");
  const all = last.vs.map(v => analyze(v, last.ts, now));
  const mine = all.filter(v => v.P);
  const unknown = all.filter(v => v.unknown && v.routeId === S.routeId);
  const feedAge = now - (last.ts ?? 0);

  $("status").textContent = `データ時刻 ${last.ts ? fmt(last.ts) : "不明"}（取得 ${fmt(lastOkAt / 1000)}）`;
  if (!failed && feedAge > STALE_SEC) showMsg("warn", `配信データが${Math.round(feedAge / 60)}分以上更新されていません。`);

  const near = mine.filter(v => v.P.toTarget && v.rem != null)
    .sort((a, b) => a.rem - b.rem);   // 古い情報も含めて王子駅前に近い順
  const nostop = mine.filter(v => v.P.toTarget && v.noStop);
  const stale = failed || feedAge > STALE_SEC;

  let h = near.map(v => row(v, stale)).join("") + nostop.map(v => row(v, stale)).join("");
  if (!h) h = `<p class="empty">${esc(waitName)}に向かっている王49は今ありません。</p>`;
  h += `<details><summary>データ診断</summary>
    全車両 ${last.vs.length}台／王49（静的データと一致）${mine.length}台<br>
    route_id=${S.routeId} だが静的データにない trip_id：${unknown.length}件
    ${unknown.map(v => `<br>${esc(v.label ?? v.id)}: ${esc(v.tripId)}`).join("")}
    ${unknown.length ? "<br>→ tools/build_data.py で data/o49.json を作り直してください。" : ""}
    <br>静的データ：${esc(S.feedVersion || "版不明")}（生成 ${esc(S.generatedAt)}）</details>`;
  $("list").innerHTML = h;
  if (unknown.length && !failed && feedAge <= STALE_SEC)
    showMsg("warn", `trip_id不一致が${unknown.length}件あります（データ診断を参照）。`);
  drawVehicles(mine, stale);
}

function row(v, stale) {
  const old = v.old || stale;
  const n = v.rem == null ? "—" : v.rem === 0 ? "停車中" : v.rem;
  const where = v.atName ? `${esc(v.atName)}に停車中` : `次は ${esc(v.nextName ?? "不明")}`;
  return `<div class="row ${old ? "old" : ""} ${v.noStop ? "nostop" : ""}">
    <div class="n"><b>${n}</b><small>${v.rem > 0 ? "停留所前" : v.noStop ? "位置不明" : ""}</small></div>
    <div class="lb">${esc(v.label ?? v.id ?? "局番不明")}</div>
    <div class="d">${esc(v.P.headsign)}行　${v.noStop ? "停留所情報なし" : where}</div>
    <div class="d">${old ? `古い情報（${Math.round(v.age)}秒前）` : `${Math.round(v.age)}秒前の位置`}</div></div>`;
}

/* ---- 地図 ---- */
function initMap() {
  map = L.map("map", { zoomControl: true });
  L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
    { maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>' }).addTo(map);
  const b = [];
  S.patterns.forEach(p => {
    L.polyline(p.shape, { color: p.toTarget ? "#0a6b44" : "#9aa69f", weight: p.toTarget ? 5 : 3, opacity: .8 }).addTo(map);
    b.push(...p.shape);
  });
  Object.values(S.stops).forEach(s => L.circleMarker([s.lat, s.lon],
    { radius: s.n === waitName ? 8 : 4, color: "#13261d", weight: 1, fillColor: s.n === waitName ? "#f2c200" : "#fff", fillOpacity: 1 })
    .bindTooltip(s.n).addTo(map));
  map.fitBounds(b);
  vLayer = L.layerGroup().addTo(map);
}

function drawVehicles(vs, stale) {
  if (!map) return;
  vLayer.clearLayers();
  vs.filter(v => v.lat != null).forEach(v => {
    const arrow = v.bearing != null ? `<i style="transform:rotate(${v.bearing}deg)">↑</i> ` : "";
    const cls = `bus ${v.P.toTarget ? "" : "rev"} ${v.old || stale ? "old" : ""}`;
    L.marker([v.lat, v.lon], { icon: L.divIcon({ className: "", html: `<div class="${cls}">${arrow}🚌 ${esc(v.label ?? "?")}</div>`, iconAnchor: [30, 12] }) })
      .bindPopup(`${esc(v.label ?? "")}<br>${esc(v.P.headsign)}行<br>${v.nextName ? "次は " + esc(v.nextName) : ""}`)
      .addTo(vLayer);
  });
}

/* ---- UI ---- */
function tab(isMap) {
  $("tList").setAttribute("aria-pressed", !isMap); $("tMap").setAttribute("aria-pressed", isMap);
  $("list").hidden = isMap; $("map").hidden = !isMap;
  if (isMap) { if (!map) { initMap(); render(); } else map.invalidateSize(); }
}
function setAuto() {
  clearInterval(timer);
  if ($("auto").checked && !document.hidden) timer = setInterval(refresh, INTERVAL_MS);
}
const fmt = t => new Date(t * 1000).toLocaleTimeString("ja-JP");
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function showMsg(k, t) { const m = $("msg"); m.className = "msg " + k; m.textContent = t; m.hidden = false; }
function hideMsg() { $("msg").hidden = true; }

(async () => {
  try {
    const r = await fetch("data/o49.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    S = await r.json();
  } catch (e) { showMsg("err", `路線データ(data/o49.json)を読み込めません（${e.message}）。`); return; }
  const names = [];
  S.patterns.filter(p => p.toTarget).sort((a, b) => b.stops.length - a.stops.length)
    .forEach(p => p.stops.forEach(s => { const n = S.stops[s].n; if (!names.includes(n)) names.push(n); }));
  if (!names.includes(waitName)) waitName = names.includes(S.target) ? S.target : names.at(-1);
  $("stop").innerHTML = names.map(n => `<option ${n === waitName ? "selected" : ""}>${esc(n)}</option>`).join("");
  $("stop").onchange = e => { waitName = e.target.value; try { localStorage.setItem("wait", waitName); } catch {} if (map) { map.remove(); map = null; if (!$("map").hidden) initMap(); } render(); };
  $("reload").onclick = refresh;
  $("auto").onchange = setAuto;
  $("tList").onclick = () => tab(false);
  $("tMap").onclick = () => tab(true);
  document.addEventListener("visibilitychange", () => { setAuto(); if (!document.hidden) refresh(); });
  setAuto(); refresh();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

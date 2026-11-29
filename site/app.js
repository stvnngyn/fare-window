// Fare Window front end. Loads live data from data/ when it exists, otherwise falls back to sample data.
const { AIRLINES, PROGRAMMES, EARN, STOPS } = window.FW_CONTENT;

const state = { routes: [], mode: "sample", updatedAt: null, route: null, itin: null, sort: "price", stopOnly: false };
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem("fw:" + k)); } catch(e){ return null; } },
  set(k, v){ try { localStorage.setItem("fw:" + k, JSON.stringify(v)); } catch(e){} }
};
const localTargets = store.get("targets") || {};

// ---------- Helpers ----------
const $ = s => document.querySelector(s);
const aud = n => "$" + Math.round(n).toLocaleString("en-AU");
const hrs = h => `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2,"0")}m`;
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const route = () => state.routes.find(r => r.id === state.route);
const airline = it => AIRLINES[it.a] || { n: it.name || it.a, al: "", r: null, q: null };
const target = r => state.mode === "sample" ? (localTargets[r.id] ?? r.target) : r.target;
// "12 – 26 Feb 2027", or "28 Feb – 14 Mar 2027" when the months differ
const dateRange = (a, b) => {
  const d1 = new Date(a + "T00:00:00"), d2 = new Date(b + "T00:00:00");
  const end = d2.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  const sameMonth = d1.getMonth() === d2.getMonth() && d1.getFullYear() === d2.getFullYear();
  const start = d1.toLocaleDateString("en-AU", sameMonth ? { day: "numeric" } : d1.getFullYear() === d2.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  return `${start} – ${end}`;
};
const flightsLink = r => r.outbound
  ? `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from SYD to ${r.id} on ${r.outbound} through ${r.ret}`)}&curr=AUD`
  : "https://www.google.com/travel/flights";

// "today 7:57am", "yesterday 7:57am" or "27 Nov, 7:57am", in the viewer's time zone
const when = iso => {
  if (!iso) return "";
  const d = new Date(iso), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const time = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();
  const diff = Math.round((day(new Date()) - day(d)) / 864e5);
  return diff === 0 ? `today ${time}` : diff === 1 ? `yesterday ${time}` : `${d.toLocaleDateString("en-AU", { day: "numeric", month: "short" })}, ${time}`;
};
const STALE_HOURS = 30; // the check runs daily, so anything older means a run was missed
const isStale = r => r.checkedAt && (Date.now() - new Date(r.checkedAt)) / 36e5 > STALE_HOURS;
const explainError = e =>
  /not checked yet/i.test(e) ? "This route hasn't been checked yet. It will be picked up in the next daily run."
  : /hasn't returned any results/i.test(e) ? "Google Flights has no fares for these dates. Usually that means they're too far ahead: airlines open bookings about 11 months out, so this should start working on its own."
  : /limit/i.test(e) ? "The monthly search allowance ran out. Checks resume on the 1st."
  : "The last check didn't work. It will try again in the next daily run.";
const stopTags = it => {
  const t = [];
  it.stops.filter(s => s.night).forEach(s => t.push(`<span class="chip warn">Overnight in ${esc(s.c)}</span>`));
  it.stops.filter(s => s.move).forEach(s => t.push(`<span class="chip bad">Airport change ${esc(s.move.from)} → ${esc(s.move.to)}</span>`));
  return t;
};
const signalChip = s => s === "low" ? '<span class="chip good">Low for this route</span>' : s === "high" ? '<span class="chip bad">Above usual</span>' : '<span class="chip plain">Typical</span>';
const stopFriendly = it => it.stops.some(s => s.night || (STOPS[s.c] && s.h >= STOPS[s.c].minH));
const pointsFor = (it, r) => (EARN[it.a] || []).map(k => {
  const p = PROGRAMMES[k]; const pts = Math.round((r.miles || 0) * 2 * p.rate / 100) * 100;
  return { ...p, key: k, pts, sc: p.sc ? Math.round((r.miles || 0) * 2 / 1000 * 4.5 / 5) * 5 : null };
});
const valueScore = (it, r) => { // lower is better: price, minus rough points value, plus 25 AUD per hour, minus rating bonus
  const pts = Math.max(0, ...pointsFor(it, r).map(p => p.pts));
  const rating = airline(it).r ? airline(it).r.overall : 7;
  return it.price - pts * 0.012 + it.dur * 25 - rating * 40;
};

// Adds the derived numbers every view needs: percentiles, 7-day change, signal.
function finish(r){
  if (r.now == null) { r.signal = null; r.it = []; return r; }
  const h = r.hist.length ? r.hist : [r.now];
  const sorted = [...h].sort((a,b) => a - b), n = sorted.length;
  r.min = sorted[0]; r.max = sorted[n - 1]; r.med = sorted[Math.floor(n / 2)];
  r.p25 = r.typical ? r.typical[0] : sorted[Math.floor(n * .25)];
  r.p75 = r.typical ? r.typical[1] : sorted[Math.min(n - 1, Math.floor(n * .75))];
  r.d7 = h.length >= 8 ? r.now - h[h.length - 8] : null;
  r.signal = r.priceLevel || (r.now <= r.p25 ? "low" : r.now >= r.p75 ? "high" : "typical");
  r.it.sort((a,b) => a.price - b.price);
  return r;
}

// ---------- Data loading ----------
async function getJSON(path){
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(path + " " + res.status);
  return res.json();
}

async function loadLive(){
  const [watch, latest] = await Promise.all([getJSON("data/watchlist.json"), getJSON("data/latest.json")]);
  const routes = await Promise.all(watch.routes.map(async w => {
    const snap = latest.routes[w.id] || null;
    const hasFares = !!snap && snap.lowest != null;
    let history = [];
    if (hasFares) { try { history = await getJSON(`data/history/${w.id}.json`); } catch(e) {} }
    return {
      id: w.id, city: w.city, miles: w.miles, outbound: w.outbound, ret: w.return, target: w.target ?? null,
      dates: dateRange(w.outbound, w.return),
      hist: history.map(p => p.lowest), histDates: history.map(p => p.date),
      now: hasFares ? snap.lowest : null, typical: snap?.typical_range || null, priceLevel: snap?.price_level || null,
      checkedAt: snap?.checked_at || null,
      error: snap ? snap.error || null : "Not checked yet",
      failedAt: snap?.failed_at || null,
      it: (hasFares ? snap.options || [] : []).map(liveItin)
    };
  }));
  return { routes, mode: latest.source === "mock" ? "mock" : "live", updatedAt: latest.updated_at };
}

// Points go to the airline that actually flies the longest leg, when content.js knows it.
// Otherwise (or for older data without segments) they go to the airline on the ticket.
function codeForName(name){
  const n = (name || "").toLowerCase();
  return Object.keys(AIRLINES).find(k => AIRLINES[k].n.toLowerCase() === n) || null;
}
function liveItin(o){
  const segs = o.segments || [];
  const longest = segs.reduce((a, s) => (!a || s.minutes > a.minutes) ? s : a, null);
  const opCode = longest && longest.operated_by ? codeForName(longest.operated_by) : null;
  const carriers = segs.length ? [...new Set(segs.map(s => s.airline))] : (o.airlines || [o.airline]);
  const flownBy = [...new Set(segs.filter(s => s.operated_by).map(s => s.operated_by))];
  return {
    a: opCode || (longest ? longest.code : o.airline_code), name: o.airline, f: o.flight_numbers.join(" · "),
    carriers, flownBy, pointsVia: longest ? (longest.operated_by || longest.airline) : o.airline,
    stops: o.layovers.map(l => ({ c: l.id, h: l.minutes / 60, name: l.name, night: !!l.overnight, move: l.airport_change || null })),
    dur: o.total_minutes / 60, price: o.price
  };
}

// ---------- Charts ----------
function spark(h, w = 300, ht = 28){
  if (h.length < 2) return "";
  const mn = Math.min(...h), mx = Math.max(...h), pad = 3;
  const pts = h.map((v,i) => [i / (h.length - 1) * w, pad + (1 - (v - mn) / (mx - mn || 1)) * (ht - pad * 2)]);
  const d = pts.map((p,i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const last = pts[pts.length - 1];
  return `<svg viewBox="0 0 ${w} ${ht}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="var(--muted)" stroke-width="1.4" vector-effect="non-scaling-stroke"/><circle cx="${last[0]-2}" cy="${last[1]}" r="2.5" fill="var(--accent)"/></svg>`;
}

function chart(r){
  if (r.hist.length < 2) return '<p class="empty">Price history builds up from the first daily check. The chart appears after the second day.</p>';
  const narrow = window.innerWidth < 560; // a smaller drawing keeps the labels readable on phones
  const W = narrow ? 360 : 640, H = narrow ? 200 : 220, L = 52, R = 14, T = 14, B = 28;
  const tgt = target(r);
  const vals = r.hist.concat(tgt ? [tgt] : [], [r.p25, r.p75]);
  let mn = Math.min(...vals), mx = Math.max(...vals);
  const step = mx - mn > 600 ? 200 : 100;
  mn = Math.floor((mn - 20) / step) * step; mx = Math.ceil((mx + 20) / step) * step;
  const n = r.hist.length;
  const x = i => L + i / (n - 1) * (W - L - R);
  const y = v => T + (1 - (v - mn) / (mx - mn)) * (H - T - B);
  let grid = "";
  for (let v = mn; v <= mx; v += step){
    grid += `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L-8}" y="${y(v)+4}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="IBM Plex Mono, monospace">${aud(v)}</text>`;
  }
  const lab = i => { const d = r.histDates[i]; return d ? new Date(d + "T00:00:00").toLocaleDateString("en-AU", {day:"numeric", month:"short"}) : ""; };
  const mid = Math.floor((n - 1) / 2);
  const xl = [[0,lab(0)],[mid,lab(mid)],[n-1,"Today"]].map(([i,t],k) => `<text x="${x(i)}" y="${H-8}" text-anchor="${k===0?"start":k===2?"end":"middle"}" font-size="11" fill="var(--muted)">${t}</text>`).join("");
  const line = r.hist.map((v,i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
  const area = line + ` L ${x(n-1)} ${H-B} L ${L} ${H-B} Z`;
  const band = `<rect x="${L}" y="${y(r.p75)}" width="${W-L-R}" height="${Math.max(0, y(r.p25)-y(r.p75))}" fill="var(--band)"/>`;
  const tl = tgt ? `<line x1="${L}" x2="${W-R}" y1="${y(tgt)}" y2="${y(tgt)}" stroke="var(--accent)" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${L+6}" y="${y(tgt)-6}" font-size="11" fill="var(--accent)" font-weight="600">Your target ${aud(tgt)}</text>` : "";
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Lowest fare history, now ${aud(r.now)}">
    ${grid}${band}
    <path d="${area}" fill="var(--line-chart)" opacity=".06"/>
    <path d="${line}" fill="none" stroke="var(--line-chart)" stroke-width="1.8" stroke-linejoin="round"/>
    ${tl}
    <circle cx="${x(n-1)}" cy="${y(r.now)}" r="4.5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>
    ${xl}</svg>`;
}

// ---------- Renderers ----------
function renderBanner(){
  const el = $("#modeBanner");
  if (state.mode === "live") { el.className = "sample live"; el.textContent = "Live fares from Google Flights"; }
  else if (state.mode === "mock") { el.className = "sample"; el.textContent = "Mock data from a test run, not real fares"; }
  else { el.className = "sample"; el.textContent = "Prototype · sample fares, not live data"; }
  $("#updated").textContent = state.updatedAt
    ? "Checked " + new Date(state.updatedAt).toLocaleString("en-AU", {day:"numeric", month:"short", hour:"numeric", minute:"2-digit"})
    : "Sample";
}

function renderRoutes(){
  $("#routes").innerHTML = state.routes.map(r => {
    const tgt = target(r), noFares = r.now == null, below = !noFares && tgt && r.now <= tgt;
    const delta = r.d7 == null ? "" : `<span class="mono delta ${r.d7 < 0 ? "down" : "up"}" style="font-size:12px">${r.d7 < 0 ? "▼" : "▲"} ${aud(Math.abs(r.d7))}</span>`;
    const chips = noFares
      ? `<span class="chip bad">${r.error === "Not checked yet" ? "Not checked yet" : "No fares found"}</span>`
      : signalChip(r.signal) + (below ? '<span class="chip acc">Below your target</span>' : "")
        + (r.error ? '<span class="chip bad">Last check failed</span>' : isStale(r) ? '<span class="chip warn">Out of date</span>' : "");
    const checked = r.checkedAt ? `Checked ${when(r.checkedAt)}` : r.failedAt ? `Tried ${when(r.failedAt)}` : "";
    return `<button class="route${noFares ? " failed" : ""}" aria-pressed="${r.id === state.route}" data-r="${r.id}">
      <div><div class="codes">SYD → ${r.id}</div><div class="city">${esc(r.city)} · ${esc(r.dates)}</div></div>
      <div><div class="price">${noFares ? "–" : aud(r.now)}</div><div class="meta">${delta}</div></div>
      <div class="chips">${chips}</div>
      ${checked && state.mode !== "sample" ? `<div class="checked">${checked}</div>` : ""}
      ${spark(r.hist)}
    </button>`;
  }).join("");
}

function ticketHead(r, right){
  return `<div class="ticket">
      <div>
        <div class="leg"><span class="iata">SYD</span><span class="arrow" aria-hidden="true"></span><span class="iata">${r.id}</span></div>
        <div class="sub">Sydney to ${esc(r.city)} · ${esc(r.dates)}${r.miles ? ` · ${r.miles.toLocaleString("en-AU")} miles each way` : ""}</div>
      </div>${right}
    </div>`;
}

function checkStatus(r){
  if (state.mode === "sample") return "";
  if (r.error) return `<div class="status bad"><strong>The last check failed${r.failedAt ? ` (${when(r.failedAt)})` : ""}.</strong> ${explainError(r.error)}
      ${r.checkedAt ? ` The fares below are from the last check that worked, ${when(r.checkedAt)}.` : ""}<span class="mono raw">${esc(r.error)}</span></div>`;
  if (isStale(r)) return `<div class="status warn"><strong>These fares are out of date.</strong> Last checked ${when(r.checkedAt)}; the daily check may have been missed.</div>`;
  return r.checkedAt ? `<div class="status ok">Checked ${when(r.checkedAt)}. Prices change during the day, so confirm in Google Flights before booking.</div>` : "";
}

function renderOverview(){
  const r = route(), tgt = target(r);
  if (r.now == null){
    $("#overview").innerHTML = ticketHead(r, `<div class="now"><div class="label">Lowest return fare</div><div class="big">–</div></div>`)
      + checkStatus(r)
      + `<div class="alert-row"><a class="btn" href="${flightsLink(r)}" target="_blank" rel="noopener">Try it in Google Flights</a></div>`;
    return;
  }
  const vsMed = r.now - r.med;
  let advice;
  if (r.signal === "low") advice = ["Good time to book", `This fare is at the cheap end for this route${vsMed < 0 ? `, ${aud(Math.abs(vsMed))} under its usual price` : ""}. Fares this far out tend to rise as seats sell.`];
  else if (r.signal === "high") advice = ["Consider waiting", `This is above the usual ${aud(r.p25)}–${aud(r.p75)} range. Set a target near ${aud(r.p25)} and wait for a drop.`];
  else advice = ["Fair price, no rush", `The fare sits inside its usual range. A target near ${aud(r.p25)} would catch the next dip.`];

  const targetBlock = state.mode === "sample"
    ? `<form class="alert-row" id="alertForm">
        <label for="tgt" class="label">Alert me below</label>
        <input id="tgt" class="mono" type="number" min="100" step="10" inputmode="numeric" value="${tgt || ""}" placeholder="${r.p25}">
        <button class="btn primary" type="submit">Save target</button>
        <span id="tgtMsg" class="note" style="margin:0">Sample mode: saved on this device only.</span>
      </form>`
    : `<div class="alert-row"><span class="label">Phone alert below</span><span class="mono">${tgt ? aud(tgt) : "Not set"}</span>
        <span class="note" style="margin:0">${tgt ? (r.now <= tgt ? "The current fare is below your target." : `${aud(r.now - tgt)} to go.`) : ""} Change targets in data/watchlist.json.</span>
        <a class="btn" href="${flightsLink(r)}" target="_blank" rel="noopener">Open in Google Flights</a></div>`;

  $("#overview").innerHTML = `
    ${ticketHead(r, `<div class="now"><div class="label">Lowest return fare</div><div class="big">${aud(r.now)}</div><div style="margin-top:4px">${signalChip(r.signal)}</div></div>`)}
    ${checkStatus(r)}
    <div class="stats">
      <div><div class="label">7-day change</div><div class="v delta ${r.d7 < 0 ? "down" : "up"}">${r.d7 == null ? "–" : (r.d7 < 0 ? "−" : "+") + aud(Math.abs(r.d7))}</div></div>
      <div><div class="label">Usual range</div><div class="v">${aud(r.p25)}–${aud(r.p75)}</div></div>
      <div><div class="label">Lowest seen</div><div class="v">${aud(r.min)}</div></div>
      <div><div class="label">Highest seen</div><div class="v">${aud(r.max)}</div></div>
    </div>
    <div class="chart-wrap">${chart(r)}
      <div class="chart-legend"><span><i style="background:var(--band);border:1px solid var(--line)"></i>Usual range${r.typical ? " (Google's estimate)" : " (middle 50% of days)"}</span><span><i style="background:var(--accent)"></i>Today</span>${tgt ? '<span><i style="background:none;border-top:2px dashed var(--accent);height:0"></i>Your target</span>' : ""}</div>
    </div>
    <div class="advice"><div><strong>${advice[0]}</strong>${advice[1]}</div></div>
    ${targetBlock}`;

  const form = $("#alertForm");
  if (form) form.addEventListener("submit", e => {
    e.preventDefault();
    const v = parseInt($("#tgt").value, 10);
    if (!v || v < 100){ $("#tgtMsg").textContent = "Enter a fare in AUD, for example " + r.p25 + "."; return; }
    localTargets[r.id] = v; store.set("targets", localTargets); renderAll();
  });
}

function sortedItins(){
  const r = route();
  let list = r.it.slice();
  if (state.stopOnly) list = list.filter(stopFriendly);
  const key = { price: it => it.price, dur: it => it.dur, value: it => valueScore(it, r) }[state.sort];
  return list.sort((a,b) => key(a) - key(b));
}

function renderItins(){
  const r = route(), list = sortedItins();
  if (!r.it.length){ $("#itins").innerHTML = `<p class="empty">${r.now == null ? "No flight options to show until a check finds fares for this route." : "No flight options in the last check."}</p>`; state.itin = null; return; }
  if (!list.length){ $("#itins").innerHTML = '<p class="empty">No options with a layover long enough to leave the airport on this route. Untick the filter to see all flights.</p>'; state.itin = null; return; }
  if (!list.includes(state.itin)) state.itin = list[0];
  const cheapest = Math.min(...r.it.map(i => i.price)), fastest = Math.min(...r.it.map(i => i.dur));
  const best = r.it.slice().sort((a,b) => valueScore(a,r) - valueScore(b,r))[0];
  $("#itins").innerHTML = list.map(it => {
    const al = airline(it);
    const via = it.stops.length ? it.stops.map(s => `${s.c} ${hrs(s.h)}`).join(" · ") : "Nonstop";
    const tags = [];
    if (it.price === cheapest) tags.push('<span class="chip good">Cheapest</span>');
    if (it.dur === fastest) tags.push('<span class="chip plain">Fastest</span>');
    if (it === best) tags.push('<span class="chip acc">Best value</span>');
    if (stopFriendly(it) && !it.stops.some(s => s.night)) tags.push('<span class="chip warn">Time to explore</span>');
    tags.push(...stopTags(it));
    const top = Math.max(0, ...pointsFor(it, r).map(p => p.pts));
    const names = (it.carriers || [al.n]).join(" + ");
    const flown = it.flownBy && it.flownBy.length ? `<div class="small">Flown by ${esc(it.flownBy.join(", "))}</div>` : "";
    return `<button class="itin" aria-pressed="${it === state.itin}" data-i="${r.it.indexOf(it)}">
      <div class="c1"><div class="air">${esc(names)}</div>${flown}<div class="small mono">${esc(it.f)}</div><div class="tags">${tags.join("")}</div></div>
      <div class="c2"><div>${it.stops.length ? it.stops.length + " stop" + (it.stops.length > 1 ? "s" : "") : "Nonstop"} · ${hrs(it.dur)}</div><div class="small mono">${esc(via)}</div></div>
      <div class="c3"><div class="small">Rating <strong class="mono" style="color:var(--ink)">${al.r ? al.r.overall.toFixed(1) : "–"}</strong></div><div class="small">${top ? `Earn up to <span class="mono">${top.toLocaleString("en-AU")}</span> pts` : "No earn data yet"}</div></div>
      <div class="p">${aud(it.price)}</div>
    </button>`;
  }).join("");
}

// Explains which airline the points estimate uses when more than one is involved.
function mixedNote(it, al){
  const many = (it.carriers || []).length > 1, codeshare = it.flownBy && it.flownBy.length;
  if (!many && !codeshare) return "";
  if (it.pointsVia && it.pointsVia !== al.n) // the operator isn't in content.js, so we fell back to the ticket
    return `, the airline on the ticket (${esc(it.pointsVia)} flies it but has no earn data here yet)`;
  return `, the airline flying the longest leg${codeshare ? ". On codeshares the airline on the ticket can set the earn instead, so check before you credit" : ""}`;
}

function renderInsights(){
  const r = route(), it = state.itin, el = $("#insights");
  if (!it) { el.innerHTML = ""; return; }
  const al = airline(it), pts = pointsFor(it, r);
  const pointsHtml = pts.length
    ? `<div class="prog" style="padding-top:0"><span class="label">Programme</span><span class="label">Points</span><span class="label">Status</span></div>
       ${pts.map(p => `<div class="prog"><span class="n">${esc(p.n)}${p.note ? `<small>${esc(p.note)}</small>` : ""}</span><span class="mono">≈ ${p.pts.toLocaleString("en-AU")}</span><span class="mono">${p.sc ? "≈ " + p.sc + " SC" : "–"}</span></div>`).join("")}
       <p class="note">Rough estimates, not exact: return trip, discount economy, credited to ${esc(al.n)}${al.al ? ` (${esc(al.al)})` : ""}${mixedNote(it, al)}. Real earn depends on fare class and your tier.</p>`
    : `<p class="empty">No points data for ${esc(it.pointsVia || al.n)} yet. Add it to EARN in content.js.</p>`;
  const reviewHtml = al.r
    ? `<div class="score"><span class="big">${al.r.overall.toFixed(1)}</span><span class="note" style="margin:0">out of 10 · economy, long haul</span><span class="chip warn">Placeholder scores</span></div>
       <div class="bars">${[["Seat comfort","seat"],["Food","food"],["Service","service"],["On time","ontime"]].map(([l,k]) =>
         `<div class="bar"><span>${l}</span><span class="track"><span class="fill" style="display:block;width:${al.r[k]*10}%"></span></span><span class="mono">${al.r[k].toFixed(1)}</span></div>`).join("")}</div>
       <blockquote>${esc(al.q)}</blockquote>`
    : `<p class="empty">No ratings for ${esc(al.n)} yet. Add it to AIRLINES in content.js.</p>`;
  el.innerHTML = `<div><h3>Points on this itinerary</h3>${pointsHtml}</div><div><h3>${esc(al.n)} reviews</h3>${reviewHtml}</div>`;
}

function renderStopover(){
  const it = state.itin, el = $("#stopover");
  if (!it){ el.innerHTML = ""; return; }
  if (!it.stops.length){
    el.innerHTML = `<div class="stop-head"><h2>No stopover on this flight</h2></div><p class="empty">Nonstop to ${esc(route().city)}. Pick a one-stop option above to see what to eat and see on the way, and whether a night or two is worth adding.</p>`;
    return;
  }
  const s = it.stops.reduce((a,b) => b.h > a.h ? b : a); // longest layover
  const g = STOPS[s.c];
  const layTotal = it.stops.reduce((a,b) => a + b.h, 0), flying = it.dur - layTotal;
  const moves = it.stops.filter(x => x.move).map(x =>
    `<div class="status bad"><strong>You change airports${STOPS[x.c] ? ` in ${esc(STOPS[x.c].city)}` : " on this stop"}.</strong> You land at ${esc(x.move.from)} and leave from ${esc(x.move.to)}${x.move.to_name ? ` (${esc(x.move.to_name)})` : ""}. Plan on clearing immigration, collecting bags, crossing the city and checking in again, inside ${hrs(x.h)}.</div>`).join("");
  const night = s.night ? '<span class="chip warn">Overnight stop</span>' : "";
  if (!g){
    el.innerHTML = `<div class="stop-head"><div><span class="label">Stopover guide · ${esc(s.c)}</span><h2>${esc(s.name || s.c)}, ${hrs(s.h)} on the ground</h2></div>${night}</div>
      ${moves}<p class="empty">No guide for ${esc(s.c)} yet. Add one to STOPS in content.js.</p>`;
    return;
  }
  const canLeave = s.h >= g.minH;
  const before = flying * .55, after = Math.max(it.dur - before - s.h, 0);
  const pct = v => (v / it.dur * 100).toFixed(1) + "%";
  const li = arr => arr.map(([a,b]) => `<li>${esc(a)} <span>· ${esc(b)}</span></li>`).join("");
  el.innerHTML = `
    <div class="stop-head">
      <div><span class="label">Stopover guide · ${s.c}</span><h2>${g.city}, ${hrs(s.h)} on the ground</h2></div>
      <div class="tags">${night}${canLeave ? '<span class="chip good">Enough time to leave the airport</span>' : `<span class="chip plain">Stay airside (needs ${g.minH}h+ to go into town)</span>`}</div>
    </div>
    ${moves}
    ${s.night ? `<p class="note" style="margin:0">You're on the ground overnight, so you'll need a bed: a transit hotel airside, or a hotel in ${esc(g.city)} if you can enter without a visa.</p>` : ""}
    <div>
      <div class="timeline" aria-hidden="true"><span class="seg" style="width:${pct(before)}"></span><span class="gap" style="width:${pct(s.h)};margin:0 3px"></span><span class="seg" style="width:${pct(after)}"></span></div>
      <div class="note" style="margin-top:4px">Flying ${hrs(flying)} · layover in ${s.c} ${hrs(s.h)} · ${g.airport} to the city: ${g.toCity}</div>
    </div>
    <div class="stop-grid">
      <div><h3>${canLeave ? "If you stay in the airport" : "In the airport"}</h3><ul>${li(g.air)}</ul></div>
      <div><h3>Eat in ${g.city}</h3><ul>${li(g.food)}</ul></div>
      <div><h3>See in ${g.city}</h3><ul>${li(g.see)}</ul></div>
    </div>
    <div class="plan">
      <div class="label">Turn it into a 2-night stopover</div>
      <ol style="list-style:none;padding-left:0">${g.plan.map(p => `<li>${esc(p)}</li>`).join("")}</ol>
      <p class="note">${esc(g.programme)} Book as a multi-city ticket on the same airline; the fare difference is often small. Check entry rules for your passport.</p>
    </div>`;
}

function renderAll(){
  renderBanner(); renderRoutes(); renderOverview(); renderItins(); renderInsights(); renderStopover();
}

// ---------- Events ----------
$("#routes").addEventListener("click", e => {
  const b = e.target.closest(".route"); if (!b) return;
  state.route = b.dataset.r; state.itin = null; store.set("route", state.route); renderAll();
});
$("#itins").addEventListener("click", e => {
  const b = e.target.closest(".itin"); if (!b) return;
  state.itin = route().it[+b.dataset.i]; renderItins(); renderInsights(); renderStopover();
});
$("#sort").addEventListener("change", e => { state.sort = e.target.value; state.itin = null; renderItins(); renderInsights(); renderStopover(); });
$("#stopFilter").addEventListener("change", e => { state.stopOnly = e.target.checked; state.itin = null; renderItins(); renderInsights(); renderStopover(); });

// ---------- Boot ----------
(async function boot(){
  try {
    const live = await loadLive();
    if (!live.routes.length) throw new Error("no routes with data");
    Object.assign(state, live);
  } catch(e) {
    state.routes = window.FW_SAMPLE(); state.mode = "sample"; state.updatedAt = null;
  }
  state.routes.forEach(finish);
  const saved = store.get("route");
  state.route = state.routes.some(r => r.id === saved) ? saved : (state.routes.find(r => r.now != null) || state.routes[0]).id;
  renderAll();
})();

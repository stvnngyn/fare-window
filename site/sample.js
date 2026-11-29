// Sample data used when no live data is available (opening index.html directly, or before the first price check).
// Builds the same route shape that app.js builds from live data.
(function(){
// ---------- Routes and itineraries ----------
// stops: [{c:"SIN", h:layover hours}]; off = AUD above the route's current lowest fare
const SAMPLE_ROUTES = [
  {id:"HND", city:"Tokyo Haneda", dates:"12 – 26 Feb 2027", base:1180, miles:4860, seed:7, drift:-.04, it:[
    {a:"TR", f:"TR13 · TR808", stops:[{c:"SIN",h:6.5}], dur:17.8, off:0},
    {a:"CX", f:"CX110 · CX542", stops:[{c:"HKG",h:2.2}], dur:15.4, off:70},
    {a:"JL", f:"JL52", stops:[], dur:9.8, off:95},
    {a:"NH", f:"NH880", stops:[], dur:9.9, off:150},
    {a:"QF", f:"QF25", stops:[], dur:9.7, off:190}]},
  {id:"LHR", city:"London Heathrow", dates:"3 – 24 May 2027", base:1890, miles:10570, seed:3, drift:.05, it:[
    {a:"MH", f:"MH122 · MH2", stops:[{c:"KUL",h:7.2}], dur:26.1, off:0},
    {a:"EK", f:"EK413 · EK29", stops:[{c:"DXB",h:2.8}], dur:24.0, off:60},
    {a:"CX", f:"CX162 · CX255", stops:[{c:"HKG",h:3.0}], dur:25.0, off:75},
    {a:"QR", f:"QR909 · QR3", stops:[{c:"DOH",h:2.4}], dur:24.2, off:95},
    {a:"SQ", f:"SQ222 · SQ322", stops:[{c:"SIN",h:2.0}], dur:23.5, off:125},
    {a:"QF", f:"QF1", stops:[{c:"SIN",h:1.5}], dur:23.9, off:270}]},
  {id:"CDG", city:"Paris CDG", dates:"9 – 30 Jun 2027", base:1960, miles:10540, seed:11, drift:.02, it:[
    {a:"EY", f:"EY451 · EY31", stops:[{c:"AUH",h:3.1}], dur:23.8, off:0},
    {a:"JL", f:"JL52 · JL45", stops:[{c:"HND",h:11.5}], dur:33.0, off:40},
    {a:"QR", f:"QR909 · QR39", stops:[{c:"DOH",h:2.6}], dur:24.1, off:55},
    {a:"EK", f:"EK415 · EK73", stops:[{c:"DXB",h:3.5}], dur:24.6, off:80},
    {a:"SQ", f:"SQ232 · SQ336", stops:[{c:"SIN",h:7.8}], dur:29.0, off:110}]},
  {id:"LAX", city:"Los Angeles", dates:"14 – 28 Apr 2027", base:1420, miles:7490, seed:5, drift:-.07, it:[
    {a:"UA", f:"UA840", stops:[], dur:13.6, off:0},
    {a:"DL", f:"DL40", stops:[], dur:13.7, off:35},
    {a:"NZ", f:"NZ102 · NZ6", stops:[{c:"AKL",h:3.4}], dur:17.9, off:20},
    {a:"QF", f:"QF11", stops:[], dur:13.5, off:110}]},
  {id:"FCO", city:"Rome Fiumicino", dates:"2 – 23 Sep 2027", base:1840, miles:10150, seed:13, drift:.01, it:[
    {a:"TK", f:"TK175 · TK1863", stops:[{c:"KUL",h:1.2},{c:"IST",h:8.0}], dur:31.5, off:0},
    {a:"EY", f:"EY451 · EY85", stops:[{c:"AUH",h:2.5}], dur:23.0, off:45},
    {a:"QR", f:"QR909 · QR115", stops:[{c:"DOH",h:2.1}], dur:22.8, off:85},
    {a:"EK", f:"EK413 · EK97", stops:[{c:"DXB",h:9.0}], dur:29.5, off:70},
    {a:"SQ", f:"SQ222 · SQ366", stops:[{c:"SIN",h:2.4}], dur:22.6, off:140}]},
  {id:"JFK", city:"New York JFK", dates:"18 Oct – 1 Nov 2027", base:1990, miles:9950, seed:17, drift:.03, it:[
    {a:"NZ", f:"NZ102 · NZ2", stops:[{c:"AKL",h:2.9}], dur:20.6, off:0},
    {a:"DL", f:"DL40 · DL915", stops:[{c:"LAX",h:8.5}], dur:27.0, off:15},
    {a:"QF", f:"QF3", stops:[{c:"AKL",h:1.6}], dur:20.4, off:120},
    {a:"QF", f:"QF7 · AA2421", stops:[{c:"DFW",h:7.4}], dur:26.6, off:60},
    {a:"UA", f:"UA870 · UA2215", stops:[{c:"LAX",h:3.0}], dur:22.2, off:40}]}
];


function rng(seed){ let s = seed * 9301 + 49297; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }

window.FW_SAMPLE = function(){
  const today = new Date();
  return SAMPLE_ROUTES.map(r => {
    const rand = rng(r.seed), days = 90, hist = [], dates = [];
    let p = r.base * (1 - r.drift);
    for (let i = 0; i < days; i++){
      const weekly = Math.sin(i / 7 * Math.PI * 2) * r.base * .015;
      const shock = rand() < .06 ? (rand() - .6) * r.base * .18 : 0;
      p += (r.base - p) * .08 + (rand() - .5) * r.base * .045 + shock;
      hist.push(Math.round((p + weekly) / 5) * 5);
      const d = new Date(today); d.setDate(d.getDate() - (days - 1 - i)); dates.push(d.toISOString().slice(0,10));
    }
    const now = hist[hist.length - 1];
    return {
      id: r.id, city: r.city, dates: r.dates, miles: r.miles, outbound: null, ret: null,
      hist, histDates: dates, now, typical: null, priceLevel: null, target: r.id === "HND" ? 1100 : null,
      checkedAt: null,
      it: r.it.map(it => ({ a: it.a, name: null, f: it.f, stops: it.stops.map(s => ({c: s.c, h: s.h, name: null})), dur: it.dur, price: now + it.off }))
    };
  });
};
})();

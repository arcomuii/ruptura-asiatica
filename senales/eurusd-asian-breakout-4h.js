#!/usr/bin/env node
/*
 * EURUSD forex spot 4H - Ruptura de rango asiatico (Londres)
 * Ganadora de la busqueda de 4 anios con datos Dukascopy
 * (senales 19 dic 2022 - 17 dic 2026, 6,655 velas 4H, costo 1 pip):
 *   503 operaciones, WR 44.3%, +33.05R, PF 1.12, DD -20.93R
 *   Entrenamiento (2022-2025): +19.43R | Validacion (ultimo anio): +13.61R
 *   ~10-11 operaciones al mes. LONG +19.46R / SHORT +13.59R.
 * OJO: PF bajo y drawdown grande; es candidata para demo, no ventaja probada.
 *
 * Reglas:
 *   Rango = max/min de las 2 velas 4H previas (18:00 y 22:00 Monterrey).
 *   Si la vela de 02:00 o 06:00 Monterrey cierra fuera del rango
 *   (y la anterior estaba dentro), entrar a la apertura siguiente.
 *   SL = distancia al punto medio del rango, minimo 1xATR(14). TP = 1.5R.
 *   Maximo 1 operacion al dia. Cierre forzado a las 42 velas (7 dias).
 *
 * Uso:
 *   node eurusd-asian-breakout-4h.js                  -> escaneo actual
 *   node eurusd-asian-breakout-4h.js --backtest eurusd-4h-4y.csv 2022-12-19
 *
 * Fuente de velas del escaneo/tendencia: FUENTE_VELAS_EURUSD=capital
 * (default, velas del broker; requiere CAPITAL_API_KEY, CAPITAL_IDENTIFIER
 * y CAPITAL_PASSWORD en el entorno, MODO=demo|real elige el host) o
 * twelvedata. Sin credenciales o si Capital.com falla, cae a TwelveData.
 * La clave de Capital.com es de acceso total: solo en tu servidor, jamás
 * en el repo. Alineación 4H de Capital.com pendiente de validar en demo.
 */
const fs = require("fs");

const PIP = 0.0001;
const COST_PIPS = 1.0;
const TP_R = 1.5;

function atrSeries(candles, period = 14) {
  const out = [];
  let s = 0;
  candles.forEach((c, i) => {
    const p = i ? candles[i - 1].c : c.c;
    const tr = i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - p), Math.abs(c.l - p));
    s += tr;
    if (i >= period) {
      const pc = candles[i - period];
      const pp = candles[i - period - 1] ? candles[i - period - 1].c : pc.c;
      s -= Math.max(pc.h - pc.l, Math.abs(pc.h - pp), Math.abs(pc.l - pp));
    }
    out.push(s / Math.min(period, i + 1));
  });
  return out;
}

function localHour(tSec) {
  return Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Monterrey", hour: "numeric", hour12: false,
  }).format(new Date(tSec * 1000))) % 24;
}
function localDay(tSec) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Monterrey" })
    .format(new Date(tSec * 1000));
}

function signalAt(candles, atr, i) {
  const h = localHour(candles[i].t);
  if (!(h >= 2 && h < 7)) return null;
  const w = candles.slice(i - 2, i);
  if (w.length < 2) return null;
  const hi = Math.max(...w.map((x) => x.h));
  const lo = Math.min(...w.map((x) => x.l));
  const mid = (hi + lo) / 2;
  const c = candles[i].c, prev = candles[i - 1].c;
  if (c > hi && prev <= hi) return { dir: 1, slDist: Math.max(c - mid, atr[i]), hi, lo };
  if (c < lo && prev >= lo) return { dir: -1, slDist: Math.max(mid - c, atr[i]), hi, lo };
  return null;
}

function backtest(candles, startTs) {
  const atr = atrSeries(candles);
  const trades = [];
  let position = null;
  const tradedDays = new Set();
  for (let i = 220; i < candles.length - 1; i++) {
    const c = candles[i];
    if (position && i >= position.entryI) {
      const p = position;
      const hitTp = p.dir === 1 ? c.h >= p.tp : c.l <= p.tp;
      const hitSl = p.dir === 1 ? c.l <= p.sl : c.h >= p.sl;
      let exit = null, reason = null;
      if (hitSl) { exit = p.sl; reason = "SL"; }
      else if (hitTp) { exit = p.tp; reason = "TP"; }
      else if (i - p.entryI >= 42) { exit = c.c; reason = "TIEMPO"; }
      if (exit !== null) {
        const netPips = (p.dir * (exit - p.entry)) / PIP - COST_PIPS;
        trades.push({ t: p.entryT, dir: p.dir, reason, r: netPips / p.riskPips, netPips, riskPips: p.riskPips });
        position = null;
      }
    }
    if (position || c.t < startTs) continue;
    const day = localDay(c.t);
    if (tradedDays.has(day)) continue;
    const sig = signalAt(candles, atr, i);
    if (!sig || sig.slDist <= 0) continue;
    const riskPips = sig.slDist / PIP;
    if (riskPips < 2) continue;
    const nxt = candles[i + 1];
    position = {
      dir: sig.dir, entry: nxt.o, entryI: i + 1, entryT: nxt.t, riskPips,
      sl: nxt.o - sig.dir * sig.slDist,
      tp: nxt.o + sig.dir * sig.slDist * TP_R,
    };
    tradedDays.add(day);
  }
  return trades;
}

function report(trades, label) {
  if (!trades.length) { console.log(label, "sin operaciones"); return; }
  const wins = trades.filter((t) => t.r > 0);
  const gw = wins.reduce((a, t) => a + t.r, 0);
  const gl = -trades.filter((t) => t.r <= 0).reduce((a, t) => a + t.r, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const t of trades) { eq += t.r; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  const netR = trades.reduce((a, t) => a + t.r, 0);
  console.log(`${label}: ${trades.length} ops, WR ${(wins.length / trades.length * 100).toFixed(1)}%, ` +
    `neto ${netR.toFixed(2)}R, PF ${(gw / gl).toFixed(2)}, DD ${dd.toFixed(2)}R, ` +
    `${trades.reduce((a, t) => a + t.netPips, 0).toFixed(1)} pips, ` +
    `riesgo prom ${(trades.reduce((a, t) => a + t.riskPips, 0) / trades.length).toFixed(1)} pips`);
}

// TwelveData EUR/USD forex (clave demo publica). Sus datetimes vienen en
// hora de Londres aunque se pida UTC (verificado contra Dukascopy), asi que
// se convierten desde Europe/London a epoch.
function londonToEpochSec(dt) {
  const [d, h = "00:00:00"] = dt.split(" "); // velas semanales: solo fecha
  const [y, mo, da] = d.split("-").map(Number);
  const [hh, mi, ss] = h.split(":").map(Number);
  let guess = Date.UTC(y, mo - 1, da, hh, mi, ss || 0);
  for (let k = 0; k < 2; k++) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(new Date(guess));
    const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    guess += Date.UTC(y, mo - 1, da, hh, mi, ss || 0) - asUtc;
  }
  return guess / 1000;
}

// Capital.com: GET /api/v1/prices/EURUSD?resolution=HOUR_4|WEEK|MINUTE_15
// con sesión (POST /api/v1/session). Precios bid/ask -> punto medio.
async function fetchCapital(interval, outputsize) {
  const { CAPITAL_API_KEY, CAPITAL_IDENTIFIER, CAPITAL_PASSWORD } = process.env;
  if (!CAPITAL_API_KEY || !CAPITAL_IDENTIFIER || !CAPITAL_PASSWORD) {
    throw new Error("Capital.com sin credenciales en el entorno");
  }
  const host = (process.env.MODO || "demo").toLowerCase() === "real"
    ? "https://api-capital.backend-capital.com"
    : "https://demo-api-capital.backend-capital.com";
  const ses = await fetch(`${host}/api/v1/session`, {
    method: "POST",
    headers: { "X-CAP-API-KEY": CAPITAL_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: CAPITAL_IDENTIFIER, password: CAPITAL_PASSWORD }),
  });
  if (!ses.ok) throw new Error(`Capital.com sesión HTTP ${ses.status}`);
  const headers = { "X-CAP-API-KEY": CAPITAL_API_KEY, CST: ses.headers.get("cst"),
                    "X-SECURITY-TOKEN": ses.headers.get("x-security-token") };
  const resolution = { "4h": "HOUR_4", "1week": "WEEK", "15min": "MINUTE_15" }[interval];
  const res = await fetch(`${host}/api/v1/prices/EURUSD?resolution=${resolution}&max=${outputsize}`,
                          { headers });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(j.prices) || !j.prices.length) {
    throw new Error(`Capital.com velas HTTP ${res.status}`);
  }
  const mid = (p) => (Number(p.bid) + Number(p.ask)) / 2;
  const out = j.prices.map((p) => ({
    t: Date.parse(/Z$/.test(p.snapshotTimeUTC) ? p.snapshotTimeUTC : p.snapshotTimeUTC + "Z") / 1000,
    o: mid(p.openPrice), h: mid(p.highPrice), l: mid(p.lowPrice), c: mid(p.closePrice),
  })).sort((a, b) => a.t - b.t);
  if (interval === "4h" && out.some((c) => new Date(c.t * 1000).getUTCHours() % 4 !== 0)) {
    throw new Error("Capital.com velas 4H no alineadas a 18/22/02/06 Monterrey");
  }
  return out;
}

async function fetchTwelveDataRaw(interval, outputsize) {
  const url = "https://api.twelvedata.com/time_series?symbol=EUR/USD" +
    `&interval=${interval}&outputsize=${outputsize}&timezone=UTC&apikey=demo`;
  let lastErr = null;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const res = await fetch(url);
      const data = await res.json();
      if (!Array.isArray(data.values) || !data.values.length) {
        throw new Error("TwelveData respondio sin velas: " + JSON.stringify(data).slice(0, 120));
      }
      return data.values
        .map((v) => ({ t: londonToEpochSec(v.datetime), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
        .sort((a, b) => a.t - b.t);
    } catch (e) {
      lastErr = e;
      if (intento < 3) await new Promise((r) => setTimeout(r, intento * 2000));
    }
  }
  throw lastErr;
}

const FUENTE_EURUSD = (process.env.FUENTE_VELAS_EURUSD || "capital").toLowerCase();
let fuenteUsadaEurusd = FUENTE_EURUSD;
async function fetchTwelveData(interval, outputsize) {
  const orden = FUENTE_EURUSD === "twelvedata"
    ? [["twelvedata", fetchTwelveDataRaw], ["capital", fetchCapital]]
    : [["capital", fetchCapital], ["twelvedata", fetchTwelveDataRaw]];
  let err;
  for (const [nombre, fn] of orden) {
    try { const v = await fn(interval, outputsize); fuenteUsadaEurusd = nombre; return v; }
    catch (e) { err = e; console.error(`Velas EURUSD ${interval}: ${nombre} falló (${e.message}), probando alterna.`); }
  }
  throw err;
}

// Tendencia semanal objetiva (para el video de Threads): ultimo cierre
// semanal cerrado vs EMA20/EMA50 semanal (fuente FUENTE_VELAS_EURUSD).
// ALCISTA si precio > EMA20 > EMA50; BAJISTA si precio < EMA20 < EMA50;
// en cualquier otro caso MIXTA (no se fuerza una direccion).
function emaLast(values, period) {
  const k = 2 / (period + 1); let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
async function tendenciaSemanal() {
  const rows = await fetchTwelveData("1week", 120);
  const closes = rows.slice(0, -1).map((c) => c.c); // ultima = semana en curso
  const price = closes[closes.length - 1];
  const ema20 = emaLast(closes, 20), ema50 = emaLast(closes, 50);
  const label = price > ema20 && ema20 > ema50 ? "ALCISTA"
    : price < ema20 && ema20 < ema50 ? "BAJISTA" : "MIXTA";
  return { label, timeframe: "semanal", price, ema20, ema50,
           source: fuenteUsadaEurusd === "capital" ? "Capital.com EURUSD" : "TwelveData EUR/USD" };
}

async function scan() {
  const nowSec = Math.floor(Date.now() / 1000);
  const candles = (await fetchTwelveData("4h", 500))
    .filter((c) => c.t + 14400 <= nowSec); // solo velas 4H cerradas
  const atr = atrSeries(candles);
  const i = candles.length - 1;
  const last = candles[i];
  console.log(`EURUSD 4H (foto al cierre de la ultima vela, no senal en vivo)`);
  console.log(`Ultima vela: ${new Date(last.t * 1000).toISOString()} cierre ${last.c.toFixed(5)}`);
  const sig = signalAt(candles, atr, i);
  if (sig) {
    console.log(`Ruptura ${sig.dir === 1 ? "LONG" : "SHORT"} del rango ${sig.lo.toFixed(5)}-${sig.hi.toFixed(5)}`);
    const entry = last.c;
    const sl = entry - sig.dir * sig.slDist;
    const tp = entry + sig.dir * sig.slDist * TP_R;
    console.log(`ENTRADA ${sig.dir === 1 ? "LONG" : "SHORT"} ~${entry.toFixed(5)} (apertura de la vela siguiente)`);
    console.log(`SL ${sl.toFixed(5)} (${(sig.slDist / PIP).toFixed(1)} pips) | TP ${tp.toFixed(5)} (1.5R)`);
    const w = candles.slice(i - 2, i);
    const fmtH = (t) => String(localHour(t)).padStart(2, "0") + ":00";
    // --con-tendencia solo lo piden las tareas de video, para no frenar el aviso.
    const trend = process.argv.includes("--con-tendencia") ? await tendenciaSemanal() : undefined;
    console.log("DATOS_RUPTURA " + JSON.stringify({
      instrument: "EURUSD", direction: sig.dir === 1 ? "LONG" : "SHORT", trend,
      rangeHigh: sig.hi, rangeLow: sig.lo,
      breakClose: last.c, breakTime: fmtH(last.t),
      candles: [...w, last].map((c) => ({ label: fmtH(c.t), o: c.o, h: c.h, l: c.l, c: c.c })),
    }));
  } else {
    const w = candles.slice(i - 2, i);
    console.log(`Sin ruptura valida en la ultima vela. Rango previo: ` +
      `${Math.min(...w.map((x) => x.l)).toFixed(5)} - ${Math.max(...w.map((x) => x.h)).toFixed(5)} ` +
      `(la ruptura solo cuenta en velas de 02:00 y 06:00 Monterrey)`);
  }
}

// Revisa si la ultima alerta sigue abierta (sin tocar TP/SL y dentro de
// las 42 velas 4H = 7 dias del backtest). El backtest no abre otra
// operacion mientras una sigue abierta; el monitoreo tampoco debe avisar otra.
async function posicionAbierta() {
  const stateFile = process.env.ASIAN_ALERT_STATE ||
    require("path").join(__dirname, "eurusd-asian-alert-state.json");
  let st = null;
  try { st = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch {}
  if (!st || !st.alerted_at || !st.direction) { console.log("SIN_ALERTA"); return; }
  const entryMs = Date.parse(st.alerted_at) - 10 * 60 * 1000; // apertura de la vela de entrada
  if (Date.now() - entryMs >= 7 * 24 * 3600 * 1000) {
    const rows = await fetchTwelveData("15min", 5);
    const precio = rows.length ? rows[rows.length - 1].c.toFixed(5) : "?";
    console.log(`CERRADA TIEMPO ${st.direction} entrada ${st.entry} precio ${precio} (7 dias, cierre forzado del backtest)`);
    return;
  }
  const rows = (await fetchTwelveData("15min", 1000))
    .filter((c) => c.t * 1000 >= entryMs);
  if (!rows.length) throw new Error("TwelveData sin velas desde la entrada");
  const dir = st.direction === "LONG" ? 1 : -1;
  for (const r of rows) {
    const hitSl = dir === 1 ? r.l <= st.sl : r.h >= st.sl;
    const hitTp = dir === 1 ? r.h >= st.tp : r.l <= st.tp;
    if (hitSl) { console.log(`CERRADA SL ${st.direction} entrada ${st.entry} SL ${st.sl}`); return; }
    if (hitTp) { console.log(`CERRADA TP ${st.direction} entrada ${st.entry} TP ${st.tp}`); return; }
  }
  const lastClose = rows[rows.length - 1].c;
  console.log(`ABIERTA ${st.direction} entrada ${st.entry} SL ${st.sl} TP ${st.tp} precio ${lastClose.toFixed(5)}`);
}

if (process.argv[2] === "--tendencia") {
  tendenciaSemanal()
    .then((t) => console.log("TENDENCIA " + JSON.stringify(t)))
    .catch((e) => { console.error("Error de tendencia:", e.message); process.exit(1); });
} else if (process.argv[2] === "--posicion-abierta") {
  posicionAbierta().catch((e) => { console.error("Error revisando posicion:", e.message); process.exit(1); });
} else if (process.argv[2] === "--backtest") {
  const file = process.argv[3];
  const startTs = Date.parse((process.argv[4] || "2022-12-19") + "T00:00:00Z") / 1000;
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").slice(1);
  const candles = lines.map((ln) => {
    const [t, o, h, l, c] = ln.split(",");
    return { t: Number(t) / 1000, o: +o, h: +h, l: +l, c: +c };
  });
  console.log(`Backtest EURUSD 4H ruptura asiatica: ${candles.length} velas, costo ${COST_PIPS} pip`);
  const trades = backtest(candles, startTs);
  report(trades, "Total");
  const split = Date.parse("2025-12-19T00:00:00Z") / 1000;
  report(trades.filter((t) => t.t < split), "Entrenamiento");
  report(trades.filter((t) => t.t >= split), "Validacion");
  report(trades.filter((t) => t.dir === 1), "LONG");
  report(trades.filter((t) => t.dir === -1), "SHORT");
  const months = {};
  for (const t of trades) {
    const m = new Date(t.t * 1000).toISOString().slice(0, 7);
    months[m] = months[m] || { n: 0, r: 0 };
    months[m].n++; months[m].r += t.r;
  }
  console.log(Object.entries(months).map(([m, v]) => `${m}: ${v.n} ops ${v.r.toFixed(2)}R`).join(" | "));
} else {
  scan().catch((e) => { console.error("Error de escaneo:", e.message); process.exit(1); });
}

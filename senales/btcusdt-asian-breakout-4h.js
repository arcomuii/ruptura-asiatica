#!/usr/bin/env node
/*
 * BTCUSDT spot 4H (Binance) - Ruptura de rango asiatico, TP 1.5R
 * Ganadora de la busqueda de 4 anios (senales 19 dic 2022 - 21 dic 2026,
 * 9,073 velas 4H Binance sin huecos, costo 0.05% por lado):
 *   426 operaciones (~9/mes), WR 45.5%, +35.92R, PF 1.16, DD -14.60R
 *   Entrenamiento (3 anios): +29.71R | Validacion (ultimo anio): +6.21R
 *   Meseta SL 2x/2.5x/3xATR positiva en ambas mitades.
 *   OJO: 2023 perdio -10.12R y 2024 (+30.23R) carga el resultado.
 *   Candidata para demo, no ventaja probada.
 * La anterior ganadora RSI14 30/70 (6 meses) en 4 anios: +2.66R, PF 1.02.
 *
 * Reglas:
 *   Rango = max/min de las 2 velas 4H previas (18:00 y 22:00 Monterrey).
 *   Si la vela de 02:00 o 06:00 Monterrey cierra fuera del rango
 *   (y la anterior estaba dentro), entrar a la apertura siguiente.
 *   SL = 2xATR(14). TP = 1.5R. Maximo 1 operacion al dia,
 *   una posicion a la vez, cierre forzado a las 42 velas (7 dias).
 *
 * Uso:
 *   node btcusdt-asian-breakout-4h.js                       -> escaneo actual
 *   node btcusdt-asian-breakout-4h.js --backtest btcusdt-4h-4y.csv
 *
 * Fuente EN VIVO (Mago, 2026-12-31): velas públicas del perpetuo BTCUSDT
 * de Bitunix (misma fuente que su servidor asiatico-auto), para que alerta
 * WhatsApp, video, panel y operación compartan niveles. Si Bitunix falla
 * o trae datos viejos, respaldo a Binance spot y se avisa en la salida
 * (línea FUENTE y campo source de DATOS_RUPTURA). El --backtest sigue
 * siendo Binance spot, intacto.
 * OJO: Bitunix NO incluye la vela en formación, solo cerradas; la entrada
 * se ancla al cierre de la vela de ruptura (≈ apertura siguiente), igual
 * que la corrección del servidor (commit 204fabb).
 */
const fs = require('fs');
const TP_R = 1.5, SL_MULT = 2, COST = 0.001;
const START = Date.UTC(2022, 11, 19), SPLIT = Date.UTC(2025, 11, 19);

function atrSeries(candles, p = 14) {
  const out = []; let s = 0;
  candles.forEach((c, i) => {
    const prev = i ? candles[i - 1].c : c.c;
    const tr = i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - prev), Math.abs(c.l - prev));
    s += tr;
    if (i >= p) {
      const pc = candles[i - p], pp = candles[i - p - 1] ? candles[i - p - 1].c : pc.c;
      s -= Math.max(pc.h - pc.l, Math.abs(pc.h - pp), Math.abs(pc.l - pp));
    }
    out.push(s / Math.min(p, i + 1));
  });
  return out;
}
// ---------- Velas en vivo: Bitunix perpetuo (default) / Binance spot ----------
// Misma lógica que servidor/src/senal.js del proyecto ruptura-asiatica.
const DUR_MS = { '1m': 60e3, '15m': 15 * 60e3, '4h': 4 * 3600e3, '1w': 7 * 24 * 3600e3 };
let ultimaFuente = null; // 'bitunix' | 'binance' (la que entregó las velas)
const NOMBRE_FUENTE = { bitunix: 'Bitunix BTCUSDT perpetuo', binance: 'Binance BTCUSDT spot' };
function validarFrescura(velas, intervalo) {
  const maxEdad = intervalo === '1w' ? 14 * 24 * 3600e3 : DUR_MS[intervalo] * 3;
  const ultima = velas[velas.length - 1];
  if (!ultima || Date.now() - ultima.t > maxEdad) {
    throw new Error(`velas ${intervalo} viejas (última ${ultima ? new Date(ultima.t).toISOString() : 'ninguna'})`);
  }
  return velas;
}
async function velasBitunix(intervalo = '4h', limite = 100) {
  const res = await fetch('https://fapi.bitunix.com/api/v1/futures/market/kline' +
    `?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.code !== 0 || !Array.isArray(j.data) || !j.data.length) {
    throw new Error(`Bitunix klines HTTP ${res.status} code ${j.code}: ${j.msg || 'sin velas'}`);
  }
  return j.data.map(k => ({ t: +k.time, o: +k.open, h: +k.high, l: +k.low, c: +k.close,
                            closeTime: +k.time + DUR_MS[intervalo] }))
    .sort((a, b) => a.t - b.t);
}
async function velasBinance(intervalo = '4h', limite = 100) {
  const raw = await (await fetch(
    `https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`)).json();
  if (!Array.isArray(raw) || !raw.length) throw new Error('Binance sin velas');
  return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], closeTime: k[6] }));
}
async function velasBtc(intervalo = '4h', limite = 100) {
  let ultimoError;
  for (const [nombre, fn] of [['bitunix', velasBitunix], ['binance', velasBinance]]) {
    try {
      const v = validarFrescura(await fn(intervalo, limite), intervalo);
      ultimaFuente = nombre;
      return v;
    } catch (e) {
      ultimoError = e;
      console.error(`BTC velas ${intervalo}: fuente ${nombre} falló (${e.message}); probando alterna.`);
    }
  }
  throw new Error('BTC sin velas frescas en Bitunix ni Binance: ' + ultimoError.message);
}
// Tendencia semanal objetiva: ultimo cierre semanal cerrado vs EMA20/EMA50
// semanal, desde la misma fuente en vivo (Bitunix; respaldo Binance).
// ALCISTA si precio > EMA20 > EMA50; BAJISTA si precio < EMA20 < EMA50;
// en cualquier otro caso MIXTA (no se fuerza una direccion).
function emaLast(values, period) {
  const k = 2 / (period + 1); let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
async function tendenciaSemanal() {
  const v = await velasBtc('1w', 120);
  const closes = v.filter(c => c.closeTime < Date.now()).map(c => c.c);
  const price = closes[closes.length - 1];
  const ema20 = emaLast(closes, 20), ema50 = emaLast(closes, 50);
  const label = price > ema20 && ema20 > ema50 ? 'ALCISTA'
    : price < ema20 && ema20 < ema50 ? 'BAJISTA' : 'MIXTA';
  return { label, timeframe: 'semanal', price, ema20, ema50, source: NOMBRE_FUENTE[ultimaFuente] };
}
function localHour(t) {
  return Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Monterrey', hour: 'numeric', hour12: false,
  }).format(new Date(t))) % 24;
}
function localDay(t) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Monterrey' }).format(new Date(t));
}
function signalAt(C, i) {
  const h = localHour(C[i].t);
  if (!(h >= 2 && h < 7)) return null;
  const w = C.slice(i - 2, i);
  const hi = Math.max(...w.map(x => x.h)), lo = Math.min(...w.map(x => x.l));
  if (C[i].c > hi && C[i - 1].c <= hi) return 1;
  if (C[i].c < lo && C[i - 1].c >= lo) return -1;
  return null;
}
function backtest(C) {
  const ATR = atrSeries(C);
  const trades = []; let pos = null; const days = new Set();
  for (let i = 220; i < C.length - 1; i++) {
    const c = C[i];
    if (pos && i >= pos.entryI) {
      const hitTp = pos.dir === 1 ? c.h >= pos.tp : c.l <= pos.tp;
      const hitSl = pos.dir === 1 ? c.l <= pos.sl : c.h >= pos.sl;
      let exit = null;
      if (hitSl) exit = pos.sl; else if (hitTp) exit = pos.tp;
      else if (i - pos.entryI >= 42) exit = c.c;
      if (exit !== null) {
        trades.push({ t: pos.entryT, dir: pos.dir,
          r: (pos.dir * (exit - pos.entry) - COST * pos.entry) / pos.slDist });
        pos = null;
      }
    }
    if (pos || c.t < START) continue;
    const day = localDay(c.t); if (days.has(day)) continue;
    const dir = signalAt(C, i); if (!dir) continue;
    const slDist = ATR[i] * SL_MULT; if (slDist <= 0) continue;
    const nxt = C[i + 1];
    pos = { dir, entry: nxt.o, entryI: i + 1, entryT: nxt.t, slDist,
      sl: nxt.o - dir * slDist, tp: nxt.o + dir * slDist * TP_R };
    days.add(day);
  }
  return trades;
}
function report(trades, label) {
  if (!trades.length) { console.log(label, 'sin operaciones'); return; }
  const wins = trades.filter(t => t.r > 0);
  const gw = wins.reduce((a, t) => a + t.r, 0);
  const gl = -trades.filter(t => t.r <= 0).reduce((a, t) => a + t.r, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const t of trades) { eq += t.r; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  console.log(`${label}: ${trades.length} ops, WR ${(wins.length / trades.length * 100).toFixed(1)}%, ` +
    `neto ${trades.reduce((a, t) => a + t.r, 0).toFixed(2)}R, PF ${(gw / gl).toFixed(2)}, DD ${dd.toFixed(2)}R`);
}

(async () => {
  if (process.argv[2] === '--backtest') {
    const rows = fs.readFileSync(process.argv[3], 'utf8').trim().split('\n').slice(1);
    let C = rows.map(r => { const [t, o, h, l, c, v] = r.split(',').map(Number); return { t, o, h, l, c, v }; });
    C = C.slice(0, -1);
    const tr = backtest(C);
    console.log(`Backtest BTCUSDT 4H ruptura asiatica: ${C.length} velas, TP 1.5R, SL 2xATR, costo 0.05%/lado`);
    report(tr, 'Total');
    report(tr.filter(t => t.t < SPLIT), 'Entrenamiento');
    report(tr.filter(t => t.t >= SPLIT), 'Validacion');
    report(tr.filter(t => t.dir === 1), 'LONG');
    report(tr.filter(t => t.dir === -1), 'SHORT');
    const byMonth = {};
    for (const t of tr) {
      const m = new Date(t.t).toISOString().slice(0, 7);
      byMonth[m] = byMonth[m] || { n: 0, r: 0 }; byMonth[m].n++; byMonth[m].r += t.r;
    }
    console.log(Object.entries(byMonth)
      .map(([m, v]) => `${m}: ${v.n} ops ${v.r >= 0 ? '+' : ''}${v.r.toFixed(2)}R`).join(' | '));
    return;
  }
  // Estado de la ultima alerta: --posicion-abierta
  if (process.argv[2] === '--posicion-abierta') {
    const stateFile = process.env.BTC_ASIAN_ALERT_STATE ||
      (process.env.HOME + '/workspace/btc-asian-alert-state.json');
    let st;
    try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
    catch { console.log('SIN_ALERTA'); return; }
    if (!st || !st.entryTime) { console.log('SIN_ALERTA'); return; }
    // Toques TP/SL y precio actual desde Bitunix (respaldo Binance):
    // velas 15m desde la entrada (1000 velas ≈ 10 días, cubre los 7 del plan).
    const velas15 = (await velasBtc('15m', 1000)).filter(c => c.t >= st.entryTime);
    const fuente = NOMBRE_FUENTE[ultimaFuente];
    if (Date.now() - st.entryTime >= 42 * 4 * 3600 * 1000) {
      const precio = velas15.length ? velas15[velas15.length - 1].c : null;
      console.log(`CERRADA TIEMPO ${st.direction} entrada ${st.entry} precio ${precio} (7 dias) fuente ${fuente}`); return;
    }
    for (const c of velas15) {
      const hitSl = st.direction === 'LONG' ? c.l <= st.sl : c.h >= st.sl;
      const hitTp = st.direction === 'LONG' ? c.h >= st.tp : c.l <= st.tp;
      if (hitSl) { console.log(`CERRADA SL ${st.direction} entrada ${st.entry} SL ${st.sl} fuente ${fuente}`); return; }
      if (hitTp) { console.log(`CERRADA TP ${st.direction} entrada ${st.entry} TP ${st.tp} fuente ${fuente}`); return; }
    }
    const lastClose = velas15.length ? velas15[velas15.length - 1].c : null;
    console.log(`ABIERTA ${st.direction} entrada ${st.entry} SL ${st.sl} TP ${st.tp} precio ${lastClose} fuente ${fuente}`);
    return;
  }
  if (process.argv[2] === '--tendencia') {
    console.log('TENDENCIA ' + JSON.stringify(await tendenciaSemanal())); return;
  }
  // Escaneo actual: ultima vela 4H cerrada de Bitunix (respaldo Binance)
  const C = await velasBtc('4h', 100);
  const fuenteVelas = ultimaFuente;
  const closed = C.filter(c => c.closeTime < Date.now());
  const i = closed.length - 1;
  const ATR = atrSeries(closed);
  const dir = signalAt(closed, i);
  if (!dir) { console.log('Sin ruptura valida'); console.log('FUENTE ' + NOMBRE_FUENTE[fuenteVelas]); return; }
  // Bitunix no trae la vela en formación: solo es en formación si abre
  // después de la de ruptura y aún no cierra (Binance); si no, la entrada
  // se ancla al cierre de la ruptura (≈ apertura siguiente).
  const ultima = C[C.length - 1];
  const hayFormacion = ultima.t > closed[i].t && ultima.closeTime > Date.now();
  const entry = hayFormacion ? ultima.o : closed[i].c, slDist = ATR[i] * SL_MULT;
  console.log(`ENTRADA ${dir === 1 ? 'LONG' : 'SHORT'} ~${entry.toFixed(2)} | ` +
    `SL ${(entry - dir * slDist).toFixed(2)} | TP ${(entry + dir * slDist * TP_R).toFixed(2)} (1.5R)`);
  console.log('FUENTE ' + NOMBRE_FUENTE[fuenteVelas] +
    (fuenteVelas === 'binance' ? ' (respaldo: Bitunix no respondió)' : ''));
  const w = closed.slice(i - 2, i);
  const fmtH = t => String(localHour(t)).padStart(2, '0') + ':00';
  const trend = process.argv.includes('--con-tendencia') ? await tendenciaSemanal() : undefined;
  console.log('DATOS_RUPTURA ' + JSON.stringify({
    instrument: 'BTC', direction: dir === 1 ? 'LONG' : 'SHORT', trend,
    source: NOMBRE_FUENTE[fuenteVelas],
    rangeHigh: Math.max(...w.map(x => x.h)), rangeLow: Math.min(...w.map(x => x.l)),
    breakClose: closed[i].c, breakTime: fmtH(closed[i].t),
    candles: [...w, closed[i]].map(c => ({ label: fmtH(c.t), o: c.o, h: c.h, l: c.l, c: c.c })),
  }));
})();

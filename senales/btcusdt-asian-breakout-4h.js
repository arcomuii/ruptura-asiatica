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
 * Fuente de velas del escaneo/tendencia: FUENTE_VELAS_BTC=bitunix (default,
 * perpetuo BTCUSDT, klines públicos de fapi.bitunix.com sin clave) o binance
 * (spot, la del backtest). Si la elegida falla, cae a la alterna. Ojo:
 * perpetuo vs spot difieren (2026-12-29 Bitunix cerraba ~$14-28 abajo de
 * Binance); los niveles salen de la fuente elegida.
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
// Tendencia semanal objetiva (para el video de Threads): ultimo cierre
// semanal cerrado vs EMA20/EMA50 semanal (fuente FUENTE_VELAS_BTC).
// ALCISTA si precio > EMA20 > EMA50; BAJISTA si precio < EMA20 < EMA50;
// en cualquier otro caso MIXTA (no se fuerza una direccion).
function emaLast(values, period) {
  const k = 2 / (period + 1); let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
const FUENTE_BTC = (process.env.FUENTE_VELAS_BTC || 'bitunix').toLowerCase();
const DUR_MS = { '15m': 15 * 60e3, '4h': 4 * 3600e3, '1w': 7 * 24 * 3600e3 };
async function velasFuente(nombre, intervalo, limite) {
  if (nombre === 'bitunix') {
    const j = await (await fetch('https://fapi.bitunix.com/api/v1/futures/market/kline' +
      `?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`)).json();
    if (j.code !== 0 || !Array.isArray(j.data) || !j.data.length) throw new Error('Bitunix sin velas');
    return j.data.map(k => ({ t: +k.time, o: +k.open, h: +k.high, l: +k.low, c: +k.close,
                              closeTime: +k.time + DUR_MS[intervalo] })).sort((a, b) => a.t - b.t);
  }
  const raw = await (await fetch('https://data-api.binance.vision/api/v3/klines' +
    `?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`)).json();
  if (!Array.isArray(raw) || !raw.length) throw new Error('Binance sin velas');
  return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], closeTime: k[6] }));
}
let fuenteUsadaBtc = FUENTE_BTC;
async function velasBtc(intervalo, limite) {
  const orden = FUENTE_BTC === 'binance' ? ['binance', 'bitunix'] : ['bitunix', 'binance'];
  let err;
  for (const nombre of orden) {
    try { const v = await velasFuente(nombre, intervalo, limite); fuenteUsadaBtc = nombre; return v; }
    catch (e) { err = e; console.error(`Velas BTC ${intervalo}: ${nombre} falló (${e.message}), probando alterna.`); }
  }
  throw err;
}
async function tendenciaSemanal() {
  const raw = await velasBtc('1w', 120);
  const closes = raw.filter(k => k.closeTime < Date.now()).map(k => k.c);
  const price = closes[closes.length - 1];
  const ema20 = emaLast(closes, 20), ema50 = emaLast(closes, 50);
  const label = price > ema20 && ema20 > ema50 ? 'ALCISTA'
    : price < ema20 && ema20 < ema50 ? 'BAJISTA' : 'MIXTA';
  return { label, timeframe: 'semanal', price, ema20, ema50,
           source: fuenteUsadaBtc === 'binance' ? 'Binance BTCUSDT spot' : 'Bitunix BTCUSDT perpetuo' };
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
    if (Date.now() - st.entryTime >= 42 * 4 * 3600 * 1000) {
      const tick = await (await fetch(
        'https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT')).json();
      console.log(`CERRADA TIEMPO ${st.direction} entrada ${st.entry} precio ${tick.price} (7 dias)`); return;
    }
    const raw15 = (await velasBtc('15m', 1000)).filter(k => k.t >= st.entryTime);
    for (const k of raw15) {
      const hi = k.h, lo = k.l;
      const hitSl = st.direction === 'LONG' ? lo <= st.sl : hi >= st.sl;
      const hitTp = st.direction === 'LONG' ? hi >= st.tp : lo <= st.tp;
      if (hitSl) { console.log(`CERRADA SL ${st.direction} entrada ${st.entry} SL ${st.sl}`); return; }
      if (hitTp) { console.log(`CERRADA TP ${st.direction} entrada ${st.entry} TP ${st.tp}`); return; }
    }
    const lastClose = raw15.length ? raw15[raw15.length - 1].c : null;
    console.log(`ABIERTA ${st.direction} entrada ${st.entry} SL ${st.sl} TP ${st.tp} precio ${lastClose}`);
    return;
  }
  if (process.argv[2] === '--tendencia') {
    console.log('TENDENCIA ' + JSON.stringify(await tendenciaSemanal())); return;
  }
  // Escaneo actual: ultima vela 4H cerrada (Bitunix perpetuo o Binance spot)
  const C = await velasBtc('4h', 100);
  const closed = C.filter(c => c.closeTime < Date.now());
  const forming = C[C.length - 1];
  const i = closed.length - 1;
  const ATR = atrSeries(closed);
  const dir = signalAt(closed, i);
  if (!dir) { console.log('Sin ruptura valida'); return; }
  const entry = forming.o, slDist = ATR[i] * SL_MULT;
  console.log(`ENTRADA ${dir === 1 ? 'LONG' : 'SHORT'} ~${entry.toFixed(2)} | ` +
    `SL ${(entry - dir * slDist).toFixed(2)} | TP ${(entry + dir * slDist * TP_R).toFixed(2)} (1.5R)`);
  const w = closed.slice(i - 2, i);
  const fmtH = t => String(localHour(t)).padStart(2, '0') + ':00';
  // --con-tendencia solo lo piden las tareas de video, para no frenar el aviso.
  const trend = process.argv.includes('--con-tendencia') ? await tendenciaSemanal() : undefined;
  console.log('DATOS_RUPTURA ' + JSON.stringify({
    instrument: 'BTC', direction: dir === 1 ? 'LONG' : 'SHORT', trend,
    rangeHigh: Math.max(...w.map(x => x.h)), rangeLow: Math.min(...w.map(x => x.l)),
    breakClose: closed[i].c, breakTime: fmtH(closed[i].t),
    candles: [...w, closed[i]].map(c => ({ label: fmtH(c.t), o: c.o, h: c.h, l: c.l, c: c.c })),
  }));
})();

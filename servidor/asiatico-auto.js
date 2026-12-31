#!/usr/bin/env node
/*
 * Ruptura asiática 4H automática — Bitunix (BTCUSDT perpetuo) + Capital.com (EURUSD).
 * Proceso permanente (pm2): despierta en los chequeos 06:05 y 10:05 America/Monterrey
 * y vigila cierres (TP/SL y cierre forzado a 7 días) cada 5 minutos.
 *
 * Reglas: rango = velas 18:00+22:00 Monterrey; ruptura al cierre de 02:00/06:00;
 * entrada a la apertura siguiente. EURUSD SL al punto medio (mín 1×ATR), BTC SL 2×ATR,
 * TP 1.5R, máx 1/día por instrumento, ninguna nueva con la anterior abierta.
 * Dirección: automática por tendencia semanal (DIRECCION_AUTO=true, default):
 * bajista solo SHORT, alcista solo LONG, mixta ambas. Con DIRECCION_AUTO=false
 * mandan los interruptores manuales SOLO_SHORT / SOLO_LONG. MODO=demo default.
 * Riesgo: con RIESGO_PCT en .env se recalcula según el capital real del
 * broker al arrancar, antes de abrir y tras cada cierre (interés compuesto
 * controlado, techo 1% del capital). Sin RIESGO_PCT, valores fijos.
 *
 * Uso:
 *   node asiatico-auto.js                  -> daemon (pm2)
 *   node asiatico-auto.js --una-vez        -> corre un chequeo ahora y termina
 *   node asiatico-auto.js --estado         -> muestra el estado guardado
 *   node asiatico-auto.js --simular bitunix SHORT 46678 48932 43296
 *   node asiatico-auto.js --simular capital SHORT 1.06800 1.07100 1.06350
 */
const fs = require('fs');
const path = require('path');
let cfg;
try { cfg = require('./src/config'); }
catch (e) { console.error('ERROR de configuración:', e.message); process.exit(1); }
const { log, diaMty, horaMty, diaSemanaMty, telegram, precioVigente, calcularTamano, validarNiveles } = require('./src/comun');
const senal = require('./src/senal');
const bitunix = require('./src/bitunix');
const capital = require('./src/capital');
const riesgo = require('./src/riesgo');

const ESTADO_FILE = path.join(cfg.RAIZ, 'estado.json');
function cargarEstado() {
  try { return JSON.parse(fs.readFileSync(ESTADO_FILE, 'utf8')); }
  catch { return { chequeos: {}, posiciones: {}, historial: [] }; }
}
function guardarEstado(est) { fs.writeFileSync(ESTADO_FILE, JSON.stringify(est, null, 2)); }

const BROKERS = {
  bitunix: { activo: () => cfg.ACTIVAR_BITUNIX, senal: senal.senalBtc, precio: senal.precioBtc, tendencia: senal.tendenciaBtc, api: bitunix, diario: true },
  capital: { activo: () => cfg.ACTIVAR_CAPITAL, senal: senal.senalEurusd, precio: senal.precioEurusd, tendencia: senal.tendenciaEurusd, api: capital, diario: false },
};

// Recalcula el riesgo según el capital real (si RIESGO_PCT está activo) y
// persiste el último valor conocido. Devuelve los valores para el tamaño.
async function recalcularRiesgo(nombre, est, motivo) {
  const v = await riesgo.recalcular(nombre, est, () => BROKERS[nombre].api.saldo(), motivo);
  if (cfg.RIESGO_PCT) guardarEstado(est);
  return { riesgoUsd: v.riesgoUsd, riesgoMaxUsd: v.riesgoMaxUsd, montoPosicionUsd: v.montoPosicionUsd };
}

async function chequeo(nombre, est) {
  const b = BROKERS[nombre];
  if (!b.activo()) { log(`${nombre}: desactivado en .env.`); return; }
  const hoy = diaMty();
  if (!b.diario && cfg.PAUSAS_EURUSD.includes(hoy)) { log(`${nombre}: pausa EURUSD hoy (${hoy}, PAUSAS_EURUSD); no se busca entrada. BTC sigue diario.`); return; }
  if (!b.diario && [0, 6].includes(diaSemanaMty())) { log(`${nombre}: fin de semana, EURUSD no opera.`); return; }
  const pos = est.posiciones[nombre];
  if (pos && pos.estado === 'abierta') { log(`${nombre}: ya hay posición abierta (${pos.dir} desde ${new Date(pos.abiertaEn).toISOString()}); no se busca otra.`); return; }
  if (est.historial.some(h => h.broker === nombre && h.dia === hoy)) { log(`${nombre}: ya operó hoy (${hoy}); máximo 1 al día.`); return; }

  const { senal: s, motivo } = await b.senal();
  if (!s) { log(`${nombre}: ${motivo}.`); return; }
  if (cfg.DIRECCION_AUTO) {
    let tendencia;
    try { tendencia = (await b.tendencia()).label; }
    catch (e) { log(`${nombre}: no se pudo leer la tendencia semanal (${e.message}); por seguridad no se opera.`); return; }
    s.tendencia = tendencia;
    if (!cfg.permiteDireccionAuto(s.dir, tendencia)) {
      log(`${nombre}: ruptura ${s.dir} suprimida por tendencia semanal ${tendencia} (dirección automática). No consume el máximo del día.`);
      return;
    }
    log(`${nombre}: tendencia semanal ${tendencia}, ruptura ${s.dir} permitida.`);
  } else if (!cfg.permiteDireccion(s.dir)) {
    log(`${nombre}: ruptura ${s.dir} suprimida por dirección manual (SOLO_SHORT=${cfg.SOLO_SHORT}, SOLO_LONG=${cfg.SOLO_LONG}). No consume el máximo del día.`);
    return;
  }
  try { validarNiveles(s.dir, s.entry, s.sl, s.tp); }
  catch (e) { log(`${nombre}: señal descartada. ${e.message}`); await telegram(`⚠️ Asiático 4H ${nombre}: ${e.message}`); return; }
  const precio = await b.precio();
  if (!precioVigente(s.dir, s.entry, s.sl, s.tp, precio)) {
    log(`${nombre}: señal ${s.dir} descartada, precio ${precio} ya pasó TP/SL o se alejó >0.5R de la entrada ${s.entry}.`);
    return;
  }
  log(`${nombre}: RUPTURA ${s.dir} confirmada. Abriendo en modo ${cfg.MODO}...`);
  const tamano = await recalcularRiesgo(nombre, est, 'antes de abrir');
  try {
    const registro = await b.api.abrir(s, tamano);
    est.posiciones[nombre] = { ...registro, estado: 'abierta', dia: hoy };
    guardarEstado(est);
    await telegram(`📈 Asiático 4H (${cfg.MODO}${registro.simulada ? ', simulación' : ''}): ${s.instrumento} ${s.dir} ~${s.entry} | SL ${registro.sl} | TP ${registro.tp} (1.5R) | pérdida si toca SL $${registro.riesgo}`);
  } catch (e) {
    if (e.abierta) { // abrió pero falló el TP: queda registrada como abierta
      est.posiciones[nombre] = { ...e.abierta, estado: 'abierta', dia: hoy };
      guardarEstado(est);
    }
    log(`${nombre}: ERROR al abrir: ${e.message}`);
    await telegram(`⚠️ Asiático 4H (${cfg.MODO}) ${nombre}: ${e.message}`);
  }
}

async function vigilarCierres(est) {
  for (const [nombre, b] of Object.entries(BROKERS)) {
    const pos = est.posiciones[nombre];
    if (!pos || pos.estado !== 'abierta') continue;
    try {
      let cerrada = null;
      if (Date.now() - pos.abiertaEn >= 7 * 24 * 3600 * 1000) {
        await b.api.cerrar(pos, 'TIEMPO (7 días)');
        cerrada = 'TIEMPO';
      } else {
        const sigue = await b.api.sigueAbierta(pos);
        if (sigue === false) cerrada = 'TP/SL en el broker';
        else if (sigue === null) { // demo/simulación: vigilar por precio
          const precio = await b.precio();
          if (pos.dir === 'LONG' && precio <= pos.sl) cerrada = 'SL';
          else if (pos.dir === 'LONG' && precio >= pos.tp) cerrada = 'TP';
          else if (pos.dir === 'SHORT' && precio >= pos.sl) cerrada = 'SL';
          else if (pos.dir === 'SHORT' && precio <= pos.tp) cerrada = 'TP';
        }
      }
      if (cerrada) {
        log(`${nombre}: posición ${pos.dir} CERRADA (${cerrada}).`);
        est.historial.push({ ...pos, estado: 'cerrada', cierre: cerrada, cerradaEn: Date.now() });
        delete est.posiciones[nombre];
        guardarEstado(est);
        // Interés compuesto: tras cada cierre, riesgo según el capital nuevo.
        const tamano = await recalcularRiesgo(nombre, est, 'cierre');
        await telegram(`🔔 Asiático 4H (${cfg.MODO}): ${pos.instrumento} ${pos.dir} cerrada (${cerrada}).` +
          (cfg.RIESGO_PCT ? ` Riesgo recalculado: $${tamano.riesgoUsd.toFixed(2)} por operación, candado $${tamano.riesgoMaxUsd.toFixed(2)}.` : ''));
      }
    } catch (e) {
      log(`${nombre}: error vigilando cierre: ${e.message}`);
    }
  }
}

async function correrChequeos(est) {
  for (const nombre of Object.keys(BROKERS)) {
    try { await chequeo(nombre, est); }
    catch (e) { log(`${nombre}: error en chequeo: ${e.message}`); await telegram(`⚠️ Asiático 4H ${nombre}: error en chequeo: ${e.message}`); }
  }
}

async function daemon() {
  log(`Asiático automático iniciado. MODO=${cfg.MODO} DIRECCION_AUTO=${cfg.DIRECCION_AUTO} SOLO_SHORT=${cfg.SOLO_SHORT} SOLO_LONG=${cfg.SOLO_LONG} (dirección manual=${cfg.DIRECCION}, vía ${cfg.DIRECCION_FUENTE}) ` +
    `apalancamiento=${cfg.APALANCAMIENTO}x monto=${cfg.MONTO_MODO}` +
    (cfg.RIESGO_PCT ? ` riesgo=${cfg.RIESGO_PCT}% del capital (recalcula al arrancar/antes de abrir/tras cierre, techo ${cfg.RIESGO_TECHO_PCT}%, piso $${cfg.RIESGO_MIN_USD}, candado ×${cfg.RIESGO_MAX_FACTOR})`
      : cfg.MONTO_MODO === 'riesgo' ? ` riesgo=$${cfg.RIESGO_USD}` : ` posición=$${cfg.MONTO_POSICION_USD} tope riesgo=$${cfg.RIESGO_MAX_USD}`) +
    ` | Bitunix=${cfg.ACTIVAR_BITUNIX ? 'sí' : 'no'} Capital=${cfg.ACTIVAR_CAPITAL ? 'sí' : 'no'}` +
    ` | pausas EURUSD=${cfg.PAUSAS_EURUSD.join(',') || 'ninguna'}` +
    ` | velas BTC=${cfg.FUENTE_VELAS_BTC} EURUSD=${cfg.FUENTE_VELAS_EURUSD}`);
  if (cfg.MODO === 'real') log('⚠️ MODO=real: las órdenes van con dinero real.');
  const est = cargarEstado();
  for (const nombre of Object.keys(BROKERS)) {
    if (BROKERS[nombre].activo()) await recalcularRiesgo(nombre, est, 'arranque');
  }
  let ultimoVigilancia = 0;
  for (;;) {
    const { h, m } = horaMty();
    const clave = `${diaMty()} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if ((h === 6 || h === 10) && m === 5 && !est.chequeos[clave]) {
      est.chequeos[clave] = true; guardarEstado(est);
      log(`Chequeo programado ${clave} Monterrey.`);
      await correrChequeos(est);
    }
    if (Date.now() - ultimoVigilancia >= 5 * 60 * 1000) {
      ultimoVigilancia = Date.now();
      await vigilarCierres(est);
    }
    await new Promise(r => setTimeout(r, 20000));
  }
}

async function simular() {
  const [, , , broker, dirRaw, entry, sl, tp] = process.argv;
  const dir = String(dirRaw || '').toUpperCase();
  const nums = [entry, sl, tp].map(Number);
  if (!['bitunix', 'capital'].includes(broker) || !['LONG', 'SHORT'].includes(dir) || nums.some(n => !Number.isFinite(n) || n <= 0)) {
    console.error('Uso: node asiatico-auto.js --simular <bitunix|capital> <LONG|SHORT> <entrada> <sl> <tp>');
    process.exit(2);
  }
  const [e, s, t] = nums;
  const ok = dir === 'LONG' ? (s < e && t > e) : (s > e && t < e);
  if (!ok) { console.error(`Niveles incoherentes para ${dir}: entrada ${e}, SL ${s}, TP ${t}.`); process.exit(2); }
  if (!cfg.permiteDireccion(dir)) log(`OJO: con SOLO_SHORT=${cfg.SOLO_SHORT} y SOLO_LONG=${cfg.SOLO_LONG}, una señal ${dir} real quedaría suprimida por dirección. Esto es solo el cálculo de tamaño.`);
  const senalSim = { instrumento: broker === 'bitunix' ? 'BTCUSDT' : 'EURUSD', dir, entry: e, sl: s, tp: t };
  // Valores vigentes: si RIESGO_PCT está activo, intenta leer el saldo real;
  // sin saldo usa el último conocido o los fijos (sin enviar ninguna orden).
  const estSim = cargarEstado();
  const tamano = await recalcularRiesgo(broker, estSim, 'simulación');
  // En simulación nunca se envía: se fuerza el camino demo sin credenciales.
  const registro = broker === 'bitunix'
    ? await (async () => { const prec = await bitunix.precision().catch(() => ({ base: 6, quote: 2 }));
        const size = calcularTamano({ broker, entry: e, sl: s, pasoDecimales: prec.base, ...tamano });
        const teorica = cfg.MONTO_MODO === 'riesgo' ? tamano.riesgoUsd / Math.abs(e - s) : tamano.montoPosicionUsd / e;
        log(`Bitunix ${dir} ~${e} | SL ${s} | TP ${t} (1.5R)`);
        log(`Cantidad teórica: ${teorica.toFixed(6)} BTC | posición $${(teorica * e).toFixed(2)} | margen aprox $${(teorica * e / cfg.APALANCAMIENTO).toFixed(2)} a ${cfg.APALANCAMIENTO}x`);
        log(`Cantidad ejecutable: ${size.qty} BTC (Bitunix acepta pasos de ${Math.pow(10, -prec.base)} BTC; se redondea hacia abajo, nunca arriesga de más) | posición $${size.nocional.toFixed(2)} | margen aprox $${size.margen.toFixed(2)} | pérdida si toca SL $${size.riesgoReal.toFixed(2)}`);
        log('SIMULACIÓN: no se envió ninguna orden.');
        return size; })()
    : await (async () => { const size = calcularTamano({ broker, entry: e, sl: s, ...tamano });
        log(`Capital.com EURUSD ${dir} ~${e} | SL ${s} | TP ${t} (1.5R) | ${size.qty} unidades | posición $${size.nocional.toFixed(2)} | pérdida si toca SL $${size.riesgoReal.toFixed(2)}`);
        log('SIMULACIÓN: no se envió ninguna orden.');
        return size; })();
  return registro;
}

(async () => {
  const arg = process.argv[2];
  if (arg === '--simular') { await simular(); return; }
  if (arg === '--estado') { console.log(JSON.stringify(cargarEstado(), null, 2)); return; }
  if (arg === '--una-vez') {
    log(`Chequeo manual (--una-vez). MODO=${cfg.MODO} SOLO_SHORT=${cfg.SOLO_SHORT} SOLO_LONG=${cfg.SOLO_LONG} (dirección=${cfg.DIRECCION}).`);
    const est = cargarEstado();
    for (const nombre of Object.keys(BROKERS)) {
      if (BROKERS[nombre].activo()) await recalcularRiesgo(nombre, est, 'arranque');
    }
    await vigilarCierres(est);
    await correrChequeos(est);
    return;
  }
  await daemon();
})().catch(e => { console.error('Error fatal:', e.message); process.exit(1); });

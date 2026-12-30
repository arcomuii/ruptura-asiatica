// Interés compuesto controlado: recalcula el riesgo según el capital real.
//
// Si RIESGO_PCT está definido en .env, manda sobre RIESGO_USD fijo:
//   RIESGO_USD     = capital × RIESGO_PCT%          (ej. 125.37 × 0.7% = $0.88)
//   RIESGO_MAX_USD = RIESGO_USD × RIESGO_MAX_FACTOR (ej. 0.88 × 1.67 = $1.47)
//   MONTO_POSICION_USD = capital × MONTO_POSICION_PCT% (solo si esa variable
//                        está definida; si no, queda el fijo de .env)
// Guardas: piso RIESGO_MIN_USD (default $0.30) y techo duro RIESGO_TECHO_PCT
// (default 1% del capital): nunca se arriesga más del techo por operación,
// aunque RIESGO_PCT diga otra cosa; el techo gana incluso sobre el piso.
// Se recalcula al arrancar, antes de abrir y tras cada cierre, leyendo el
// saldo real del broker (Bitunix futuros / Capital.com). Si el saldo no se
// puede leer (sin claves, demo sin sesión, error), se usa el último valor
// conocido guardado en estado.json o, si no hay, los fijos de .env: nunca
// truena ni opera con valores absurdos.
// Sin RIESGO_PCT en .env, todo se comporta como antes (valores fijos).
const cfg = require('./config');
const { log } = require('./comun');

const redondearCent = v => Math.round(v * 100) / 100;

// Cálculo puro (probable en test-riesgo.js). capital en USD.
function calcularDesdeCapital(capital, opciones = {}) {
  const pct = opciones.pct ?? cfg.RIESGO_PCT;
  const factor = opciones.factor ?? cfg.RIESGO_MAX_FACTOR;
  const piso = opciones.piso ?? cfg.RIESGO_MIN_USD;
  const techoPct = opciones.techoPct ?? cfg.RIESGO_TECHO_PCT;
  const posicionPct = opciones.posicionPct ?? cfg.MONTO_POSICION_PCT;
  if (!Number.isFinite(capital) || capital <= 0 || capital > 10_000_000) {
    throw new Error(`Capital inválido para recalcular riesgo: ${capital}`);
  }
  const techo = capital * techoPct / 100;
  let riesgo = capital * pct / 100;
  let nota = '';
  if (riesgo > techo) { riesgo = techo; nota = ` (recortado al techo ${techoPct}% del capital)`; }
  if (riesgo < piso && piso <= techo) { riesgo = piso; nota = ` (subido al piso $${piso.toFixed(2)})`; }
  riesgo = redondearCent(riesgo);
  if (riesgo > techo) riesgo = Math.floor(techo * 100) / 100; // el redondeo no rompe el techo
  if (!(riesgo > 0)) throw new Error(`Riesgo recalculado inválido con capital $${capital}`);
  return {
    capital: redondearCent(capital),
    riesgoUsd: riesgo,
    riesgoMaxUsd: redondearCent(riesgo * factor),
    montoPosicionUsd: posicionPct ? redondearCent(capital * posicionPct / 100) : cfg.MONTO_POSICION_USD,
    nota,
  };
}

function valoresFijos() {
  return {
    capital: null,
    riesgoUsd: cfg.RIESGO_USD,
    riesgoMaxUsd: cfg.RIESGO_MAX_USD,
    montoPosicionUsd: cfg.MONTO_POSICION_USD,
    fuente: 'fijos de .env',
  };
}

// Recalcula para un broker y persiste el último valor conocido en el estado.
// leerSaldo: async () => capital USD o null si no se puede leer.
// motivo: 'arranque' | 'antes de abrir' | 'cierre' (solo para el log).
async function recalcular(nombre, est, leerSaldo, motivo) {
  if (!cfg.RIESGO_PCT) return valoresFijos();
  est.riesgo = est.riesgo || {};
  let capital = null;
  try { capital = await leerSaldo(); }
  catch (e) { log(`${nombre}: no se pudo leer el saldo para recalcular riesgo (${e.message}).`); }
  if (Number.isFinite(capital) && capital > 0 && capital <= 10_000_000) {
    const v = calcularDesdeCapital(capital);
    est.riesgo[nombre] = { ...v, actualizadoEn: Date.now() };
    log(`${nombre}: riesgo recalculado (${motivo}): capital $${v.capital.toFixed(2)} -> ` +
      `RIESGO_USD $${v.riesgoUsd.toFixed(2)} (${cfg.RIESGO_PCT}% del capital${v.nota}), ` +
      `candado RIESGO_MAX_USD $${v.riesgoMaxUsd.toFixed(2)} (×${cfg.RIESGO_MAX_FACTOR})` +
      (cfg.MONTO_POSICION_PCT ? `, posición $${v.montoPosicionUsd.toFixed(2)} (${cfg.MONTO_POSICION_PCT}%)` : '') + '.');
    return { ...v, fuente: 'saldo real' };
  }
  const ultimo = est.riesgo[nombre];
  if (ultimo && Number.isFinite(ultimo.riesgoUsd)) {
    log(`${nombre}: saldo ilegible (${motivo}); se mantiene el último riesgo conocido ` +
      `$${ultimo.riesgoUsd.toFixed(2)} (capital $${Number(ultimo.capital).toFixed(2)}).`);
    return { ...ultimo, fuente: 'último conocido' };
  }
  const fijos = valoresFijos();
  log(`${nombre}: saldo ilegible y sin valor previo (${motivo}); se usan los fijos de .env ` +
    `(riesgo $${fijos.riesgoUsd.toFixed(2)}, candado $${fijos.riesgoMaxUsd.toFixed(2)}).`);
  return fijos;
}

module.exports = { calcularDesdeCapital, valoresFijos, recalcular };

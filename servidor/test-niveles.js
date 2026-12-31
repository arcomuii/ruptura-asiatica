#!/usr/bin/env node
// Pruebas de niveles (bug 2026-12-31): Bitunix no incluye la vela en
// formación; la entrada se anclaba a la apertura de la vela de ruptura
// (51050.7) y el TP quedaba a 0.41R del fill real (49625.4).
// Uso: node test-niveles.js   (sin red, sin órdenes)
const assert = require('assert');
const { validarNiveles, precioVigente } = require('./src/comun');

// Caso real corregido: SHORT entrada ~49617.8, SL 2×ATR (1838), TP 1.5R.
assert.strictEqual(validarNiveles('SHORT', 49617.8, 51455.8, 46860.8), true);
// Niveles que salieron con el bug, medidos desde el fill real: TP a 0.41R.
assert.throws(() => validarNiveles('SHORT', 49625.4, 52888.7, 48293.7), /0\.41R/);
// Lados equivocados.
assert.throws(() => validarNiveles('SHORT', 100, 90, 85), /lado equivocado/);
assert.throws(() => validarNiveles('LONG', 100, 110, 115), /lado equivocado/);
// LONG correcto 1.5R y redondeo de broker dentro de tolerancia.
assert.strictEqual(validarNiveles('LONG', 100, 90, 115), true);
assert.strictEqual(validarNiveles('SHORT', 49625.4, 51463.4, 46868.4), true);
// Guarda de precio: el ancla vieja (51050.7) con precio 49625 ya no pasa.
assert.strictEqual(precioVigente('SHORT', 51050.7, 52888.7, 48293.7, 49625.4), false);
assert.strictEqual(precioVigente('SHORT', 49617.8, 51455.8, 46860.8, 49625.4), true);
console.log('test-niveles: todas las pruebas pasan.');

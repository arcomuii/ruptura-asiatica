# Asiático automático — Bitunix + Capital.com

Automatiza tu estrategia de **ruptura asiática 4H** en tu servidor, con proceso
permanente en **pm2**. Sin dependencias de npm (solo Node 18+).

- **BTCUSDT** en Bitunix (perpetuo) y **EURUSD** en Capital.com.
- Rango asiático = velas 4H de 18:00 y 22:00 (America/Monterrey); ruptura al
  cierre de la vela de 02:00 o 06:00; entrada a la apertura siguiente.
  El proceso chequea a las **06:05 y 10:05 Monterrey** y vigila cierres cada 5 min.
- EURUSD: SL al punto medio del rango (mínimo 1×ATR), TP 1.5R, lunes a viernes.
- BTC: SL 2×ATR, TP 1.5R, todos los días.
- Máximo 1 operación al día por instrumento, ninguna nueva mientras la anterior
  siga abierta, cierre forzado a los 7 días.
- **Dirección automática por tendencia semanal** (`DIRECCION_AUTO=true`, default): bajista solo SHORT, alcista solo LONG, mixta ambas (cierre semanal vs EMA20/EMA50). Con `DIRECCION_AUTO=false` mandan los interruptores manuales `SOLO_SHORT` / `SOLO_LONG`.
  (por defecto solo SHORT). Ver sección «Solo SHORT / Solo LONG».
- **Modo por defecto: demo.** Capital.com va contra su cuenta demo; Bitunix
  (sin demo de futuros) solo simula y lo deja en el log. Dinero real solo con
  `MODO=real` en tu `.env`.

> Recuerda el contexto: en backtest la estrategia rindió +33R (EURUSD) y +36R
> (BTC spot) en 4 años, con drawdowns grandes y años negativos; en perpetuos
> BTC rindió menos y el último año no validó. Es candidata en validación,
> no ventaja probada. Déjala en demo hasta que tú decidas.

## Instalación

```bash
# 1) Node 18 o más nuevo (revisa con: node --version)
# 2) Descomprime el paquete y entra a la carpeta
unzip asiatico-auto.zip
cd asiatico-auto

# 3) Crea tu configuración (claves SOLO aquí, en tu servidor)
cp .env.example .env
#    Ojo: .env.example es archivo oculto (empieza con punto); míralo con: ls -a
nano .env        # llena MODO, DIRECCION_AUTO, apalancamiento, monto y claves

# 4) Prueba sin enviar nada (simulación de tamaño)
node asiatico-auto.js --simular bitunix SHORT 46678 48932 43296
node asiatico-auto.js --simular capital SHORT 1.06800 1.07100 1.06350

# 5) Un chequeo manual con datos actuales (en demo no envía dinero real)
node asiatico-auto.js --una-vez

# 6) Instala pm2 y deja el proceso permanente
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup      # sigue la instrucción que imprima (arranque al reiniciar)
```

## Comandos pm2 útiles

```bash
pm2 status                    # ¿está corriendo?
pm2 logs asiatico-auto        # ver el log en vivo
pm2 restart asiatico-auto     # reiniciar (tras cambiar el .env)
pm2 stop asiatico-auto        # detener
pm2 delete asiatico-auto      # quitar de pm2
node asiatico-auto.js --estado  # posiciones e historial guardados
```

## Configuración (.env)

| Variable | Default | Qué hace |
|---|---|---|
| `MODO` | `demo` | `demo` = Capital demo + Bitunix simulado. `real` = dinero real. |
| `DIRECCION_AUTO` | `true` | Dirección por tendencia semanal: bajista solo SHORT, alcista solo LONG, mixta ambas. |
| `SOLO_SHORT` / `SOLO_LONG` | `true` / `false` | Dirección manual (solo con `DIRECCION_AUTO=false`). Ambos `true` = error, no opera. |
| `DIRECCION` | — | Formato anterior (`SHORT`/`LONG`/`AMBAS`); solo se usa si no están los interruptores. |
| `APALANCAMIENTO` | `5` | Bitunix (margen aislado). En Capital es de la cuenta. |
| `MONTO_MODO` | `riesgo` | `riesgo` o `posicion`. |
| `RIESGO_USD` | `0.90` | Pérdida si toca el SL (modo riesgo). Cantidad = riesgo ÷ distancia al SL. Respaldo si `RIESGO_PCT` no puede leer el saldo. |
| `MONTO_POSICION_USD` | `50` | Posición fija (modo posicion), salvo `MONTO_POSICION_PCT`. |
| `RIESGO_MAX_USD` | `1.5` | Candado: máximo aceptable si el mínimo del broker obliga a arriesgar más; arriba de eso no abre. |
| `RIESGO_PCT` | `0.7` | Interés compuesto: riesgo = % del capital real, recalculado al arrancar, antes de abrir y tras cada cierre. Vacío = valores fijos. |
| `RIESGO_MAX_FACTOR` | `1.67` | Candado = riesgo recalculado × factor (1.5/0.90). |
| `RIESGO_MIN_USD` / `RIESGO_TECHO_PCT` | `0.30` / `1` | Piso del riesgo y techo duro: nunca más del 1% del capital por operación. |
| `MONTO_POSICION_PCT` | vacío | Si se define, la posición (modo posicion) también es % del capital. |
| `ACTIVAR_BITUNIX` / `ACTIVAR_CAPITAL` | `si` | Apaga un broker sin borrar claves. |
| `PAUSAS_EURUSD` | `2026-12-31,2027-01-01` | Fechas Monterrey sin entrada EURUSD (fin de año; BTC sigue diario). Vacío = sin pausas. |
| `CAPITAL_MIN_UNIDADES` | `100` | Mínimo EURUSD de Capital.com. Si tu riesgo da menos, **no abre** (no arriesga de más). |
| `FUENTE_VELAS_BTC` | `bitunix` | Velas BTC: `bitunix` (perpetuo, klines públicos sin clave) o `binance` (spot). |
| `FUENTE_VELAS_EURUSD` | `capital` | Velas EURUSD: `capital` (broker, con la sesión de `.env`) o `twelvedata`. |
| `TWELVEDATA_API_KEY` | `demo` | Respaldo EURUSD. La demo alcanza para 2 chequeos/día. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | vacío | Avisos opcionales de apertura/cierre/error. |

## Interés compuesto controlado (riesgo según capital)

Con `RIESGO_PCT` definido en `.env`, el riesgo deja de ser un monto fijo y
pasa a ser un **porcentaje de tu capital real**, recalculado automáticamente
**al arrancar, antes de abrir y tras cada cierre** (TP, SL o 7 días),
leyendo el saldo del broker de esa operación (Bitunix futuros / Capital.com):

```
RIESGO_USD     = capital × RIESGO_PCT%        ej. 125.37 × 0.7% = $0.88
RIESGO_MAX_USD = RIESGO_USD × RIESGO_MAX_FACTOR   ej. 0.88 × 1.67 = $1.47
```

Con la configuración base `MONTO_MODO=riesgo`, `RIESGO_USD=0.90`,
`MONTO_POSICION_USD=50`, `RIESGO_MAX_USD=1.5` y capital de **$125.37 en
Bitunix**: riesgo **$0.88** por operación y candado **$1.47**. Si cierra en
TP (+1.5R ≈ +$1.32, capital ≈ $126.69) el siguiente riesgo sube a $0.89;
si cierra en SL, baja solo. Cada recálculo queda en el log (y en el aviso
Telegram de cierre).

Guardas:

- **Techo duro `RIESGO_TECHO_PCT=1`**: nunca más del 1% del capital por
  operación, aunque `RIESGO_PCT` diga otra cosa.
- **Piso `RIESGO_MIN_USD=0.30`**: el riesgo recalculado no baja de ahí
  (salvo que el techo del 1% sea menor, manda el techo).
- **Candado**: si el mínimo del broker obliga a arriesgar más que el riesgo
  objetivo pero no más que `RIESGO_MAX_USD`, abre con el mínimo; arriba del
  candado, no abre.
- **Saldo ilegible** (sin claves, demo sin sesión, error de red): usa el
  último valor conocido guardado en `estado.json` o los fijos de `.env`.
  Nunca truena ni opera con valores absurdos.
- `MONTO_POSICION_PCT` (opcional): en modo `posicion`, la posición también
  se recalcula como % del capital; sin definir, queda `MONTO_POSICION_USD`.
- Sin `RIESGO_PCT` (o vacío): comportamiento anterior, valores fijos.

Pruebas en simulación, sin claves ni órdenes: `node test-riesgo.js`
(cierre con ganancia/pérdida recalcula, saldo ilegible cae al fijo, techo y
piso respetados, candado con mínimo del broker) y `node test-niveles.js`
(niveles SL/TP a 1.5R, regresión del bug 2026-12-31).

> **Bug corregido 2026-12-31:** los klines de Bitunix no incluyen la vela
> en formación (Binance sí). La entrada BTC se anclaba a la apertura de la
> vela de ruptura en vez de a la siguiente, y SL/TP salían corridos (TP a
> ~0.41R del fill real). Ahora la entrada se ancla al cierre de la ruptura
> si no hay vela en formación, y hay guardas nuevas: antes de abrir se
> verifica que el TP esté a 1.5R y el SL del lado correcto, y que el precio
> vigente no se haya alejado más de 0.5R de la entrada; si no cuadra, no
> abre y lo registra.

## Fuente de velas

- **BTC `FUENTE_VELAS_BTC=bitunix`** (default): klines públicos del perpetuo
  BTCUSDT en `fapi.bitunix.com/api/v1/futures/market/kline`, sin clave.
  Verificado en vivo el 2026-12-29: las velas 4H abren en horas UTC
  múltiplos de 4 (= 18:00/22:00/02:00/06:00 Monterrey) y la semanal existe
  (`interval=1w`). Ojo: es perpetuo, no spot — ese día cerraba ~$14–28
  abajo del spot de Binance, así que rango/entrada/SL/TP salen de Bitunix.
  Con `=binance` usa el spot de Binance (la fuente del backtest).
- **EURUSD `FUENTE_VELAS_EURUSD=capital`** (default): velas del propio
  broker, `GET /api/v1/prices/EURUSD?resolution=HOUR_4|WEEK|MINUTE_15` con
  la sesión de tu `.env` (host demo o real según `MODO`), precios bid/ask en
  punto medio. La clave vive solo en tu servidor, nunca en el repo.
  **Pendiente de validar con tu cuenta demo:** alineación exacta de las
  velas 4H/semanales de Capital.com y el máximo de barras; si las 4H no
  abren en 18/22/02/06 Monterrey, el código las rechaza y cae a TwelveData.
- **Respaldo automático:** si la fuente elegida falla, no hay credenciales
  (EURUSD) o trae datos viejos, se usa la alterna y queda registrado en el
  log. Nunca se opera con velas viejas: la vela de ruptura debe haber
  cerrado hace menos de 5 horas.

Ejemplo de tamaño (riesgo $0.65, 5x): BTC SHORT entrada 46678, SL 48932 →
cantidad teórica 0.000288 BTC, posición ≈ $13.44, margen ≈ $2.69. Bitunix
acepta pasos de 0.0001 BTC, así que la cantidad ejecutable se redondea hacia
abajo a 0.0002 BTC (posición $9.34, pérdida si toca SL $0.45): nunca arriesga
más de lo configurado.
Ojo: riesgo, posición y margen son tres números distintos; el apalancamiento
solo cambia el margen, nunca la pérdida.

## Solo SHORT / Solo LONG

La dirección se controla a mano con dos interruptores en `.env`. Es la única
fuente de verdad y aplica igual a Bitunix (BTC) y Capital.com (EURUSD): la
señal contraria se suprime, no consume el máximo del día y queda en el log
como «suprimida por dirección».

```bash
# Solo SHORT (default actual)
SOLO_SHORT=true
SOLO_LONG=false

# Solo LONG (cuando decidas cambiar)
SOLO_SHORT=false
SOLO_LONG=true

# Ambas direcciones
SOLO_SHORT=false
SOLO_LONG=false
```

⚠️ **Ambos en `true` es contradictorio**: el proceso da error al arrancar y
no opera, hasta que corrijas el `.env`.

Compatibilidad: el formato anterior `DIRECCION=SHORT|LONG|AMBAS` sigue
funcionando solo si no están los interruptores en tu `.env`. Si están los
interruptores, mandan ellos y `DIRECCION` se ignora (con aviso en el log).

Para aplicar el cambio en pm2:

```bash
nano .env                  # cambia SOLO_SHORT / SOLO_LONG
pm2 restart asiatico-auto  # aplica la nueva dirección
pm2 logs asiatico-auto     # confirma: "SOLO_SHORT=... SOLO_LONG=..."
```

## Seguridad y guardas

- Claves solo en `.env` de tu servidor. Bitunix: crea claves **solo-trading,
  sin retiro**. Capital.com: su llave es de acceso total a la cuenta, por eso
  nunca la pegues en un chat ni la subas a ningún lado.
- Sin credenciales no opera (simula y lo dice en el log).
- No duplica: máximo 1 al día por instrumento y verifica posición abierta en
  el broker antes de abrir.
- Re-verifica el precio antes de enviar: si ya pasó TP/SL o se alejó más de
  1R de la entrada, descarta la señal.
- Si el mínimo del broker obliga a arriesgar más que lo configurado, bloquea.
- Bitunix: abre con SL en la orden y coloca el TP real con
  `/tpsl/place_order`. Si el TP fallara tras abrir, te avisa por log/Telegram
  que la posición SÍ quedó abierta para que pongas el TP a mano.
- Estado en `estado.json`, logs en `logs/` (y `pm2 logs`).

## Archivos

```
asiatico-auto.js        daemon + comandos (--una-vez, --estado, --simular)
src/config.js           carga .env
src/comun.js            tamaño, guardas, Telegram, hora Monterrey
src/riesgo.js           interés compuesto: riesgo según capital real
test-riesgo.js          pruebas del recálculo en simulación
test-niveles.js         pruebas de niveles 1.5R (regresión 2026-12-31)
src/senal.js            detección de ruptura (Bitunix/Binance, Capital/TwelveData)
src/bitunix.js          órdenes Bitunix (firma doble SHA256, hedge mode)
src/capital.js          órdenes Capital.com (demo/real según MODO)
ecosystem.config.js     pm2
.env.example            plantilla comentada
```

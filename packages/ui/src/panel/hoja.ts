/**
 * Las decisiones de la hoja inferior del móvil, sin DOM: de quién es un gesto, dónde se queda la
 * hoja tras un toque, un arrastre o una tecla, y cuántos píxeles mide cada altura.
 *
 * Cerrada es una parada más, la de cero píxeles: arrastrar la hoja hacia abajo la cierra con la
 * misma regla que la lleva de una altura a otra.
 */

/** Cuándo el panel es una hoja inferior y no una columna: lo contrario del `md` de Tailwind. */
export const CONSULTA_DE_LA_HOJA = "(width < 48rem)";

/** Las tres alturas de la hoja, de la más baja a la más alta. */
export const ALTURAS_HOJA = ["resumen", "media", "completa"] as const;
export type AlturaHoja = (typeof ALTURAS_HOJA)[number];

/** Dónde puede acabar un arrastre, de abajo arriba. */
const PARADAS = ["cerrada", ...ALTURAS_HOJA] as const;
export type Parada = (typeof PARADAS)[number];

/** Alto del resumen: el tirador, la cabecera de la ficha y los logos. */
export const ALTO_RESUMEN = 188;
/** Lo que deja libre arriba la hoja completa: la cabecera del mapa sigue a la vista. */
const HUECO_ARRIBA = 64;
/** Fracción de la ventana que ocupa la altura media: el mapa y la ficha a la vez. */
const FRACCION_MEDIA = 0.56;
/** Lo que queda libre arriba mientras se arrastra: la hoja no tapa la barra del navegador. */
const HUECO_MINIMO_ARRASTRE = 40;
/** Desplazamiento a partir del cual un toque pasa a ser un arrastre, en px: ningún dedo está quieto. */
const UMBRAL_DE_ARRASTRE = 10;
/** Por encima de esta velocidad (px/ms) soltar es lanzar: sigue hacia donde iba. */
const VELOCIDAD_DE_LANZAMIENTO = 0.4;
/** Lo último del gesto que cuenta para la velocidad, en ms. */
const VENTANA_DE_VELOCIDAD = 100;

/** Píxeles que mide la hoja en `altura` con una ventana de `altoVentana` px de alto. */
export const pixelesDeAltura = (altura: Parada, altoVentana: number): number => {
  const resumen = Math.min(ALTO_RESUMEN, Math.round(altoVentana * 0.4));
  const media = Math.max(resumen + 40, Math.round(altoVentana * FRACCION_MEDIA));
  const completa = Math.min(altoVentana, Math.max(media, altoVentana - HUECO_ARRIBA));
  switch (altura) {
    case "cerrada":
      return 0;
    case "resumen":
      return resumen;
    case "media":
      return Math.min(media, completa);
    case "completa":
      return completa;
  }
};

const indice = (altura: AlturaHoja): number => ALTURAS_HOJA.indexOf(altura);
const enIndice = (i: number): AlturaHoja =>
  ALTURAS_HOJA[Math.max(0, Math.min(ALTURAS_HOJA.length - 1, i))] ?? "resumen";

/** Un toque en el tirador sube una altura; desde la completa vuelve al resumen. */
export const alturaTrasToque = (actual: AlturaHoja): AlturaHoja =>
  actual === "completa" ? "resumen" : enIndice(indice(actual) + 1);

/** Lo que se ha movido el dedo desde que tocó, en px; `dy` es positivo hacia abajo. */
export interface Desplazamiento {
  readonly dx: number;
  readonly dy: number;
}

/** Si el dedo se ha movido bastante para que el gesto ya no sea un toque. */
export const esArrastre = ({ dx, dy }: Desplazamiento): boolean =>
  Math.hypot(dx, dy) >= UMBRAL_DE_ARRASTRE;

export interface Movimiento extends Desplazamiento {
  readonly enElTirador: boolean;
  /** Lo que hay bajo el dedo está desplazado: hacia abajo aún tiene recorrido. */
  readonly desplazado: boolean;
  readonly altura: AlturaHoja;
}

export type Dueno = "hoja" | "contenido";

/**
 * De quién es un gesto por la dirección que lleva: de la hoja, que se arrastra, o del contenido, que
 * se desplaza.
 *
 * En el tirador es siempre de la hoja, y en el resumen, donde el contenido no se desplaza, también.
 * Más arriba, del contenido, salvo tirar hacia abajo cuando ya está al principio.
 */
export const duenoDelGesto = (movimiento: Movimiento): Dueno => {
  const { dx, dy, enElTirador, desplazado, altura } = movimiento;
  if (enElTirador) return "hoja";
  if (Math.abs(dx) > Math.abs(dy)) return "contenido";
  return altura === "resumen" || (dy > 0 && !desplazado) ? "hoja" : "contenido";
};

/** Alto de la hoja mientras el dedo la arrastra `desplazamiento` px hacia arriba. */
export const altoDuranteArrastre = (
  inicio: number,
  desplazamiento: number,
  altoVentana: number,
): number => Math.max(0, Math.min(altoVentana - HUECO_MINIMO_ARRASTRE, inicio + desplazamiento));

/** Dónde estaba el dedo en un momento del arrastre. */
export interface Muestra {
  readonly y: number;
  /** En ms, como `Event.timeStamp`. */
  readonly t: number;
}

/**
 * Velocidad al soltar en `ahora`, en px/ms y positiva hacia arriba: lo recorrido en el último
 * instante del gesto. Con el último movimiento solo no basta: el navegador puede repetir la
 * posición justo antes de soltar, y un dedo que se para antes de levantarse no manda ninguno.
 */
export const velocidadAlSoltar = (muestras: ReadonlyArray<Muestra>, ahora: number): number => {
  const primera = muestras.find((m) => ahora - m.t <= VENTANA_DE_VELOCIDAD);
  const ultima = muestras.at(-1);
  if (primera === undefined || ultima === undefined || ahora <= primera.t) return 0;
  return (primera.y - ultima.y) / (ahora - primera.t);
};

export interface Arrastre {
  /** Alto de la hoja al soltar, en píxeles. */
  readonly pixeles: number;
  /** Velocidad al soltar en px/ms, positiva hacia arriba. */
  readonly velocidad: number;
  readonly altoVentana: number;
}

/**
 * La parada en la que se queda la hoja al soltarla. Despacio, la más cercana. Lanzada, la
 * siguiente en la dirección en que iba, aunque otra esté más cerca.
 */
export const paradaTrasArrastre = (arrastre: Arrastre): Parada => {
  const { pixeles, velocidad, altoVentana } = arrastre;
  const paradas = PARADAS.map((parada) => ({
    parada,
    pixeles: pixelesDeAltura(parada, altoVentana),
  }));
  if (velocidad >= VELOCIDAD_DE_LANZAMIENTO) {
    return paradas.find((p) => p.pixeles > pixeles)?.parada ?? "completa";
  }
  if (velocidad <= -VELOCIDAD_DE_LANZAMIENTO) {
    return paradas.findLast((p) => p.pixeles < pixeles)?.parada ?? "cerrada";
  }
  const cercana = paradas.reduce((mejor, p) =>
    Math.abs(p.pixeles - pixeles) < Math.abs(mejor.pixeles - pixeles) ? p : mejor,
  );
  return cercana.parada;
};

/**
 * La altura tras pulsar una tecla en el tirador: las flechas suben y bajan una, Inicio y Fin van
 * a los extremos. Cualquier otra tecla no hace nada.
 */
export const alturaConTecla = (actual: AlturaHoja, tecla: string): AlturaHoja | undefined => {
  switch (tecla) {
    case "ArrowUp":
      return enIndice(indice(actual) + 1);
    case "ArrowDown":
      return enIndice(indice(actual) - 1);
    case "Home":
      return "resumen";
    case "End":
      return "completa";
    default:
      return undefined;
  }
};

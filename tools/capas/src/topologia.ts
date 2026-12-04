import type { AnilloEntero } from "./gml.ts";

/**
 * Simplificación de límites que conserva la topología, como la de mapshaper: los anillos se
 * parten en arcos por los vértices donde se juntan tres recintos o más, el lado que comparten
 * dos vecinos queda como un solo arco y cada arco se simplifica una vez. Así los dos vecinos
 * siguen compartiendo exactamente el mismo límite, sin huecos ni solapes entre ellos.
 *
 * Eso no basta para buscar un punto en los recintos: dos arcos simplificados cada uno por su
 * cuenta se pueden cruzar, y lo que queda entre ellos es de dos recintos o de ninguno.
 * `simplificarArcos` los simplifica mirando los demás y `crucesDeArcos` comprueba el resultado.
 */

/** Recintos → polígonos → anillos, en millonésimas de grado (`AnilloEntero`). */
export type Recintos = ReadonlyArray<ReadonlyArray<ReadonlyArray<AnilloEntero>>>;

/** Los arcos y, con la misma forma que los recintos, las referencias de cada anillo. */
export interface Topologia {
  /** Cada arco como vértices seguidos, `[x0, y0, x1, y1, …]`, en las unidades de la entrada. */
  readonly arcos: ReadonlyArray<ReadonlyArray<number>>;
  /** Por anillo, sus arcos: `i` tal cual y `~i` al revés. */
  readonly recintos: ReadonlyArray<ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>>;
}

// Las claves juntan longitud y latitud en un número exacto: bastan para la longitud entre −33,5° y
// 33,5° y para la latitud entre 0° y 67°, con toda España dentro.
const DESPLAZAMIENTO_X = 2 ** 25;
const BASE_Y = 2 ** 26;

const claveDe = (x: number, y: number): number => {
  if (x < -DESPLAZAMIENTO_X || x >= DESPLAZAMIENTO_X || y < 0 || y >= BASE_Y) {
    throw new Error(`vértice fuera de España: ${x} ${y}`);
  }
  return (x + DESPLAZAMIENTO_X) * BASE_Y + y;
};

const xDe = (clave: number): number => Math.floor(clave / BASE_Y) - DESPLAZAMIENTO_X;
const yDe = (clave: number): number => clave % BASE_Y;

/**
 * Las claves de un anillo, sin repetir el primer vértice al final y sin pelos: un tramo que va a
 * un vértice y vuelve por donde ha ido no encierra nada, y dejaría un arco tendido sobre sí mismo.
 * Los límites del IGN del 10/08/2026 traen tres, de 10 a 20 cm, entre Ballesteros de Calatrava y
 * Ciudad Real y entre Agüimes e Ingenio.
 */
const clavesDe = (anillo: AnilloEntero): Array<number> => {
  const claves: Array<number> = [];
  for (let k = 0; k + 3 < anillo.length; k += 2) {
    const clave = claveDe(anillo[k] ?? 0, anillo[k + 1] ?? 0);
    if (clave === claves.at(-1)) continue;
    // De `a` a `b` y otra vez a `a`: sobra `b`.
    if (clave === claves.at(-2)) claves.pop();
    else claves.push(clave);
  }
  // Lo mismo donde el anillo se cierra.
  for (;;) {
    if (claves.length > 1 && claves[0] === claves.at(-1)) claves.pop();
    else if (claves.length > 2 && claves[1] === claves.at(-1)) claves.shift();
    else if (claves.length > 2 && claves[0] === claves.at(-2)) claves.pop();
    else return claves;
  }
};

/**
 * Los vértices donde se parten los anillos: los que tienen vecinos distintos en dos anillos,
 * como el punto donde se juntan tres municipios o donde un límite compartido llega a la costa.
 */
const unionesDe = (anillos: ReadonlyArray<ReadonlyArray<number>>): ReadonlySet<number> => {
  const vistos = new Map<number, number>();
  const anteriores: Array<number> = [];
  const siguientes: Array<number> = [];
  const uniones = new Set<number>();
  for (const claves of anillos) {
    const n = claves.length;
    for (let k = 0; k < n; k++) {
      const clave = claves[k] ?? 0;
      const anterior = claves[(k + n - 1) % n] ?? 0;
      const siguiente = claves[(k + 1) % n] ?? 0;
      const visto = vistos.get(clave);
      if (visto === undefined) {
        vistos.set(clave, anteriores.length);
        anteriores.push(anterior);
        siguientes.push(siguiente);
      } else if (!uniones.has(clave)) {
        const a = anteriores[visto];
        const s = siguientes[visto];
        if (!((a === anterior && s === siguiente) || (a === siguiente && s === anterior))) {
          uniones.add(clave);
        }
      }
    }
  }
  return uniones;
};

/** Parte un anillo en tramos que empiezan y acaban en una unión, o lo deja entero y canónico. */
const tramosDe = (
  claves: ReadonlyArray<number>,
  uniones: ReadonlySet<number>,
): Array<Array<number>> => {
  const n = claves.length;
  const primera = claves.findIndex((c) => uniones.has(c));
  if (primera === -1) {
    // Sin uniones es un arco cerrado. Empieza en su vértice menor, así el mismo anillo en dos
    // recintos, como un enclave y el agujero que llena, da el mismo arco.
    let menor = 0;
    for (let k = 1; k < n; k++) if ((claves[k] ?? 0) < (claves[menor] ?? 0)) menor = k;
    const girado = [...claves.slice(menor), ...claves.slice(0, menor)];
    return [[...girado, girado[0] ?? 0]];
  }
  const tramos: Array<Array<number>> = [];
  let tramo = [claves[primera] ?? 0];
  for (let paso = 1; paso <= n; paso++) {
    const clave = claves[(primera + paso) % n] ?? 0;
    tramo.push(clave);
    if (uniones.has(clave)) {
      tramos.push(tramo);
      tramo = [clave];
    }
  }
  return tramos;
};

const iguales = (a: ReadonlyArray<number>, b: ReadonlyArray<number>, alReves: boolean) => {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) {
    if (a[k] !== b[alReves ? b.length - 1 - k : k]) return false;
  }
  return true;
};

/**
 * Parte los anillos de los recintos en arcos compartidos. Dos anillos que recorren el mismo
 * límite, en el mismo sentido o al revés, acaban apuntando al mismo arco. Lanza un error si un
 * vértice cae fuera del rango de las claves.
 */
export const construirTopologia = (recintos: Recintos): Topologia => {
  const clavesDeAnillos = recintos.map((poligonos) =>
    poligonos.map((anillos) => anillos.map(clavesDe)),
  );
  const uniones = unionesDe(clavesDeAnillos.flat(2));
  const arcos: Array<ReadonlyArray<number>> = [];
  const porExtremos = new Map<string, Array<number>>();
  const referenciaDe = (tramo: ReadonlyArray<number>): number => {
    const primero = tramo[0] ?? 0;
    const ultimo = tramo.at(-1) ?? 0;
    for (const i of porExtremos.get(`${primero},${ultimo}`) ?? []) {
      if (iguales(tramo, arcos[i] ?? [], false)) return i;
    }
    for (const i of porExtremos.get(`${ultimo},${primero}`) ?? []) {
      if (iguales(tramo, arcos[i] ?? [], true)) return ~i;
    }
    const i = arcos.length;
    arcos.push(tramo);
    const clave = `${primero},${ultimo}`;
    const lista = porExtremos.get(clave);
    if (lista === undefined) porExtremos.set(clave, [i]);
    else lista.push(i);
    return i;
  };
  const referencias = clavesDeAnillos.map((poligonos) =>
    poligonos.map((anillos) =>
      anillos.map((claves) => tramosDe(claves, uniones).map(referenciaDe)),
    ),
  );
  return {
    arcos: arcos.map((claves) => claves.flatMap((clave) => [xDe(clave), yDe(clave)])),
    recintos: referencias,
  };
};

/** Metros en un grado de latitud, con el radio medio de la Tierra. */
const METROS_POR_GRADO = 111_195;

/** Distancia de `p` al segmento de `a` a `b`, todo en metros. */
const distanciaAlSegmento = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const largo = dx * dx + dy * dy;
  const t = largo === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / largo));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

/**
 * El giro de `a` a `b` a `c`: positivo a la izquierda, negativo a la derecha y cero si están en
 * línea. Con vértices enteros es exacto mientras las diferencias quepan en 26 bits, de sobra para
 * dos puntos de España en millonésimas de grado.
 */
const giro = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Si `p`, que está en la recta de `a` a `b`, cae entre los dos. */
const entre = (ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean =>
  px >= Math.min(ax, bx) &&
  px <= Math.max(ax, bx) &&
  py >= Math.min(ay, by) &&
  py <= Math.max(ay, by);

/**
 * Si un punto cae en la cuña que cierran el tramo de `desde` a `hasta` de un arco y la cuerda que
 * lo sustituiría, o en su borde. Todo en enteros, sin redondeos.
 */
const enLaCuna = (
  arco: ReadonlyArray<number>,
  desde: number,
  hasta: number,
  px: number,
  py: number,
): boolean => {
  let dentro = false;
  for (let k = desde; k <= hasta; k++) {
    const m = k === hasta ? desde : k + 1;
    const x1 = arco[2 * k] ?? 0;
    const y1 = arco[2 * k + 1] ?? 0;
    const x2 = arco[2 * m] ?? 0;
    const y2 = arco[2 * m + 1] ?? 0;
    const lado = giro(x1, y1, x2, y2, px, py);
    if (lado === 0 && entre(x1, y1, x2, y2, px, py)) return true;
    if (y1 > py !== y2 > py && (y1 < y2 ? lado > 0 : lado < 0)) dentro = !dentro;
  }
  return dentro;
};

/** Oeste, sur, este y norte, en las unidades de los arcos. */
type CajaEntera = readonly [number, number, number, number];

/**
 * Si sustituir el tramo de `desde` a `hasta` de un arco por su cuerda cambiaría la topología.
 * `caja` es la del tramo.
 */
type Estorbo = (desde: number, hasta: number, caja: CajaEntera) => boolean;

/** La caja de los vértices de `desde` a `hasta` de un arco. */
const cajaDelTramo = (arco: ReadonlyArray<number>, desde: number, hasta: number): CajaEntera => {
  let [oeste, sur, este, norte] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = desde; k <= hasta; k++) {
    oeste = Math.min(oeste, arco[2 * k] ?? 0);
    este = Math.max(este, arco[2 * k] ?? 0);
    sur = Math.min(sur, arco[2 * k + 1] ?? 0);
    norte = Math.max(norte, arco[2 * k + 1] ?? 0);
  }
  return [oeste, sur, este, norte];
};

/**
 * Douglas-Peucker sobre un arco. Un tramo se sustituye por su cuerda si ningún vértice se aparta
 * de ella más de la tolerancia y, además, nada `estorba`.
 */
const simplificar = (
  arco: ReadonlyArray<number>,
  toleranciaMetros: number,
  porGrado: number,
  estorba: Estorbo | undefined,
): ReadonlyArray<number> => {
  const n = arco.length / 2;
  if (n <= 3) return arco;
  const latitud = (arco[1] ?? 0) / porGrado;
  const escalaX = (METROS_POR_GRADO * Math.cos((latitud * Math.PI) / 180)) / porGrado;
  const escalaY = METROS_POR_GRADO / porGrado;
  const x = (k: number) => ((arco[2 * k] ?? 0) - (arco[0] ?? 0)) * escalaX;
  const y = (k: number) => ((arco[2 * k + 1] ?? 0) - (arco[1] ?? 0)) * escalaY;
  const guardar = new Uint8Array(n);
  guardar[0] = 1;
  guardar[n - 1] = 1;
  const pendientes: Array<readonly [number, number, boolean]> = [];
  const cerrado = arco[0] === arco.at(-2) && arco[1] === arco.at(-1);
  if (cerrado) {
    // Un arco cerrado se parte por el vértice más lejano al primero.
    let lejano = 1;
    for (let k = 2; k < n - 1; k++) {
      if (Math.hypot(x(k), y(k)) > Math.hypot(x(lejano), y(lejano))) lejano = k;
    }
    guardar[lejano] = 1;
    pendientes.push([0, lejano, true], [lejano, n - 1, true]);
  } else {
    pendientes.push([0, n - 1, true]);
  }
  while (pendientes.length > 0) {
    const [desde, hasta, forzar] = pendientes.pop() ?? [0, 0, false];
    if (hasta - desde < 2) continue;
    let peor = desde + 1;
    let distancia = -1;
    for (let k = desde + 1; k < hasta; k++) {
      const d = distanciaAlSegmento(x(k), y(k), x(desde), y(desde), x(hasta), y(hasta));
      if (d > distancia) {
        distancia = d;
        peor = k;
      }
    }
    const partir =
      forzar ||
      distancia > toleranciaMetros ||
      (estorba !== undefined && estorba(desde, hasta, cajaDelTramo(arco, desde, hasta)));
    if (partir) {
      guardar[peor] = 1;
      pendientes.push([desde, peor, false], [peor, hasta, false]);
    }
  }
  const simplificado: Array<number> = [];
  for (let k = 0; k < n; k++) {
    if (guardar[k] === 1) simplificado.push(arco[2 * k] ?? 0, arco[2 * k + 1] ?? 0);
  }
  return simplificado;
};

/**
 * Douglas-Peucker sobre un arco suelto con la tolerancia en metros, en el plano local de su
 * primer vértice. Cada tramo que se parte guarda al menos su vértice más lejano, así que un
 * anillo nunca se queda en una línea: uno de dos arcos conserva cuatro vértices, y un arco
 * cerrado, al menos cuatro. `porGrado` son las unidades de la entrada en un grado.
 *
 * No mira lo que hay alrededor. Sirve para una línea que se dibuja. Los arcos de unos recintos en
 * los que después se busca un punto pueden acabar cruzándose: para ellos está `simplificarArcos`.
 */
export const simplificarArco = (
  arco: ReadonlyArray<number>,
  toleranciaMetros: number,
  porGrado: number,
): ReadonlyArray<number> => simplificar(arco, toleranciaMetros, porGrado, undefined);

/** Las celdas de las rejillas, por grado: de unos 200 m de lado. */
const CELDAS_POR_GRADO = 500;

/** La clave de una celda. Vale para columnas y filas de ±2²⁰. */
const claveDeCelda = (columna: number, fila: number): number =>
  (columna + 2 ** 20) * 2 ** 21 + (fila + 2 ** 20);

/** Apunta `valor` en la celda `clave` de una rejilla. */
const apuntar = (celdas: Map<number, Array<number>>, clave: number, valor: number): void => {
  const celda = celdas.get(clave);
  if (celda === undefined) celdas.set(clave, [valor]);
  else celda.push(valor);
};

/** Todos los vértices de unos arcos, seguidos, y los de cada celda de una rejilla. */
interface VerticesEnRejilla {
  /** Lado de las celdas, en las unidades de los arcos. */
  readonly lado: number;
  /** El vértice `k` del arco `a` es el `inicios[a] + k`. */
  readonly inicios: ReadonlyArray<number>;
  readonly xs: Int32Array;
  readonly ys: Int32Array;
  readonly celdas: ReadonlyMap<number, ReadonlyArray<number>>;
}

const verticesEnRejilla = (
  arcos: ReadonlyArray<ReadonlyArray<number>>,
  porGrado: number,
): VerticesEnRejilla => {
  const lado = Math.max(1, Math.round(porGrado / CELDAS_POR_GRADO));
  const inicios: Array<number> = [];
  let cuantos = 0;
  for (const arco of arcos) {
    inicios.push(cuantos);
    cuantos += arco.length / 2;
  }
  const xs = new Int32Array(cuantos);
  const ys = new Int32Array(cuantos);
  const celdas = new Map<number, Array<number>>();
  for (const [a, arco] of arcos.entries()) {
    const inicio = inicios[a] ?? 0;
    for (let k = 0; 2 * k + 1 < arco.length; k++) {
      const px = arco[2 * k] ?? 0;
      const py = arco[2 * k + 1] ?? 0;
      if (!Number.isInteger(px) || !Number.isInteger(py)) {
        throw new Error(`vértice sin redondear: ${px} ${py}`);
      }
      xs[inicio + k] = px;
      ys[inicio + k] = py;
      apuntar(celdas, claveDeCelda(Math.floor(px / lado), Math.floor(py / lado)), inicio + k);
    }
  }
  return { lado, inicios, xs, ys, celdas };
};

/**
 * Si en la cuña del tramo de `desde` a `hasta` del arco `a`, o en su borde, hay algún vértice
 * que no sea del propio tramo ni uno de los extremos de su cuerda, donde puede empezar otro arco.
 */
const hayVerticeEnLaCuna = (
  { lado, inicios, xs, ys, celdas }: VerticesEnRejilla,
  arco: ReadonlyArray<number>,
  a: number,
  desde: number,
  hasta: number,
  [oeste, sur, este, norte]: CajaEntera,
): boolean => {
  const primero = (inicios[a] ?? 0) + desde;
  const ultimo = (inicios[a] ?? 0) + hasta;
  const esExtremo = (px: number, py: number) =>
    (px === arco[2 * desde] && py === arco[2 * desde + 1]) ||
    (px === arco[2 * hasta] && py === arco[2 * hasta + 1]);
  const estorba = (v: number): boolean => {
    if (v >= primero && v <= ultimo) return false;
    const px = xs[v] ?? 0;
    const py = ys[v] ?? 0;
    if (px < oeste || px > este || py < sur || py > norte || esExtremo(px, py)) return false;
    return enLaCuna(arco, desde, hasta, px, py);
  };
  const hastaColumna = Math.floor(este / lado);
  const hastaFila = Math.floor(norte / lado);
  for (let columna = Math.floor(oeste / lado); columna <= hastaColumna; columna++) {
    for (let fila = Math.floor(sur / lado); fila <= hastaFila; fila++) {
      if ((celdas.get(claveDeCelda(columna, fila)) ?? []).some(estorba)) return true;
    }
  }
  return false;
};

/**
 * Simplifica a la vez todos los arcos de una topología, con vértices enteros, sin cambiarla. Es
 * el Douglas-Peucker de `simplificarArco` con una condición más, la de De Berg, Van Kreveld y
 * Schirra (1998): un tramo solo se sustituye por su cuerda si en la cuña que cierran los dos, o
 * en su borde, no hay ningún vértice de los límites completos, ni de otro arco ni del resto del
 * suyo. Si lo hay, el tramo se parte por su vértice más lejano, como si se pasara de la
 * tolerancia.
 *
 * Con eso, si los arcos de entrada no se cruzan, los simplificados tampoco. Una cuerda que
 * cruzara a otra tendría que salir de la cuña de esta por el límite completo, que no se cruza con
 * nada, o acabar dentro, y sus extremos son vértices. Ninguna cuerda entra en la cuña de otra, así
 * que cada tramo se puede llevar a su cuerda sin tocar nada: los recintos siguen teniendo los
 * mismos vecinos en el mismo orden, un enclave sigue dentro del recinto que lo rodea y un corredor
 * estrecho no se cierra. Cada arco sale igual sea cual sea el orden de los arcos.
 */
export const simplificarArcos = (
  arcos: ReadonlyArray<ReadonlyArray<number>>,
  toleranciaMetros: number,
  porGrado: number,
): ReadonlyArray<ReadonlyArray<number>> => {
  const vertices = verticesEnRejilla(arcos, porGrado);
  return arcos.map((arco, a) =>
    simplificar(arco, toleranciaMetros, porGrado, (desde, hasta, caja) =>
      hayVerticeEnLaCuna(vertices, arco, a, desde, hasta, caja),
    ),
  );
};

/** Dos segmentos de unos arcos que se tocan donde no deben. */
export interface Cruce {
  /** Los dos arcos, por su posición. Pueden ser el mismo. */
  readonly arcos: readonly [number, number];
  /** El primer vértice de uno de los dos segmentos, para encontrarlos. */
  readonly en: readonly [number, number];
}

/** Un segmento: sus dos extremos. */
type Segmento = readonly [number, number, number, number];

/** Si las cajas de dos segmentos no se tocan. */
const lejos = ([ax, ay, bx, by]: Segmento, [cx, cy, dx, dy]: Segmento): boolean =>
  Math.max(ax, bx) < Math.min(cx, dx) ||
  Math.max(cx, dx) < Math.min(ax, bx) ||
  Math.max(ay, by) < Math.min(cy, dy) ||
  Math.max(cy, dy) < Math.min(ay, by);

/** Si un punto es uno de los dos extremos de un segmento. */
const esExtremoDe = ([ax, ay, bx, by]: Segmento, px: number, py: number): boolean =>
  (px === ax && py === ay) || (px === bx && py === by);

/** Si algún extremo de `s` cae sobre `t` sin ser un extremo de `t`. */
const acabaSobre = (s: Segmento, t: Segmento): boolean => {
  const [cx, cy, dx, dy] = t;
  for (const [px, py] of [
    [s[0], s[1]],
    [s[2], s[3]],
  ] as const) {
    if (
      giro(cx, cy, dx, dy, px, py) === 0 &&
      entre(cx, cy, dx, dy, px, py) &&
      !esExtremoDe(t, px, py)
    ) {
      return true;
    }
  }
  return false;
};

/** Si dos segmentos se atraviesan: cada uno deja un extremo del otro a cada lado. */
const seAtraviesan = ([ax, ay, bx, by]: Segmento, [cx, cy, dx, dy]: Segmento): boolean => {
  const a = giro(cx, cy, dx, dy, ax, ay);
  const b = giro(cx, cy, dx, dy, bx, by);
  const c = giro(ax, ay, bx, by, cx, cy);
  const d = giro(ax, ay, bx, by, dx, dy);
  return ((a > 0 && b < 0) || (a < 0 && b > 0)) && ((c > 0 && d < 0) || (c < 0 && d > 0));
};

/** Si dos segmentos se tocan en algún punto que no es un extremo de los dos. */
const seTocanMal = (s: Segmento, t: Segmento): boolean => {
  if (lejos(s, t)) return false;
  if (seAtraviesan(s, t) || acabaSobre(s, t) || acabaSobre(t, s)) return true;
  // El mismo segmento dos veces.
  return esExtremoDe(s, t[0], t[1]) && esExtremoDe(s, t[2], t[3]);
};

/** Los segmentos de unos arcos, con su arco, y los de cada celda de una rejilla que tocan. */
const segmentosEnRejilla = (arcos: ReadonlyArray<ReadonlyArray<number>>, porGrado: number) => {
  const lado = Math.max(1, Math.round(porGrado / CELDAS_POR_GRADO));
  const segmentos: Array<Segmento> = [];
  const deArco: Array<number> = [];
  const celdas = new Map<number, Array<number>>();
  for (const [a, arco] of arcos.entries()) {
    for (let k = 0; 2 * k + 3 < arco.length; k++) {
      const x1 = arco[2 * k] ?? 0;
      const y1 = arco[2 * k + 1] ?? 0;
      const x2 = arco[2 * k + 2] ?? 0;
      const y2 = arco[2 * k + 3] ?? 0;
      if (x1 === x2 && y1 === y2) continue;
      const s = segmentos.length;
      segmentos.push([x1, y1, x2, y2]);
      deArco.push(a);
      const hastaColumna = Math.floor(Math.max(x1, x2) / lado);
      const hastaFila = Math.floor(Math.max(y1, y2) / lado);
      for (let columna = Math.floor(Math.min(x1, x2) / lado); columna <= hastaColumna; columna++) {
        for (let fila = Math.floor(Math.min(y1, y2) / lado); fila <= hastaFila; fila++) {
          apuntar(celdas, claveDeCelda(columna, fila), s);
        }
      }
    }
  }
  return { segmentos, deArco, celdas };
};

/**
 * Los segmentos de unos arcos, con vértices enteros, que se tocan en algún punto que no es un
 * extremo de los dos: se cruzan, uno acaba en medio del otro o van uno encima del otro. Dos
 * segmentos seguidos de un arco, o dos arcos que salen del mismo vértice, solo comparten un
 * extremo y no cuentan. Si no devuelve ninguno, los arcos parten el plano sin pisarse. Es una
 * comprobación aparte de `simplificarArcos`: no comparte con ella más que el giro.
 */
export const crucesDeArcos = (
  arcos: ReadonlyArray<ReadonlyArray<number>>,
  porGrado: number,
): ReadonlyArray<Cruce> => {
  const { segmentos, deArco, celdas } = segmentosEnRejilla(arcos, porGrado);
  const cruces: Array<Cruce> = [];
  const vistos = new Set<number>();
  for (const celda of celdas.values()) {
    for (const [i, s] of celda.entries()) {
      const uno = segmentos[s];
      if (uno === undefined) continue;
      for (const t of celda.slice(i + 1)) {
        const otro = segmentos[t];
        const par = s * segmentos.length + t;
        if (otro === undefined || vistos.has(par) || !seTocanMal(uno, otro)) continue;
        vistos.add(par);
        cruces.push({ arcos: [deArco[s] ?? 0, deArco[t] ?? 0], en: [uno[0], uno[1]] });
      }
    }
  }
  return cruces;
};

/**
 * Un arco con otra resolución, `divisor` veces más gruesa, y en diferencias: `[x0, y0, dx1, dy1,
 * …]`. Si dos vértices seguidos caen en el mismo punto, se queda uno; los extremos, que
 * comparten los arcos vecinos, no se pierden nunca.
 */
export const codificarArco = (arco: ReadonlyArray<number>, divisor: number): Array<number> => {
  const puntos: Array<number> = [];
  const n = arco.length / 2;
  for (let k = 0; k < n; k++) {
    const x = Math.round((arco[2 * k] ?? 0) / divisor);
    const y = Math.round((arco[2 * k + 1] ?? 0) / divisor);
    const repetido = puntos.length > 0 && puntos.at(-2) === x && puntos.at(-1) === y;
    if (!repetido) puntos.push(x, y);
    else if (k === n - 1 && puntos.length === 2) puntos.push(x, y);
  }
  return puntos.map((valor, k) => (k < 2 ? valor : valor - (puntos[k - 2] ?? 0)));
};

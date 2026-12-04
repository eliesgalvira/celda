import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type AnilloEntero, MILLONESIMAS } from "./gml.ts";
import { construirTopologia, crucesDeArcos, type Topologia } from "./topologia.ts";

/**
 * Costura de dos repartos del mismo territorio hechos por dos organismos (ADR 0017): del primero
 * se queda el contorno del territorio, vértice a vértice, y del segundo, las líneas de dentro.
 * Sirve para Cataluña: el contorno, con la frontera con Aragón, la Comunitat Valenciana, Francia
 * y Andorra y la costa, es el del IGN, y los límites entre municipios son los del ICGC.
 *
 * Las líneas de dentro llegan al contorno del segundo reparto, que no es el del primero. Cada una
 * se lleva, desde su último vértice que la ve, a la junta del primer contorno donde el contorno
 * pasa de un recinto al otro. Lo demás no se mueve. El resultado no se da por bueno por cómo se ha
 * hecho, sino por lo que se comprueba después, con enteros y sin tolerancias: que ninguna línea
 * toca a otra fuera de sus extremos, que cada cara del plano que queda es de un solo recinto según
 * todas las líneas que la rodean, y que entre todos los recintos miden exactamente lo que medía el
 * territorio. Si algo de eso falla, no hay costura.
 */

/** Un recinto de un reparto: su código y sus polígonos, con los anillos en millonésimas. */
export interface RecintoParaCoser {
  readonly codigo: string;
  /** Polígonos, cada uno con su anillo exterior y sus agujeros. */
  readonly poligonos: ReadonlyArray<ReadonlyArray<AnilloEntero>>;
}

/** Los dos repartos no casan: no hay costura que conserve el contorno y las líneas de dentro. */
export class CosturaImposible extends Schema.TaggedError<CosturaImposible>()("CosturaImposible", {
  motivo: Schema.String,
}) {}

/** Lo que se cose. */
export interface Repartos {
  /** Los recintos del primer reparto que forman el territorio: de ellos se queda el contorno. */
  readonly territorio: ReadonlyArray<RecintoParaCoser>;
  /**
   * Los demás recintos del primer reparto. No cambian; sirven para saber si un hueco del
   * territorio es de otro recinto o de ninguno.
   */
  readonly resto: ReadonlyArray<RecintoParaCoser>;
  /** Los recintos del segundo reparto: de ellos se quedan las líneas que los separan. */
  readonly dentro: ReadonlyArray<RecintoParaCoser>;
}

/** Lo que se ha movido al coser, para decirlo y para vigilar que no crece. */
export interface InformeDeCostura {
  /** Extremos de líneas de dentro llevados a una junta del contorno. */
  readonly extremos: number;
  /** Cuántos estaban ya en su junta, sin mover nada. */
  readonly extremosEnSuJunta: number;
  /** Lo más lejos que quedaba un extremo de su junta, en metros. */
  readonly mayorTrasladoMetros: number;
  /** Vértices de las líneas de dentro que se han quitado al llevarlas a su junta. */
  readonly verticesRecortados: number;
  /** Vértices quitados por estar en un bucle de una línea de dentro sobre sí misma. */
  readonly verticesDeBucles: number;
  /** Líneas de dentro que caen fuera del contorno, enteras o salvo sus extremos, y no se usan. */
  readonly lineasFuera: number;
  /**
   * Líneas de dentro que van de un punto a otro de su contorno sin junta en el primero y no se
   * usan: separan del contorno un trozo que el primer reparto da entero al mismo recinto.
   */
  readonly lineasSinJunta: number;
  /** Huecos del primer reparto dentro del territorio, repartidos con las líneas del segundo. */
  readonly huecos: number;
  /** Trozos del territorio que el primer reparto da a dos recintos a la vez. */
  readonly solapes: number;
}

/** Los recintos cosidos, con el código de los de dentro, y lo que se ha movido. */
export interface Costura {
  readonly recintos: ReadonlyArray<RecintoParaCoser>;
  readonly informe: InformeDeCostura;
}

/** Metros en un grado de latitud, con el radio medio de la Tierra. */
const METROS_POR_GRADO = 111_195;

/**
 * Lo que puede medir, en millonésimas de grado, un bucle de una línea sobre sí misma para que se
 * quite: 1 m. Los crea el redondeo a la resolución del IGN, de unos 10 cm, donde la fuente tiene
 * dos vértices seguidos a menos de eso. Uno mayor no es del redondeo y para la costura.
 */
const TOPE_DE_BUCLE = 10;

/** Lado de las celdas de las rejillas, en millonésimas de grado: unos 200 m. */
const LADO = 2000;

const claveDeCelda = (columna: number, fila: number): number =>
  (columna + 2 ** 20) * 2 ** 21 + (fila + 2 ** 20);

/** La clave de un vértice: cabe exacta en un número con toda España dentro. */
const claveDeVertice = (x: number, y: number): number => (x + 2 ** 25) * 2 ** 26 + y;

const enGrados = (x: number, y: number): string => `${x / MILLONESIMAS} ${y / MILLONESIMAS}`;

/**
 * El lado de `c` respecto a la recta de `a` a `b`: positivo a la izquierda, negativo a la derecha
 * y cero sobre ella. Exacto con vértices enteros.
 */
const lado = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Un segmento: sus dos extremos. */
type Segmento = readonly [number, number, number, number];

/** El segmento `k` de un arco: de su vértice `k` al siguiente. */
const segmentoDe = (arco: ReadonlyArray<number>, k: number): Segmento => [
  arco[2 * k] ?? 0,
  arco[2 * k + 1] ?? 0,
  arco[2 * k + 2] ?? 0,
  arco[2 * k + 3] ?? 0,
];

/** Si `p`, que está en la recta del segmento, cae dentro de su caja. */
const enLaCaja = ([ax, ay, bx, by]: Segmento, px: number, py: number): boolean =>
  px >= Math.min(ax, bx) &&
  px <= Math.max(ax, bx) &&
  py >= Math.min(ay, by) &&
  py <= Math.max(ay, by);

/** Si el punto está sobre el segmento, extremos incluidos. */
const sobre = (s: Segmento, px: number, py: number): boolean =>
  lado(s[0], s[1], s[2], s[3], px, py) === 0 && enLaCaja(s, px, py);

/** Si dos segmentos tienen algún punto en común, aunque sea un extremo. */
const seTocan = (s: Segmento, t: Segmento): boolean => {
  if (
    Math.max(s[0], s[2]) < Math.min(t[0], t[2]) ||
    Math.max(t[0], t[2]) < Math.min(s[0], s[2]) ||
    Math.max(s[1], s[3]) < Math.min(t[1], t[3]) ||
    Math.max(t[1], t[3]) < Math.min(s[1], s[3])
  ) {
    return false;
  }
  const a = lado(t[0], t[1], t[2], t[3], s[0], s[1]);
  const b = lado(t[0], t[1], t[2], t[3], s[2], s[3]);
  const c = lado(s[0], s[1], s[2], s[3], t[0], t[1]);
  const d = lado(s[0], s[1], s[2], s[3], t[2], t[3]);
  if (((a > 0 && b < 0) || (a < 0 && b > 0)) && ((c > 0 && d < 0) || (c < 0 && d > 0))) return true;
  return (
    (a === 0 && enLaCaja(t, s[0], s[1])) ||
    (b === 0 && enLaCaja(t, s[2], s[3])) ||
    (c === 0 && enLaCaja(s, t[0], t[1])) ||
    (d === 0 && enLaCaja(s, t[2], t[3]))
  );
};

/**
 * Si dos segmentos que se tocan solo comparten un extremo: el punto común es un extremo de los
 * dos y ninguno sigue por encima del otro.
 */
const soloCompartenUnExtremo = (s: Segmento, t: Segmento): boolean => {
  for (const [sx, sy, otroSx, otroSy] of [s, [s[2], s[3], s[0], s[1]]] as const) {
    for (const [tx, ty, otroTx, otroTy] of [t, [t[2], t[3], t[0], t[1]]] as const) {
      if (sx === tx && sy === ty) {
        return !sobre(s, otroTx, otroTy) && !sobre(t, otroSx, otroSy);
      }
    }
  }
  return false;
};

/** Dos veces el área de un anillo cerrado, con su signo: positiva si gira a la izquierda. */
const areaDoble = (anillo: ArrayLike<number>): bigint => {
  let suma = 0n;
  for (let k = 0; k + 3 < anillo.length; k += 2) {
    suma +=
      BigInt((anillo[k] ?? 0) * (anillo[k + 3] ?? 0)) -
      BigInt((anillo[k + 2] ?? 0) * (anillo[k + 1] ?? 0));
  }
  return suma;
};

const valorAbsoluto = (n: bigint): bigint => (n < 0n ? -n : n);

/** Dos veces el área de unos recintos: sus anillos exteriores menos sus agujeros. */
const areaDobleDe = (recintos: ReadonlyArray<RecintoParaCoser>): bigint => {
  let suma = 0n;
  for (const { poligonos } of recintos) {
    for (const [exterior = [], ...agujeros] of poligonos) {
      suma += valorAbsoluto(areaDoble(exterior));
      for (const agujero of agujeros) suma -= valorAbsoluto(areaDoble(agujero));
    }
  }
  return suma;
};

const SIN_RECINTO = -1;

/** Qué recinto queda a cada lado de cada arco de una topología, recorrido tal cual. */
interface Lados {
  readonly izquierda: Int32Array;
  readonly derecha: Int32Array;
}

/**
 * Los lados de los arcos de una topología. Un anillo exterior que gira a la izquierda deja su
 * recinto a la izquierda, y un agujero, al revés. Lanza un error si dos recintos reclaman el
 * mismo lado de un arco: se solapan.
 */
const ladosDe = (topologia: Topologia, recintos: ReadonlyArray<RecintoParaCoser>): Lados => {
  const izquierda = new Int32Array(topologia.arcos.length).fill(SIN_RECINTO);
  const derecha = new Int32Array(topologia.arcos.length).fill(SIN_RECINTO);
  for (const [i, poligonos] of topologia.recintos.entries()) {
    for (const [p, anillos] of poligonos.entries()) {
      for (const [r, referencias] of anillos.entries()) {
        const giraALaIzquierda = areaDoble(recintos[i]?.poligonos[p]?.[r] ?? []) > 0n;
        const dentroALaIzquierda = giraALaIzquierda === (r === 0);
        for (const referencia of referencias) {
          const arco = referencia >= 0 ? referencia : ~referencia;
          const suLado = referencia >= 0 === dentroALaIzquierda ? izquierda : derecha;
          if (suLado[arco] !== SIN_RECINTO) {
            const [x = 0, y = 0] = topologia.arcos[arco] ?? [];
            throw new Error(
              `${recintos[i]?.codigo} y ${recintos[suLado[arco] ?? 0]?.codigo} se solapan en ${enGrados(x, y)}`,
            );
          }
          suLado[arco] = i;
        }
      }
    }
  }
  return { izquierda, derecha };
};

const esCerrado = (arco: ReadonlyArray<number>): boolean =>
  arco.length >= 4 && arco[0] === arco.at(-2) && arco[1] === arco.at(-1);

/** Metros entre dos vértices en millonésimas, en el plano local del primero. */
const metrosEntre = (ax: number, ay: number, bx: number, by: number): number =>
  (Math.hypot((bx - ax) * Math.cos((ay / MILLONESIMAS / 180) * Math.PI), by - ay) / MILLONESIMAS) *
  METROS_POR_GRADO;

/** Un segmento de una rejilla: de qué línea de dentro es, o `DEL_CONTORNO`, y cuál de ella. */
interface SegmentoApuntado {
  readonly segmento: Segmento;
  readonly linea: number;
  readonly indice: number;
}

const DEL_CONTORNO = -1;

/** Segmentos apuntados en las celdas que toca su caja. */
class Rejilla {
  private readonly celdas = new Map<number, Array<SegmentoApuntado>>();
  private ultimaColumna = -Infinity;

  apuntarArco(arco: ReadonlyArray<number>, linea: number): void {
    for (let k = 0; 2 * k + 3 < arco.length; k++) {
      const apuntado = { segmento: segmentoDe(arco, k), linea, indice: k };
      for (const clave of this.clavesDe(apuntado.segmento)) {
        const celda = this.celdas.get(clave);
        if (celda === undefined) this.celdas.set(clave, [apuntado]);
        else celda.push(apuntado);
      }
      this.ultimaColumna = Math.max(
        this.ultimaColumna,
        Math.floor(Math.max(apuntado.segmento[0], apuntado.segmento[2]) / LADO),
      );
    }
  }

  /** Si algún segmento apuntado que toque a `segmento` cumple `estorba`. */
  algunoQueToque(segmento: Segmento, estorba: (apuntado: SegmentoApuntado) => boolean): boolean {
    for (const clave of this.clavesDe(segmento)) {
      for (const apuntado of this.celdas.get(clave) ?? []) {
        if (seTocan(segmento, apuntado.segmento) && estorba(apuntado)) return true;
      }
    }
    return false;
  }

  /**
   * Si el punto cae dentro de lo que encierran los segmentos apuntados, con la regla par-impar
   * sobre un rayo hacia el este. Si cae sobre uno de ellos, no está dentro.
   */
  encierra(px: number, py: number): boolean {
    const fila = Math.floor(py / LADO);
    const vistos = new Set<SegmentoApuntado>();
    let dentro = false;
    for (let columna = Math.floor(px / LADO); columna <= this.ultimaColumna; columna++) {
      for (const apuntado of this.celdas.get(claveDeCelda(columna, fila)) ?? []) {
        if (vistos.has(apuntado)) continue;
        vistos.add(apuntado);
        const s = apuntado.segmento;
        const suLado = lado(s[0], s[1], s[2], s[3], px, py);
        if (suLado === 0 && enLaCaja(s, px, py)) return false;
        if (s[1] > py !== s[3] > py && (s[1] < s[3] ? suLado > 0 : suLado < 0)) dentro = !dentro;
      }
    }
    return dentro;
  }

  private clavesDe([ax, ay, bx, by]: Segmento): ReadonlyArray<number> {
    const claves: Array<number> = [];
    const hastaColumna = Math.floor(Math.max(ax, bx) / LADO);
    const hastaFila = Math.floor(Math.max(ay, by) / LADO);
    for (let columna = Math.floor(Math.min(ax, bx) / LADO); columna <= hastaColumna; columna++) {
      for (let fila = Math.floor(Math.min(ay, by) / LADO); fila <= hastaFila; fila++) {
        claves.push(claveDeCelda(columna, fila));
      }
    }
    return claves;
  }
}

/**
 * Los dos primeros segmentos de un arco que se tocan donde no deben: dos seguidos que vuelven
 * uno sobre otro, o dos que no lo son y se tocan en cualquier punto. En un arco cerrado, el
 * primero y el último son seguidos.
 */
const primerBucle = (arco: ReadonlyArray<number>): readonly [number, number] | undefined => {
  const segmentos = arco.length / 2 - 1;
  const cerrado = esCerrado(arco);
  for (let i = 0; i < segmentos; i++) {
    const uno = segmentoDe(arco, i);
    for (let j = i + 1; j < segmentos; j++) {
      const otro = segmentoDe(arco, j);
      if (!seTocan(uno, otro)) continue;
      const seguidos = j === i + 1 || (cerrado && i === 0 && j === segmentos - 1);
      if (!seguidos || !soloCompartenUnExtremo(uno, otro)) return [i, j];
    }
  }
  return undefined;
};

/**
 * Un arco sin bucles sobre sí mismo. Si dos de sus segmentos se tocan, los vértices que hay entre
 * los dos se quedan en el primero, o en ninguno si solo hay uno, y se vuelve a mirar. Lanza un
 * error si el bucle mide más de `TOPE_DE_BUCLE`.
 */
const sinBucles = (arco: ReadonlyArray<number>): ReadonlyArray<number> => {
  let limpio = arco;
  for (;;) {
    const bucle = primerBucle(limpio);
    if (bucle === undefined) return limpio;
    const [i, j] = bucle;
    const xs: Array<number> = [];
    const ys: Array<number> = [];
    for (let k = i + 1; k <= j; k++) {
      xs.push(limpio[2 * k] ?? 0);
      ys.push(limpio[2 * k + 1] ?? 0);
    }
    if (
      Math.max(...xs) - Math.min(...xs) > TOPE_DE_BUCLE ||
      Math.max(...ys) - Math.min(...ys) > TOPE_DE_BUCLE
    ) {
      throw new Error(`un límite se cruza consigo mismo en ${enGrados(xs[0] ?? 0, ys[0] ?? 0)}`);
    }
    const seQueda = j > i + 1 ? i + 2 : i + 1;
    limpio = [...limpio.slice(0, 2 * seQueda), ...limpio.slice(2 * (j + 1))];
  }
};

/** Una línea del plano: un arco con el código del recinto de cada lado, o ninguno. */
interface Linea {
  readonly vertices: ReadonlyArray<number>;
  readonly izquierda: string | undefined;
  readonly derecha: string | undefined;
}

/** Un anillo del plano: sus vértices, cerrado, y dos veces su área con su signo. */
interface Anillo {
  readonly vertices: Array<number>;
  readonly area: bigint;
}

/** Una cara del plano, recorrida dejándola a la izquierda. */
interface Cara {
  readonly anillo: Anillo;
  /** Los códigos que le dan sus líneas por ese lado: uno solo si es de un solo recinto. */
  readonly codigos: ReadonlySet<string | undefined>;
  /** Sus medias líneas, en orden: `2a` recorre la línea `a` tal cual y `2a + 1`, al revés. */
  readonly medias: ReadonlyArray<number>;
}

/** En qué mitad del plano cae una dirección, para ordenar por ángulo sin calcularlo. */
const mitad = (dx: number, dy: number): number => (dy > 0 || (dy === 0 && dx > 0) ? 0 : 1);

/** El vértice del que sale una media línea, como clave. */
const origenDe = (lineas: ReadonlyArray<Linea>, media: number): number => {
  const v = lineas[media >> 1]?.vertices ?? [];
  return media % 2 === 0
    ? claveDeVertice(v[0] ?? 0, v[1] ?? 0)
    : claveDeVertice(v.at(-2) ?? 0, v.at(-1) ?? 0);
};

/** Hacia dónde sale una media línea de su primer vértice. */
const direccionDe = (lineas: ReadonlyArray<Linea>, media: number): readonly [number, number] => {
  const v = lineas[media >> 1]?.vertices ?? [];
  return media % 2 === 0
    ? [(v[2] ?? 0) - (v[0] ?? 0), (v[3] ?? 0) - (v[1] ?? 0)]
    : [(v.at(-4) ?? 0) - (v.at(-2) ?? 0), (v.at(-3) ?? 0) - (v.at(-1) ?? 0)];
};

/**
 * Para cada media línea, la que la sigue dejando la misma cara a la izquierda: en el nudo en que
 * acaba, la que sale más a la derecha. Una línea cerrada se sigue a sí misma.
 */
const siguientesDe = (lineas: ReadonlyArray<Linea>): ((media: number) => number) => {
  const salientes = new Map<number, Array<number>>();
  for (const [a, { vertices }] of lineas.entries()) {
    if (esCerrado(vertices)) continue;
    for (const media of [2 * a, 2 * a + 1]) {
      const nudo = origenDe(lineas, media);
      const lista = salientes.get(nudo);
      if (lista === undefined) salientes.set(nudo, [media]);
      else lista.push(media);
    }
  }
  // Alrededor de cada nudo, las medias líneas que salen de él, en el sentido contrario a las agujas.
  const puesto = new Map<number, number>();
  for (const lista of salientes.values()) {
    lista.sort((a, b) => {
      const [ax, ay] = direccionDe(lineas, a);
      const [bx, by] = direccionDe(lineas, b);
      return mitad(ax, ay) - mitad(bx, by) || Math.sign(bx * ay - by * ax);
    });
    for (const [k, media] of lista.entries()) puesto.set(media, k);
  }
  return (media) => {
    if (esCerrado(lineas[media >> 1]?.vertices ?? [])) return media;
    const vuelta = media ^ 1;
    const lista = salientes.get(origenDe(lineas, vuelta)) ?? [];
    return lista[((puesto.get(vuelta) ?? 0) + lista.length - 1) % lista.length] ?? media;
  };
};

/**
 * Las caras del plano que parten unas líneas que no se cruzan y que solo se tocan en sus
 * extremos, cada una recorrida dejándola a la izquierda.
 */
const carasDe = (lineas: ReadonlyArray<Linea>): ReadonlyArray<Cara> => {
  const siguiente = siguientesDe(lineas);
  const caras: Array<Cara> = [];
  const vistas = new Uint8Array(lineas.length * 2);
  for (let primera = 0; primera < lineas.length * 2; primera++) {
    if (vistas[primera] === 1) continue;
    const vertices: Array<number> = [];
    const codigos = new Set<string | undefined>();
    const medias: Array<number> = [];
    let media = primera;
    do {
      vistas[media] = 1;
      medias.push(media);
      const linea = lineas[media >> 1];
      const v = linea?.vertices ?? [];
      codigos.add(media % 2 === 0 ? linea?.izquierda : linea?.derecha);
      // Cada línea deja fuera su último vértice, que es el primero de la siguiente.
      if (media % 2 === 0) {
        for (let k = 0; k + 3 < v.length; k += 2) vertices.push(v[k] ?? 0, v[k + 1] ?? 0);
      } else {
        for (let k = v.length - 2; k >= 2; k -= 2) vertices.push(v[k] ?? 0, v[k + 1] ?? 0);
      }
      media = siguiente(media);
    } while (media !== primera);
    vertices.push(vertices[0] ?? 0, vertices[1] ?? 0);
    caras.push({ anillo: { vertices, area: areaDoble(vertices) }, codigos, medias });
  }
  return caras;
};

/** Si una cara es de fuera: ninguna de sus líneas le da un recinto. */
const esDeFuera = (cara: Cara): boolean => cara.codigos.size === 1 && cara.codigos.has(undefined);

/** Un punto del contorno donde deja de ser de un recinto y pasa a ser de otro. */
interface Junta {
  readonly x: number;
  readonly y: number;
  /** Los dos recintos, en el orden en que se recorren con el territorio a la derecha. */
  readonly paso: string;
}

/**
 * Las juntas de un contorno, por la clave del vértice en que caen. `lineas` son las del contorno:
 * cada una con un recinto a un lado y nada al otro.
 */
const juntasDe = (lineas: ReadonlyArray<Linea>): ReadonlyMap<number, ReadonlyArray<Junta>> => {
  const juntas = new Map<number, Array<Junta>>();
  const recintoDe = (media: number) => {
    const linea = lineas[media >> 1];
    return (media % 2 === 0 ? linea?.derecha : linea?.izquierda) ?? "";
  };
  for (const cara of carasDe(lineas)) {
    if (!esDeFuera(cara)) continue;
    for (const [k, media] of cara.medias.entries()) {
      const anterior = cara.medias[(k + cara.medias.length - 1) % cara.medias.length] ?? media;
      if (recintoDe(anterior) === recintoDe(media)) continue;
      const v = lineas[media >> 1]?.vertices ?? [];
      const [x = 0, y = 0] = media % 2 === 0 ? v : v.slice(-2);
      const junta = { x, y, paso: `${recintoDe(anterior)} → ${recintoDe(media)}` };
      const clave = claveDeVertice(x, y);
      const lista = juntas.get(clave);
      if (lista === undefined) juntas.set(clave, [junta]);
      else lista.push(junta);
    }
  }
  return juntas;
};

/**
 * A qué junta del primer contorno va cada junta del segundo: a una con el mismo paso. Si hay
 * varias, se emparejan de la más cercana a la más lejana, y cada una se usa una vez. Una junta
 * del segundo que se queda sin pareja no tiene sitio en el primer contorno.
 */
const parejasDe = (
  delSegundo: ReadonlyArray<Junta>,
  delPrimero: ReadonlyArray<Junta>,
): ReadonlyMap<Junta, Junta> => {
  const candidatas = delSegundo
    .flatMap((suya, i) =>
      delPrimero.flatMap((otra, j) =>
        suya.paso === otra.paso
          ? [{ i, j, metros: metrosEntre(suya.x, suya.y, otra.x, otra.y) }]
          : [],
      ),
    )
    .toSorted((a, b) => a.metros - b.metros || a.i - b.i || a.j - b.j);
  const parejas = new Map<Junta, Junta>();
  const usadas = new Set<number>();
  for (const { i, j } of candidatas) {
    const suya = delSegundo[i];
    const otra = delPrimero[j];
    if (suya === undefined || otra === undefined || parejas.has(suya) || usadas.has(j)) continue;
    parejas.set(suya, otra);
    usadas.add(j);
  }
  return parejas;
};

/**
 * Si un punto cae dentro de un anillo, sobre su borde o fuera, con la regla par-impar y sin
 * redondeos.
 */
const dondeCae = (
  anillo: ReadonlyArray<number>,
  px: number,
  py: number,
): "dentro" | "borde" | "fuera" => {
  let dentro = false;
  for (let k = 0; 2 * k + 3 < anillo.length; k++) {
    const s = segmentoDe(anillo, k);
    const suLado = lado(s[0], s[1], s[2], s[3], px, py);
    if (suLado === 0 && enLaCaja(s, px, py)) return "borde";
    if (s[1] > py !== s[3] > py && (s[1] < s[3] ? suLado > 0 : suLado < 0)) dentro = !dentro;
  }
  return dentro ? "dentro" : "fuera";
};

/** Si el agujero cae dentro del anillo: lo dice su primer vértice que no esté en el borde. */
const contieneElAgujero = (exterior: Anillo, agujero: Anillo): boolean => {
  for (let k = 0; k + 1 < agujero.vertices.length; k += 2) {
    const cae = dondeCae(exterior.vertices, agujero.vertices[k] ?? 0, agujero.vertices[k + 1] ?? 0);
    if (cae !== "borde") return cae === "dentro";
  }
  return false;
};

/** Un anillo cerrado recorrido al revés. */
const alReves = (anillo: ReadonlyArray<number>): AnilloEntero => {
  const vuelto: Array<number> = [];
  for (let k = anillo.length - 2; k >= 0; k -= 2) vuelto.push(anillo[k] ?? 0, anillo[k + 1] ?? 0);
  return vuelto;
};

/**
 * Los polígonos de un recinto a partir de sus anillos: cada agujero va al menor de los anillos
 * exteriores que lo contienen. Van del mayor al menor. Comprueba además que, entre los anillos
 * exteriores de todos los recintos (`todosLosExteriores`), el menor que contiene cada agujero sea
 * de este mismo recinto: así un enclave de otro recinto no puede quedarse encima de un agujero
 * ajeno. Las caras dejan los anillos exteriores girando a la izquierda y los agujeros a la derecha;
 * `aLaIzquierda` dice si se quedan así o todos al revés.
 */
const poligonosDe = (
  codigo: string,
  anillos: ReadonlyArray<Anillo>,
  todosLosExteriores: ReadonlyArray<{ readonly codigo: string; readonly anillo: Anillo }>,
  aLaIzquierda: boolean,
): ReadonlyArray<ReadonlyArray<AnilloEntero>> => {
  const exteriores = anillos
    .filter((anillo) => anillo.area > 0n)
    .toSorted((a, b) => (a.area < b.area ? -1 : a.area > b.area ? 1 : 0));
  const poligonos = exteriores.map((exterior) => [exterior.vertices]);
  for (const agujero of anillos) {
    if (agujero.area > 0n) continue;
    const tamano = valorAbsoluto(agujero.area);
    const menor = todosLosExteriores.find(
      (exterior) => exterior.anillo.area > tamano && contieneElAgujero(exterior.anillo, agujero),
    );
    if (agujero.area === 0n || menor === undefined) {
      throw new Error(`${codigo} tiene un anillo sin área o un agujero fuera de sus polígonos`);
    }
    if (menor.codigo !== codigo) {
      throw new Error(`${codigo} tiene un agujero dentro de ${menor.codigo}`);
    }
    const donde = exteriores.findIndex(
      (exterior) => exterior.area > tamano && contieneElAgujero(exterior, agujero),
    );
    if (donde === -1) {
      throw new Error(`${codigo} tiene un anillo sin área o un agujero fuera de sus polígonos`);
    }
    poligonos[donde]?.push(agujero.vertices);
  }
  if (poligonos.length === 0) throw new Error(`${codigo} se queda sin recinto`);
  return poligonos.toReversed().map((suyos) => (aLaIzquierda ? suyos : suyos.map(alReves)));
};

/** Oeste, sur, este y norte de unos recintos, en millonésimas. */
const cajaDe = (
  recintos: ReadonlyArray<RecintoParaCoser>,
): readonly [number, number, number, number] => {
  let [oeste, sur, este, norte] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { poligonos } of recintos) {
    for (const [exterior = []] of poligonos) {
      for (let k = 0; k + 1 < exterior.length; k += 2) {
        oeste = Math.min(oeste, exterior[k] ?? 0);
        este = Math.max(este, exterior[k] ?? 0);
        sur = Math.min(sur, exterior[k + 1] ?? 0);
        norte = Math.max(norte, exterior[k + 1] ?? 0);
      }
    }
  }
  return [oeste, sur, este, norte];
};

/** El contorno del territorio en el primer reparto y lo que mide lo que encierra. */
interface Contorno {
  /** Cada línea, con su recinto del territorio a un lado y nada al otro. */
  readonly lineas: ReadonlyArray<Linea>;
  /** Dos veces el área del territorio, con sus huecos y contando una vez sus solapes. */
  readonly area: bigint;
  readonly huecos: number;
  readonly solapes: number;
}

/**
 * El contorno del territorio: el borde de la unión de sus recintos en el primer reparto. Dos
 * recintos del territorio que se solapan no dejan contorno entre ellos. Tampoco lo deja un hueco,
 * un trozo rodeado de recintos del territorio que no es de ninguno ni de nadie más: cuenta como
 * territorio. Los dos los reparte el segundo.
 */
const contornoDe = (
  territorio: ReadonlyArray<RecintoParaCoser>,
  resto: ReadonlyArray<RecintoParaCoser>,
): Contorno => {
  const [oeste, sur, este, norte] = cajaDe(territorio);
  // Del resto, solo puede tocar el territorio un recinto cuya caja toque la suya.
  const vecinos = resto.filter((recinto) => {
    const [suOeste, suSur, suEste, suNorte] = cajaDe([recinto]);
    return suOeste <= este && suEste >= oeste && suSur <= norte && suNorte >= sur;
  });
  const recintos = [...territorio, ...vecinos];
  const topologia = construirTopologia(recintos.map((recinto) => recinto.poligonos));
  const lados = ladosDe(topologia, recintos);
  const todas: ReadonlyArray<Linea> = topologia.arcos.map((vertices, i) => ({
    vertices,
    izquierda: recintos[lados.izquierda[i] ?? SIN_RECINTO]?.codigo,
    derecha: recintos[lados.derecha[i] ?? SIN_RECINTO]?.codigo,
  }));
  const suyos = new Set(territorio.map((recinto) => recinto.codigo));
  const esSuyo = (codigo: string | undefined) => codigo !== undefined && suyos.has(codigo);
  /** El recinto del otro lado de una media línea. */
  const alOtroLado = (media: number) =>
    media % 2 === 0 ? todas[media >> 1]?.derecha : todas[media >> 1]?.izquierda;

  // Cada cara del primer reparto es del territorio si alguna de sus líneas dice que es de uno de
  // sus recintos, o si es un hueco entre ellos: de nadie, cerrada, con el territorio alrededor y
  // sin ninguna otra componente dentro (como un recinto del resto metido en un agujero).
  const caras = carasDe(todas);
  const positivas = caras.filter((cara) => cara.anillo.area > 0n);
  const caraDe = new Int32Array(todas.length * 2);
  let area = 0n;
  let huecos = 0;
  let solapes = 0;
  const delTerritorio = caras.map((cara, n) => {
    for (const media of cara.medias) caraDe[media] = n;
    const candidatoAHueco =
      esDeFuera(cara) && cara.anillo.area > 0n && cara.medias.every((m) => esSuyo(alOtroLado(m)));
    const hueco =
      candidatoAHueco &&
      !positivas.some(
        (otra) =>
          otra !== cara &&
          otra.anillo.area < cara.anillo.area &&
          contieneElAgujero(cara.anillo, otra.anillo),
      );
    const suya = hueco || [...cara.codigos].some(esSuyo);
    if (suya) area += cara.anillo.area;
    if (hueco) huecos += 1;
    else if ([...cara.codigos].filter(esSuyo).length > 1 && cara.anillo.area > 0n) solapes += 1;
    return suya;
  });

  const lineas: Array<Linea> = [];
  for (const [i, linea] of todas.entries()) {
    const aLaIzquierda = delTerritorio[caraDe[2 * i] ?? 0] === true;
    const aLaDerecha = delTerritorio[caraDe[2 * i + 1] ?? 0] === true;
    if (aLaIzquierda === aLaDerecha) continue;
    const codigo = aLaIzquierda ? linea.izquierda : linea.derecha;
    if (!esSuyo(codigo)) {
      throw new Error(
        `el contorno no es de ningún recinto del territorio en ${enGrados(linea.vertices[0] ?? 0, linea.vertices[1] ?? 0)}`,
      );
    }
    lineas.push({
      vertices: linea.vertices,
      izquierda: aLaIzquierda ? codigo : undefined,
      derecha: aLaDerecha ? codigo : undefined,
    });
  }
  return { lineas, area, huecos, solapes };
};

/** Las líneas del segundo reparto: las de su contorno y las de dentro, sin bucles. */
interface LineasDeDentro {
  readonly contorno: ReadonlyArray<Linea>;
  readonly dentro: ReadonlyArray<Linea & { readonly izquierda: string; readonly derecha: string }>;
  readonly verticesDeBucles: number;
}

const lineasDe = (recintos: ReadonlyArray<RecintoParaCoser>): LineasDeDentro => {
  const topologia = construirTopologia(recintos.map((recinto) => recinto.poligonos));
  const lados = ladosDe(topologia, recintos);
  const conBucles = new Set(
    crucesDeArcos(topologia.arcos, MILLONESIMAS).flatMap(({ arcos: [a, b] }) =>
      a === b ? [a] : [],
    ),
  );
  const contorno: Array<Linea> = [];
  const dentro: Array<Linea & { readonly izquierda: string; readonly derecha: string }> = [];
  let verticesDeBucles = 0;
  for (const [i, vertices] of topologia.arcos.entries()) {
    const izquierda = recintos[lados.izquierda[i] ?? SIN_RECINTO]?.codigo;
    const derecha = recintos[lados.derecha[i] ?? SIN_RECINTO]?.codigo;
    if (izquierda === undefined || derecha === undefined) {
      contorno.push({ vertices, izquierda, derecha });
      continue;
    }
    const limpios = conBucles.has(i) ? sinBucles(vertices) : vertices;
    verticesDeBucles += (vertices.length - limpios.length) / 2;
    dentro.push({ vertices: limpios, izquierda, derecha });
  }
  return { contorno, dentro, verticesDeBucles };
};

/**
 * Los tramos de una línea sin contacto con el contorno, cada uno del vértice `desde` al `hasta`.
 * `contactos` dice qué segmentos de la línea lo tocan: entre dos contactos, o entre un contacto y
 * un extremo, hay un tramo, que cae entero dentro o entero fuera.
 */
const tramosDe = (
  vertices: ReadonlyArray<number>,
  contactos: ReadonlyArray<number>,
): ReadonlyArray<readonly [number, number]> => {
  const tramos: Array<readonly [number, number]> = [];
  let desde = 0;
  for (const segmento of contactos) {
    if (segmento >= desde) tramos.push([desde, segmento]);
    desde = segmento + 1;
  }
  tramos.push([desde, vertices.length / 2 - 1]);
  return tramos;
};

/** Una línea de dentro: con un recinto a cada lado. */
type LineaDeDentro = LineasDeDentro["dentro"][number];

/** Lo que hace falta de los dos repartos para llevar las líneas de dentro al primer contorno. */
interface Taller {
  /** El primer contorno. */
  readonly borde: Rejilla;
  /** El primer contorno y las líneas de dentro del segundo reparto, cada una con su número. */
  readonly obstaculos: Rejilla;
  /** Los vértices donde acaba alguna línea del contorno del segundo reparto. */
  readonly enSuContorno: ReadonlySet<number>;
  /** Las juntas del contorno del segundo reparto, por vértice. */
  readonly juntasDeDentro: ReadonlyMap<number, ReadonlyArray<Junta>>;
  /** La junta del primer contorno a la que va cada una del segundo. */
  readonly parejas: ReadonlyMap<Junta, Junta>;
}

const tallerDe = (contorno: Contorno, delSegundo: LineasDeDentro): Taller => {
  const borde = new Rejilla();
  const obstaculos = new Rejilla();
  for (const { vertices } of contorno.lineas) {
    borde.apuntarArco(vertices, DEL_CONTORNO);
    obstaculos.apuntarArco(vertices, DEL_CONTORNO);
  }
  for (const [n, { vertices }] of delSegundo.dentro.entries()) obstaculos.apuntarArco(vertices, n);
  const enSuContorno = new Set<number>();
  for (const { vertices } of delSegundo.contorno) {
    if (esCerrado(vertices)) continue;
    enSuContorno.add(claveDeVertice(vertices[0] ?? 0, vertices[1] ?? 0));
    enSuContorno.add(claveDeVertice(vertices.at(-2) ?? 0, vertices.at(-1) ?? 0));
  }
  const juntasDeDentro = juntasDe(delSegundo.contorno);
  const parejas = parejasDe(
    [...juntasDeDentro.values()].flat(),
    [...juntasDe(contorno.lineas).values()].flat(),
  );
  return { borde, obstaculos, enSuContorno, juntasDeDentro, parejas };
};

const fallaDe = (linea: LineaDeDentro, motivo: string): Error =>
  new Error(
    `el límite entre ${linea.izquierda} y ${linea.derecha} que pasa por ${enGrados(linea.vertices[0] ?? 0, linea.vertices[1] ?? 0)} ${motivo}`,
  );

/** Cómo cae una línea de dentro respecto del primer contorno. */
interface Encaje {
  /** Si empieza en el contorno del segundo reparto: va a una junta del primero. */
  readonly alEmpezar: boolean;
  /** Si acaba en él. */
  readonly alAcabar: boolean;
  /** El tramo que se queda, del vértice `desde` al `hasta`, si tiene alguno dentro. */
  readonly tramo: readonly [number, number] | undefined;
  /** Si cae entera fuera del primer contorno, sin tocarlo. */
  readonly fuera: boolean;
}

/**
 * El tramo de una línea de dentro que se queda. Un extremo en el contorno del segundo reparto va
 * a una junta del primero; uno que no lo está es un nudo de dentro, donde se juntan más líneas, y
 * se tiene que quedar. Lanza un error si el tramo de un nudo de dentro no cae dentro del contorno.
 */
const encajeDe = ({ borde, enSuContorno }: Taller, linea: LineaDeDentro): Encaje => {
  const { vertices } = linea;
  const contactos: Array<number> = [];
  for (let k = 0; 2 * k + 3 < vertices.length; k++) {
    if (borde.algunoQueToque(segmentoDe(vertices, k), () => true)) contactos.push(k);
  }
  const tramos = tramosDe(vertices, contactos);
  const dentro = tramos.filter(([k]) =>
    borde.encierra(vertices[2 * k] ?? 0, vertices[2 * k + 1] ?? 0),
  );
  const abierta = !esCerrado(vertices);
  const alEmpezar = abierta && enSuContorno.has(claveDeVertice(vertices[0] ?? 0, vertices[1] ?? 0));
  const alAcabar =
    abierta && enSuContorno.has(claveDeVertice(vertices.at(-2) ?? 0, vertices.at(-1) ?? 0));
  const fuera = dentro.length === 0 && contactos.length === 0;
  if (alEmpezar && alAcabar) {
    // De contorno a contorno: el tramo de dentro más largo; si empatan, el primero.
    const [tramo] = dentro.toSorted((p, q) => q[1] - q[0] - (p[1] - p[0]) || p[0] - q[0]);
    return { alEmpezar, alAcabar, tramo, fuera };
  }
  const tramo = alEmpezar ? tramos.at(-1) : alAcabar || tramos.length === 1 ? tramos[0] : undefined;
  if (!fuera && (tramo === undefined || !dentro.includes(tramo))) {
    throw fallaDe(linea, "sale del contorno lejos de sus extremos");
  }
  return { alEmpezar, alAcabar, tramo: fuera ? undefined : tramo, fuera };
};

/** La junta del primer contorno a la que va un extremo de una línea: la pareja de la suya. */
const juntaDe = (taller: Taller, linea: LineaDeDentro, x: number, y: number): Junta | undefined => {
  const suyas = taller.juntasDeDentro.get(claveDeVertice(x, y)) ?? [];
  const [suya] = suyas;
  if (suya === undefined || suyas.length > 1) {
    throw fallaDe(linea, `llega a su contorno en ${enGrados(x, y)}, donde no hay una sola junta`);
  }
  return taller.parejas.get(suya);
};

/**
 * Si el segmento que une dos puntos está libre: no toca el contorno ni ninguna línea de dentro
 * más que en sus dos extremos. De la línea `n` solo cuentan los segmentos que `cuenta` diga.
 */
const libre = (
  { obstaculos }: Taller,
  n: number,
  union: Segmento,
  cuenta: (indice: number) => boolean,
): boolean =>
  !obstaculos.algunoQueToque(union, (o) => {
    if (o.linea === n && !cuenta(o.indice)) return false;
    return !soloCompartenUnExtremo(union, o.segmento);
  });

/** Una línea de dentro con las juntas a las que van sus extremos. */
interface LineaConJuntas {
  readonly n: number;
  readonly linea: LineaDeDentro;
  readonly junta: Junta | undefined;
  readonly juntaFinal: Junta | undefined;
}

/**
 * Los vértices de una línea que se quedan, del `desde` al `hasta`: de su tramo de dentro, los que
 * hay entre el primero que ve la junta del principio y el último que ve la del final, sin contar
 * el trozo de línea que va hacia cada una. Si no queda ninguno, `desde` es mayor que `hasta`.
 */
const recorte = (
  taller: Taller,
  { n, linea: { vertices }, junta, juntaFinal }: LineaConJuntas,
  tramo: readonly [number, number] | undefined,
): readonly [number, number] => {
  const seVe = (k: number, hacia: Junta, alFinal: boolean): boolean => {
    const union: Segmento = [vertices[2 * k] ?? 0, vertices[2 * k + 1] ?? 0, hacia.x, hacia.y];
    if (union[0] === union[2] && union[1] === union[3]) return true;
    return libre(taller, n, union, (indice) => (alFinal ? indice < k : indice >= k));
  };
  let [desde, hasta] = tramo ?? [1, 0];
  if (junta !== undefined) while (desde <= hasta && !seVe(desde, junta, false)) desde += 1;
  if (juntaFinal !== undefined) while (hasta >= desde && !seVe(hasta, juntaFinal, true)) hasta -= 1;
  return [desde, hasta];
};

/** Si una línea puede ir recta de una junta a la otra, sin ningún vértice suyo. */
const vaRecta = (taller: Taller, { n, junta, juntaFinal }: LineaConJuntas): boolean =>
  junta !== undefined &&
  juntaFinal !== undefined &&
  (junta.x !== juntaFinal.x || junta.y !== juntaFinal.y) &&
  libre(taller, n, [junta.x, junta.y, juntaFinal.x, juntaFinal.y], () => false);

/** Qué pasa con una línea de dentro al llevarla al primer contorno. */
type Llevada =
  | { readonly que: "fuera" }
  | { readonly que: "sin-junta" }
  | {
      readonly que: "cosida";
      readonly vertices: ReadonlyArray<number>;
      /** Los metros de cada extremo a su junta. */
      readonly traslados: ReadonlyArray<number>;
      /** Cuántos vértices suyos se han quitado. */
      readonly recortados: number;
    };

/**
 * Los vértices de una línea ya llevada a sus juntas: la junta del principio, sus vértices del
 * `desde` al `hasta` y la junta del final, sin repetir ninguno seguido. `recortados` son los
 * vértices suyos que se quedan fuera sin estar en una junta.
 */
const montar = (
  { linea: { vertices }, junta, juntaFinal }: LineaConJuntas,
  [desde, hasta]: readonly [number, number],
) => {
  const cosida: Array<number> = [];
  const anadir = (x: number, y: number) => {
    if (cosida.at(-2) !== x || cosida.at(-1) !== y) cosida.push(x, y);
  };
  const enUnaJunta = (x: number, y: number) =>
    [junta, juntaFinal].some((suya) => suya?.x === x && suya.y === y);
  let recortados = 0;
  if (junta !== undefined) anadir(junta.x, junta.y);
  for (let k = 0; 2 * k + 1 < vertices.length; k++) {
    const [x = 0, y = 0] = [vertices[2 * k], vertices[2 * k + 1]];
    if (k >= desde && k <= hasta) anadir(x, y);
    else if (!enUnaJunta(x, y)) recortados += 1;
  }
  if (juntaFinal !== undefined) anadir(juntaFinal.x, juntaFinal.y);
  return { vertices: cosida, recortados };
};

/**
 * Lleva una línea de dentro al primer contorno: de la junta de un extremo, por los vértices que
 * se quedan, a la del otro. Lanza un error si sale de un nudo de dentro y no tiene junta o no la
 * ve.
 */
const llevar = (taller: Taller, n: number, linea: LineaDeDentro): Llevada => {
  const { alEmpezar, alAcabar, tramo, fuera } = encajeDe(taller, linea);
  if (fuera) return { que: "fuera" };
  const [x0 = 0, y0 = 0] = linea.vertices;
  const [xn = 0, yn = 0] = linea.vertices.slice(-2);
  const junta = alEmpezar ? juntaDe(taller, linea, x0, y0) : undefined;
  const juntaFinal = alAcabar ? juntaDe(taller, linea, xn, yn) : undefined;
  if ((alEmpezar && junta === undefined) || (alAcabar && juntaFinal === undefined)) {
    // Sin junta, la línea no tiene dónde acabar. Si va de contorno a contorno se deja: las
    // comprobaciones del final dicen si hacía falta. Si sale de un nudo de dentro, no.
    if (!(alEmpezar && alAcabar)) throw fallaDe(linea, "no tiene junta en el contorno");
    return { que: "sin-junta" };
  }
  const conJuntas = { n, linea, junta, juntaFinal };
  const seQuedan = recorte(taller, conJuntas, tramo);
  if (seQuedan[0] > seQuedan[1] && !vaRecta(taller, conJuntas)) {
    // No queda ningún vértice y no puede ir recta de una junta a la otra.
    if (tramo !== undefined) throw fallaDe(linea, "no ve su junta del contorno");
    return { que: "fuera" };
  }
  const { vertices, recortados } = montar(conJuntas, seQuedan);
  if (vertices.length < 4) throw fallaDe(linea, "se queda en un punto");
  return {
    que: "cosida",
    vertices,
    traslados: [
      ...(junta === undefined ? [] : [metrosEntre(x0, y0, junta.x, junta.y)]),
      ...(juntaFinal === undefined ? [] : [metrosEntre(xn, yn, juntaFinal.x, juntaFinal.y)]),
    ],
    recortados,
  };
};

/**
 * Los recintos que parten unas líneas cosidas, tras comprobar que ninguna toca a otra fuera de
 * sus extremos y que cada cara es de un solo recinto según todas las líneas que la rodean, las
 * del contorno y las de dentro. `aLaIzquierda` dice hacia dónde giran los anillos exteriores.
 */
const recintosDe = (
  cosidas: ReadonlyArray<Linea>,
  codigos: ReadonlyArray<string>,
  aLaIzquierda: boolean,
): ReadonlyArray<RecintoParaCoser> => {
  const cruces = crucesDeArcos(
    cosidas.map(({ vertices }) => vertices),
    MILLONESIMAS,
  );
  if (cruces.length > 0) {
    const [x, y] = cruces[0]?.en ?? [0, 0];
    throw new Error(
      `${cruces.length} cruces entre el contorno y las líneas de dentro (${enGrados(x, y)})`,
    );
  }
  const anillos = new Map<string, Array<Anillo>>();
  for (const { anillo, codigos: suyos } of carasDe(cosidas)) {
    const [codigo] = suyos;
    if (suyos.size !== 1) {
      throw new Error(
        `una cara es de ${[...suyos].map((c) => c ?? "nadie").join(" y ")} a la vez (${enGrados(anillo.vertices[0] ?? 0, anillo.vertices[1] ?? 0)})`,
      );
    }
    if (codigo === undefined) continue;
    const lista = anillos.get(codigo);
    if (lista === undefined) anillos.set(codigo, [anillo]);
    else lista.push(anillo);
  }
  const todosLosExteriores = [...anillos.entries()]
    .flatMap(([codigo, lista]) =>
      lista.filter((anillo) => anillo.area > 0n).map((anillo) => ({ codigo, anillo })),
    )
    .toSorted((a, b) =>
      a.anillo.area < b.anillo.area ? -1 : a.anillo.area > b.anillo.area ? 1 : 0,
    );
  return codigos.toSorted().map((codigo) => ({
    codigo,
    poligonos: poligonosDe(codigo, anillos.get(codigo) ?? [], todosLosExteriores, aLaIzquierda),
  }));
};

const coserSinRed = ({ territorio, resto, dentro }: Repartos): Costura => {
  const contorno = contornoDe(territorio, resto);
  // Cada tramo del contorno tiene que ser de un recinto que el segundo reparto también tenga: si
  // no, no hay a quién dárselo.
  const codigos = new Set(dentro.map((recinto) => recinto.codigo));
  for (const { vertices, izquierda, derecha } of contorno.lineas) {
    const codigo = izquierda ?? derecha ?? "";
    if (!codigos.has(codigo)) {
      throw new Error(
        `el contorno es de ${codigo}, que el segundo reparto no tiene, en ${enGrados(vertices[0] ?? 0, vertices[1] ?? 0)}`,
      );
    }
  }
  const delSegundo = lineasDe(dentro);
  const taller = tallerDe(contorno, delSegundo);

  const cosidas: Array<Linea> = [...contorno.lineas];
  const traslados: Array<number> = [];
  let verticesRecortados = 0;
  let lineasFuera = 0;
  let lineasSinJunta = 0;
  for (const [n, linea] of delSegundo.dentro.entries()) {
    const llevada = llevar(taller, n, linea);
    if (llevada.que === "fuera") lineasFuera += 1;
    else if (llevada.que === "sin-junta") lineasSinJunta += 1;
    else {
      cosidas.push({ ...linea, vertices: llevada.vertices });
      traslados.push(...llevada.traslados);
      verticesRecortados += llevada.recortados;
    }
  }

  // Los anillos giran como los del primer reparto, para que lo cosido se pueda juntar con él.
  const aLaIzquierda = areaDoble(territorio[0]?.poligonos[0]?.[0] ?? []) > 0n;
  const recintos = recintosDe(cosidas, [...codigos], aLaIzquierda);
  // La última comprobación: entre todos miden, exactamente, lo que el territorio.
  if (areaDobleDe(recintos) !== contorno.area) {
    throw new Error("los recintos cosidos no miden lo que el territorio del contorno");
  }

  return {
    recintos,
    informe: {
      extremos: traslados.length,
      extremosEnSuJunta: traslados.filter((metros) => metros === 0).length,
      mayorTrasladoMetros: Math.max(0, ...traslados),
      verticesRecortados,
      verticesDeBucles: delSegundo.verticesDeBucles,
      lineasFuera,
      lineasSinJunta,
      huecos: contorno.huecos,
      solapes: contorno.solapes,
    },
  };
};

/**
 * Cose dos repartos del mismo territorio: devuelve los recintos del segundo con el contorno del
 * primero. Los vértices van en millonésimas de grado.
 *
 * - El contorno del territorio, sus islas y sus enclaves quedan como en el primer reparto, vértice
 *   a vértice. Los recintos del otro lado no cambian.
 * - Las líneas entre dos recintos son las del segundo reparto. Las que llegan a su contorno acaban
 *   en la junta del primero en que el contorno pasa del mismo recinto al mismo otro, y pierden los
 *   vértices que quedan fuera del contorno o desde los que no se ve la junta. Las que caen fuera
 *   no se usan, ni las que van de un punto a otro de su contorno sin junta en el primero.
 * - Un polígono del primer reparto sin líneas de dentro, como una isla o un enclave, se queda con
 *   el recinto que le da el primero.
 * - Un hueco del primer reparto entre recintos del territorio, o un trozo que da a dos a la vez,
 *   se reparte como diga el segundo.
 * - Los anillos giran en el sentido en que lo hacen los del primer reparto.
 *
 * Falla con `CosturaImposible` si los recintos de un reparto se solapan, si un tramo del contorno
 * es de un recinto que el segundo reparto no tiene, si una línea de dentro sale del contorno lejos
 * de sus extremos, no tiene junta o no la ve, o si lo cosido no pasa las tres comprobaciones:
 * ningún cruce, un solo recinto por cara y la misma área, exacta. No hay arreglos por recinto: lo
 * que no casa, para.
 */
export const coser = (repartos: Repartos): Result.Result<Costura, CosturaImposible> =>
  Result.try({
    try: () => coserSinRed(repartos),
    catch: (causa) =>
      new CosturaImposible({ motivo: causa instanceof Error ? causa.message : String(causa) }),
  });

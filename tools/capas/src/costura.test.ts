import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import { coser, type RecintoParaCoser, type Repartos } from "./costura.ts";
import type { AnilloEntero } from "./gml.ts";
import { construirTopologia, crucesDeArcos } from "./topologia.ts";

const MILLON = 1_000_000;

/** Las pruebas dibujan en millonésimas de grado desde este punto, cerca de Barcelona. */
const ORIGEN = [2_000_000, 41_000_000] as const;

type Punto = readonly [number, number];

/** Un anillo cerrado a partir de sus vértices, sin repetir el primero. */
const anillo = (...vertices: ReadonlyArray<Punto>): AnilloEntero =>
  [...vertices, vertices[0] ?? [0, 0]].flatMap(([x, y]) => [ORIGEN[0] + x, ORIGEN[1] + y]);

const recinto = (
  codigo: string,
  ...poligonos: ReadonlyArray<ReadonlyArray<AnilloEntero>>
): RecintoParaCoser => ({ codigo, poligonos });

/** Un rectángulo girando a la izquierda. */
const caja = (oeste: number, sur: number, este: number, norte: number): AnilloEntero =>
  anillo([oeste, sur], [este, sur], [este, norte], [oeste, norte]);

const alReves = (ring: AnilloEntero): AnilloEntero => {
  const vuelto: Array<number> = [];
  for (let k = ring.length - 2; k >= 0; k -= 2) vuelto.push(ring[k] ?? 0, ring[k + 1] ?? 0);
  return vuelto;
};

/** Dos veces el área de un anillo, sin signo y exacta. */
const areaDoble = (ring: AnilloEntero): bigint => {
  let suma = 0n;
  for (let k = 0; k + 3 < ring.length; k += 2) {
    suma +=
      BigInt((ring[k] ?? 0) * (ring[k + 3] ?? 0)) - BigInt((ring[k + 2] ?? 0) * (ring[k + 1] ?? 0));
  }
  return suma < 0n ? -suma : suma;
};

/** Dos veces el área de unos recintos: sus anillos exteriores menos sus agujeros. */
const areaDe = (recintos: ReadonlyArray<RecintoParaCoser>): bigint =>
  recintos
    .flatMap(({ poligonos }) => poligonos)
    .reduce(
      (suma, [exterior = [], ...agujeros]) =>
        agujeros.reduce((resto, agujero) => resto - areaDoble(agujero), suma + areaDoble(exterior)),
      0n,
    );

/** Si el punto cae en el anillo, o `undefined` si cae justo en su borde. */
const enElAnillo = (ring: AnilloEntero, px: number, py: number): boolean | undefined => {
  let dentro = false;
  for (let k = 0; k + 3 < ring.length; k += 2) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = ring.slice(k, k + 4);
    const lado = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
    if (
      lado === 0 &&
      px >= Math.min(x1, x2) &&
      px <= Math.max(x1, x2) &&
      py >= Math.min(y1, y2) &&
      py <= Math.max(y1, y2)
    ) {
      return undefined;
    }
    if (y1 > py !== y2 > py && (y1 < y2 ? lado > 0 : lado < 0)) dentro = !dentro;
  }
  return dentro;
};

/** Los recintos en que cae un punto, o `undefined` si cae en el borde de alguno. */
const recintosDe = (
  recintos: ReadonlyArray<RecintoParaCoser>,
  px: number,
  py: number,
): ReadonlyArray<string> | undefined => {
  const suyos: Array<string> = [];
  for (const { codigo, poligonos } of recintos) {
    for (const [exterior = [], ...agujeros] of poligonos) {
      const caidas = [exterior, ...agujeros].map((ring) => enElAnillo(ring, px, py));
      if (caidas.includes(undefined)) return undefined;
      if (caidas[0] === true && !caidas.slice(1).includes(true)) suyos.push(codigo);
    }
  }
  return suyos;
};

/**
 * Los segmentos del contorno de unos recintos entre los demás: los de las líneas que solo tienen
 * a uno de ellos a un lado. Cada segmento va con su extremo menor delante.
 */
const contornoDe = (
  suyos: ReadonlyArray<RecintoParaCoser>,
  resto: ReadonlyArray<RecintoParaCoser>,
): ReadonlyArray<string> => {
  const { arcos, recintos } = construirTopologia([...suyos, ...resto].map((r) => r.poligonos));
  const usos = new Map<number, number>();
  for (const referencia of recintos.slice(0, suyos.length).flat(3)) {
    const arco = referencia >= 0 ? referencia : ~referencia;
    usos.set(arco, (usos.get(arco) ?? 0) + 1);
  }
  const segmentos: Array<string> = [];
  for (const [arco, cuantos] of usos) {
    if (cuantos !== 1) continue;
    const v = arcos[arco] ?? [];
    for (let k = 0; k + 3 < v.length; k += 2) {
      const a = `${v[k]},${v[k + 1]}`;
      const b = `${v[k + 2]},${v[k + 3]}`;
      segmentos.push(
        (v[k] ?? 0) < (v[k + 2] ?? 0) || (v[k] === v[k + 2] && (v[k + 1] ?? 0) < (v[k + 3] ?? 0))
          ? `${a} ${b}`
          : `${b} ${a}`,
      );
    }
  }
  return segmentos.toSorted();
};

/** Lo más cerca que queda un punto de unos segmentos «x1,y1 x2,y2», en sus unidades. */
const distanciaA = (segmentos: ReadonlyArray<string>, px: number, py: number): number => {
  let minima = Infinity;
  for (const segmento of segmentos) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = segmento.split(/[ ,]/u).map(Number);
    const largo = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    const t = Math.max(0, Math.min(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / largo));
    minima = Math.min(minima, Math.hypot(px - x1 - t * (x2 - x1), py - y1 - t * (y2 - y1)));
  }
  return minima;
};

const generador = (semilla: number) => {
  let estado = semilla;
  return () => {
    estado = (Math.imul(estado, 1_103_515_245) + 12_345) >>> 0;
    return estado / 4_294_967_296;
  };
};

/**
 * Lo que tiene que cumplir cualquier costura de dos repartos sin huecos ni solapes: ningún cruce,
 * el contorno del primero tal cual, la misma área exacta, cada punto del territorio en un solo
 * recinto y ninguno de fuera en alguno, y lejos del contorno, el recinto que dice el segundo.
 * `margen` es lo lejos que llegan a moverse las líneas junto al contorno. Devuelve cuántos puntos
 * ha mirado dentro del territorio y cuántos de ellos lejos del contorno.
 */
const comprobar = (
  { territorio, resto, dentro }: Repartos,
  cosidos: ReadonlyArray<RecintoParaCoser>,
  margen: number,
) => {
  const todos = [...cosidos, ...resto].map((r) => r.poligonos);
  assert.deepStrictEqual(crucesDeArcos(construirTopologia(todos).arcos, MILLON), []);
  const contorno = contornoDe(territorio, resto);
  assert.deepStrictEqual(contornoDe(cosidos, resto), contorno);
  assert.strictEqual(areaDe(cosidos), areaDe(territorio));
  assert.deepStrictEqual(
    cosidos.map((r) => r.codigo).toSorted(),
    dentro.map((r) => r.codigo).toSorted(),
  );

  const xs = territorio.flatMap((r) => r.poligonos.flat(2).filter((_, k) => k % 2 === 0));
  const ys = territorio.flatMap((r) => r.poligonos.flat(2).filter((_, k) => k % 2 === 1));
  const [oeste, este] = [Math.min(...xs) - margen, Math.max(...xs) + margen];
  const [sur, norte] = [Math.min(...ys) - margen, Math.max(...ys) + margen];
  const azar = generador(2026);
  let dentroDelTerritorio = 0;
  let lejosDelContorno = 0;
  for (let k = 0; k < 600; k++) {
    const px = Math.floor(oeste + azar() * (este - oeste)) + 0.5;
    const py = Math.floor(sur + azar() * (norte - sur)) + 0.5;
    const delPrimero = recintosDe(territorio, px, py);
    const delCosido = recintosDe(cosidos, px, py);
    const delSegundo = recintosDe(dentro, px, py);
    if (delPrimero === undefined || delCosido === undefined || delSegundo === undefined) continue;
    const donde = `${px} ${py}`;
    assert.isAtMost(delCosido.length, 1, `solape en ${donde}`);
    assert.strictEqual(delCosido.length, delPrimero.length === 0 ? 0 : 1, `hueco en ${donde}`);
    if (delPrimero.length === 0) continue;
    dentroDelTerritorio += 1;
    if (distanciaA(contorno, px, py) <= margen) continue;
    lejosDelContorno += 1;
    assert.deepStrictEqual(delCosido, delSegundo, `lejos del contorno, en ${donde}`);
  }
  return { dentroDelTerritorio, lejosDelContorno };
};

const cosido = (repartos: Repartos) => Result.getOrThrow(coser(repartos));

const motivoDe = (repartos: Repartos): string => {
  const salida = coser(repartos);
  return Result.isFailure(salida) ? salida.failure.motivo : "";
};

/** A al oeste y B al este de un cuadrado de 1 km, con un vecino al este que no es del territorio. */
const A = recinto("A", [caja(0, 0, 5000, 10_000)]);
const B = recinto("B", [caja(5000, 0, 10_000, 10_000)]);
const VECINO = recinto("V", [caja(10_000, 0, 20_000, 10_000)]);

/**
 * El mismo territorio según otro organismo: 30 m más al oeste, 20 m más al norte por abajo y 40 m
 * más al norte por arriba, con el límite entre A y B por otra línea, y girando al revés.
 */
const LINEA = [
  [4000, 200],
  [4700, 2000],
  [4500, 5000],
  [5400, 8000],
  [5600, 10_400],
] as const;
const OTRA_A = recinto("A", [alReves(anillo([-300, 200], ...LINEA, [-300, 10_400]))]);
const OTRA_B = recinto("B", [
  alReves(anillo([10_200, 10_400], ...LINEA.toReversed(), [10_200, 200])),
]);

describe("costura de dos repartos", () => {
  it("si los dos repartos son el mismo, deja cada recinto como estaba", () => {
    const repartos = {
      territorio: [A, B],
      resto: [VECINO],
      dentro: [recinto("B", [alReves(caja(5000, 0, 10_000, 10_000))]), A],
    };
    const { recintos, informe } = cosido(repartos);
    assert.isAbove(comprobar(repartos, recintos, 0).lejosDelContorno, 500);
    assert.deepStrictEqual(contornoDe([recintos[0] ?? A], []), contornoDe([A], []));
    assert.deepStrictEqual(contornoDe([recintos[1] ?? B], []), contornoDe([B], []));
    assert.deepStrictEqual(informe, {
      extremos: 2,
      extremosEnSuJunta: 2,
      mayorTrasladoMetros: 0,
      verticesRecortados: 0,
      verticesDeBucles: 0,
      lineasFuera: 0,
      lineasSinJunta: 0,
      huecos: 0,
      solapes: 0,
    });
  });

  it("el contorno es el del primero y la línea de dentro, la del segundo, llevada a sus juntas", () => {
    const repartos = { territorio: [A, B], resto: [VECINO], dentro: [OTRA_A, OTRA_B] };
    const { recintos, informe } = cosido(repartos);
    // La línea solo cambia entre el contorno y el último vértice que se queda, a 200 m de él.
    assert.isAbove(comprobar(repartos, recintos, 2100).lejosDelContorno, 100);
    // Sale de la junta de abajo del primer reparto, pasa por los vértices del segundo que quedan
    // dentro, también el que no llegaba al contorno, y acaba en la junta de arriba. El vértice de
    // fuera se pierde.
    const cosida = [[5000, 0], ...LINEA.slice(0, 4), [5000, 10_000]] as const;
    assert.deepStrictEqual(
      contornoDe([recintos[0] ?? B], []),
      contornoDe([recinto("A", [anillo([0, 0], ...cosida, [0, 10_000])])], []),
    );
    assert.deepStrictEqual(
      contornoDe([recintos[1] ?? A], []),
      contornoDe(
        [recinto("B", [anillo([10_000, 10_000], ...cosida.toReversed(), [10_000, 0])])],
        [],
      ),
    );
    assert.strictEqual(informe.extremos, 2);
    assert.strictEqual(informe.extremosEnSuJunta, 0);
    assert.strictEqual(informe.verticesRecortados, 1);
    // De (4000, 200) a (5000, 0): 1.000 millonésimas al este, a 41° de latitud, y 200 al sur.
    assert.closeTo(informe.mayorTrasladoMetros, 86.8, 0.1);
  });

  it("los anillos giran como los del primer reparto, giren como giren los del segundo", () => {
    const aLaIzquierda = cosido({ territorio: [A, B], resto: [], dentro: [OTRA_A, OTRA_B] });
    const aLaDerecha = cosido({
      territorio: [recinto("A", [alReves(caja(0, 0, 5000, 10_000))]), B],
      resto: [],
      dentro: [OTRA_A, OTRA_B],
    });
    const gira = (ring: AnilloEntero | undefined) => {
      let suma = 0;
      for (let k = 0; k + 3 < (ring?.length ?? 0); k += 2) {
        suma +=
          ((ring?.[k] ?? 0) - ORIGEN[0]) * ((ring?.[k + 3] ?? 0) - ORIGEN[1]) -
          ((ring?.[k + 2] ?? 0) - ORIGEN[0]) * ((ring?.[k + 1] ?? 0) - ORIGEN[1]);
      }
      return Math.sign(suma);
    };
    assert.deepStrictEqual(
      aLaIzquierda.recintos.map((r) => gira(r.poligonos[0]?.[0])),
      [1, 1],
    );
    assert.deepStrictEqual(
      aLaDerecha.recintos.map((r) => gira(r.poligonos[0]?.[0])),
      [-1, -1],
    );
  });

  it("una isla sin líneas de dentro, un enclave de otro y un enclave nuevo quedan donde toca", () => {
    const ajeno = caja(7000, 4000, 8000, 5000);
    const repartos = {
      territorio: [
        // A tiene una isla que el segundo reparto no trae.
        recinto("A", [caja(0, 0, 5000, 10_000)], [caja(12_000, 2000, 13_000, 3000)]),
        // B rodea un recinto que no es del territorio.
        recinto("B", [caja(5000, 0, 10_000, 10_000), alReves(ajeno)]),
      ],
      resto: [recinto("X", [ajeno]), recinto("V", [caja(-10_000, 0, 0, 10_000)])],
      dentro: [
        // El segundo reparto no sabe nada del enclave ajeno y trae un municipio E dentro de A.
        recinto("A", [caja(0, 0, 5000, 10_000), alReves(caja(1000, 4000, 2000, 5000))]),
        recinto("B", [caja(5000, 0, 10_000, 10_000)]),
        recinto("E", [caja(1000, 4000, 2000, 5000)]),
      ],
    };
    const { recintos } = cosido(repartos);
    assert.deepStrictEqual(
      recintos.map(({ codigo, poligonos }) => [codigo, poligonos.map((p) => p.length)]),
      [
        ["A", [2, 1]],
        ["B", [2]],
        ["E", [1]],
      ],
    );
    const [a, b, e] = recintos;
    assert.deepStrictEqual(contornoDe([b ?? B], []), contornoDe(repartos.territorio.slice(1), []));
    assert.deepStrictEqual(contornoDe([e ?? B], []), contornoDe(repartos.dentro.slice(2), []));
    assert.deepStrictEqual(recintosDe([a ?? A], 12_500.5 + ORIGEN[0], 2500.5 + ORIGEN[1]), ["A"]);
    assert.deepStrictEqual(recintosDe(recintos, 1500.5 + ORIGEN[0], 4500.5 + ORIGEN[1]), ["E"]);
    assert.deepStrictEqual(recintosDe(recintos, 7500.5 + ORIGEN[0], 4500.5 + ORIGEN[1]), []);
    // Entre todos miden lo que el territorio: A con su isla y B sin el enclave ajeno.
    assert.strictEqual(areaDe(recintos), areaDe(repartos.territorio));
  });

  it("un hueco y un solape del primer reparto entre dos recintos los reparte el segundo", () => {
    // Entre los nudos, A se queda corta 5 m (hueco) y después se mete 5 m en B, que se mete 5 m
    // en ella (solape).
    const conHueco = recinto("A", [
      anillo(
        [0, 0],
        [5000, 0],
        [5000, 2000],
        [4950, 3000],
        [5000, 4000],
        [5050, 5000],
        [5000, 6000],
        [5000, 10_000],
        [0, 10_000],
      ),
    ]);
    const conSolape = recinto("B", [
      anillo(
        [5000, 0],
        [10_000, 0],
        [10_000, 10_000],
        [5000, 10_000],
        [5000, 6000],
        [4950, 5000],
        [5000, 4000],
        [5000, 2000],
      ),
    ]);
    const repartos = { territorio: [conHueco, conSolape], resto: [VECINO], dentro: [A, B] };
    const { recintos, informe } = cosido(repartos);
    assert.strictEqual(informe.huecos, 1);
    assert.strictEqual(informe.solapes, 1);
    assert.deepStrictEqual(contornoDe([recintos[0] ?? B], []), contornoDe([A], []));
    assert.deepStrictEqual(contornoDe([recintos[1] ?? A], []), contornoDe([B], []));
    assert.deepStrictEqual(
      crucesDeArcos(
        construirTopologia([...recintos, VECINO].map((r) => r.poligonos)).arcos,
        MILLON,
      ),
      [],
    );
  });

  it("una línea que solo corta un trozo del contorno de un recinto, sin junta, no se usa", () => {
    // El segundo reparto da a B un pico de la costa de A, lejos de B. En el contorno del primero
    // ese tramo es todo de A: la línea no tiene dónde acabar.
    const pico = anillo([0, 3000], [500, 3500], [0, 4000]);
    const repartos = {
      territorio: [A, B],
      resto: [VECINO],
      dentro: [
        recinto("A", [
          anillo([0, 0], [5000, 0], [5000, 10_000], [0, 10_000], [0, 4000], [500, 3500], [0, 3000]),
        ]),
        recinto("B", [caja(5000, 0, 10_000, 10_000)], [pico]),
      ],
    };
    const { recintos, informe } = cosido(repartos);
    assert.strictEqual(informe.lineasSinJunta, 1);
    assert.deepStrictEqual(contornoDe([recintos[0] ?? B], []), contornoDe([A], []));
    assert.deepStrictEqual(contornoDe([recintos[1] ?? A], []), contornoDe([B], []));
  });

  it("una línea de dentro en una isla que el primer reparto no tiene no se usa", () => {
    const repartos = {
      territorio: [A, B],
      resto: [],
      dentro: [
        recinto("A", [caja(0, 0, 5000, 10_000)], [caja(30_000, 0, 31_000, 1000)]),
        recinto("B", [caja(5000, 0, 10_000, 10_000)], [caja(31_000, 0, 32_000, 1000)]),
      ],
    };
    const { recintos, informe } = cosido(repartos);
    assert.isAbove(comprobar({ ...repartos, dentro: [A, B] }, recintos, 0).lejosDelContorno, 500);
    assert.strictEqual(informe.lineasFuera, 1);
  });

  it("quita un bucle de un palmo de una línea sobre sí misma, y no uno de 10 m", () => {
    // Tras (5100, 3000) la línea vuelve una millonésima atrás y cruza el segmento por el que venía.
    const conBucle = (atras: Punto, cruza: Punto) => {
      const linea = [[5000, 0], [5100, 3000], atras, cruza, [5000, 5000], [5000, 10_000]] as const;
      return {
        territorio: [A, B],
        resto: [VECINO],
        dentro: [
          recinto("A", [anillo([0, 0], ...linea, [0, 10_000])]),
          recinto("B", [anillo([10_000, 0], [10_000, 10_000], ...linea.toReversed())]),
        ],
      };
    };
    const repartos = conBucle([5099, 3000], [5101, 2990]);
    const { recintos, informe } = cosido(repartos);
    assert.strictEqual(informe.verticesDeBucles, 1);
    assert.isAbove(comprobar({ ...repartos, dentro: recintos }, recintos, 0).lejosDelContorno, 500);
    assert.include(
      recintos[0]?.poligonos[0]?.[0]?.join(" ") ?? "",
      `${ORIGEN[0] + 5100} ${ORIGEN[1] + 3000}`,
    );
    assert.notInclude(
      recintos[0]?.poligonos[0]?.[0]?.join(" ") ?? "",
      `${ORIGEN[0] + 5099} ${ORIGEN[1] + 3000}`,
    );
    assert.match(
      motivoDe(conBucle([5000, 3000], [5120, 2900])),
      /^un límite se cruza consigo mismo en /u,
    );
  });

  it("no cose si un límite del segundo no tiene junta en el contorno del primero", () => {
    // El segundo reparto trae un municipio D en la esquina, que en el primero no llega al contorno.
    const dentro = [
      recinto("A", [anillo([0, 0], [5000, 0], [5000, 3000], [5000, 10_000], [0, 10_000])]),
      recinto("B", [anillo([5000, 3000], [10_000, 3000], [10_000, 10_000], [5000, 10_000])]),
      recinto("D", [anillo([5000, 0], [10_000, 0], [10_000, 3000], [5000, 3000])]),
    ];
    assert.match(
      motivoDe({ territorio: [A, B], resto: [VECINO], dentro }),
      /^el límite entre [ABD] y [ABD] que pasa por [\d. ]+ no tiene junta en el contorno$/u,
    );
  });

  it("no cose si una línea de dentro sale del contorno lejos de sus extremos", () => {
    // El segundo reparto es más ancho: el nudo donde se juntan A, B y C cae fuera del primero.
    const territorio = [
      recinto("A", [caja(0, 0, 5000, 5000)]),
      recinto("B", [caja(0, 5000, 5000, 10_000)]),
    ];
    const dentro = [
      recinto("A", [caja(0, 0, 7000, 5000)]),
      recinto("B", [caja(0, 5000, 7000, 10_000)]),
      recinto("C", [anillo([7000, 0], [9000, 0], [9000, 10_000], [7000, 10_000], [7000, 5000])]),
    ];
    assert.match(
      motivoDe({ territorio, resto: [], dentro }),
      /sale del contorno lejos de sus extremos$/u,
    );
  });

  it("no se traga un recinto ajeno metido dentro de un agujero sin tocar su borde", () => {
    // A tiene un agujero H, y dentro de H vive F (del resto) sin tocar el borde de H.
    // H no es un hueco vacío del territorio: A conserva el agujero y no cubre a F.
    const aConAgujero = recinto("A", [
      caja(0, 0, 10_000, 10_000),
      alReves(caja(2000, 2000, 8000, 8000)),
    ]);
    const ajenoDentro = recinto("F", [caja(3000, 3000, 7000, 7000)]);
    const { recintos, informe } = cosido({
      territorio: [aConAgujero],
      resto: [ajenoDentro],
      dentro: [aConAgujero],
    });
    assert.strictEqual(informe.huecos, 0);
    assert.lengthOf(recintos[0]?.poligonos[0] ?? [], 2);
  });

  it("rechaza un enclave del segundo reparto que rodea un agujero ajeno del primero", () => {
    // En el primero, F es un agujero de A; en el segundo, B es un enclave de A que rodea a F.
    // Sin comprobar el menor exterior de todos los recintos, B acabaría cubriendo a F.
    const huecoF = alReves(caja(4000, 4000, 6000, 6000));
    const territorio = [recinto("A", [caja(0, 0, 10_000, 10_000), huecoF])];
    const resto = [recinto("F", [caja(4000, 4000, 6000, 6000)])];
    const dentro = [
      recinto("A", [caja(0, 0, 10_000, 10_000), alReves(caja(2000, 2000, 8000, 8000))]),
      recinto("B", [caja(2000, 2000, 8000, 8000)]),
    ];
    assert.strictEqual(motivoDe({ territorio, resto, dentro }), "A tiene un agujero dentro de B");
  });

  it("no cose dos repartos si los recintos de uno se solapan del todo", () => {
    assert.strictEqual(
      motivoDe({ territorio: [A, recinto("A2", ...A.poligonos), B], resto: [], dentro: [A, B] }),
      "A2 y A se solapan en 2.005 41",
    );
  });
});

/**
 * Una rejilla de municipios de 300 m de lado según dos organismos. El primero la dibuja recta, con
 * un vértice cada 50 m. El segundo mueve cada nudo hasta 15 m, también los del contorno, y cada
 * vértice de en medio, hasta 7. Al oeste hay un vecino que no es del territorio.
 */
const rejilla = (columnas: number, filas: number, semilla: number): Repartos => {
  const LADO = 3000;
  const DESVIO = 150;
  const TROZOS = 6;
  const medios = Array.from({ length: TROZOS - 1 }, (_, k) => k + 1);
  const azar = generador(semilla);
  const mover = (cuanto: number) => Math.round((azar() * 2 - 1) * cuanto);
  const nudos = new Map<string, Punto>();
  const nudo = (i: number, j: number): Punto => {
    const clave = `${i},${j}`;
    const visto = nudos.get(clave);
    if (visto !== undefined) return visto;
    const movido: Punto = [i * LADO + mover(DESVIO), j * LADO + mover(DESVIO)];
    nudos.set(clave, movido);
    return movido;
  };
  const lados = new Map<string, ReadonlyArray<Punto>>();
  /** Los vértices del segundo reparto entre dos nudos vecinos, sin los nudos, de `a` a `b`. */
  const lado = (a: Punto, b: Punto, ia: string, ib: string): ReadonlyArray<Punto> => {
    const alDerecho = ia < ib;
    const clave = alDerecho ? `${ia}|${ib}` : `${ib}|${ia}`;
    let suyos = lados.get(clave);
    if (suyos === undefined) {
      const [p, q] = alDerecho ? [a, b] : [b, a];
      suyos = medios.map((k): Punto => [
        Math.round(p[0] + ((q[0] - p[0]) * k) / TROZOS) + mover(DESVIO / 2),
        Math.round(p[1] + ((q[1] - p[1]) * k) / TROZOS) + mover(DESVIO / 2),
      ]);
      lados.set(clave, suyos);
    }
    return alDerecho ? suyos : suyos.toReversed();
  };
  const recto = (a: Punto, b: Punto): ReadonlyArray<Punto> =>
    medios.map((k): Punto => [
      a[0] + ((b[0] - a[0]) * k) / TROZOS,
      a[1] + ((b[1] - a[1]) * k) / TROZOS,
    ]);
  const territorio: Array<RecintoParaCoser> = [];
  const dentro: Array<RecintoParaCoser> = [];
  for (let i = 0; i < columnas; i++) {
    for (let j = 0; j < filas; j++) {
      const esquinas = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ] as const;
      const rectos: Array<Punto> = [];
      const movidos: Array<Punto> = [];
      for (const [k, [ci, cj]] of esquinas.entries()) {
        const [si, sj] = esquinas[(k + 1) % 4] ?? [0, 0];
        const [a, b]: [Punto, Punto] = [
          [ci * LADO, cj * LADO],
          [si * LADO, sj * LADO],
        ];
        rectos.push(a, ...recto(a, b));
        movidos.push(
          nudo(ci, cj),
          ...lado(nudo(ci, cj), nudo(si, sj), `${ci},${cj}`, `${si},${sj}`),
        );
      }
      territorio.push(recinto(`m${i}${j}`, [anillo(...rectos)]));
      dentro.push(recinto(`m${i}${j}`, [alReves(anillo(...movidos))]));
    }
  }
  const costa: Array<Punto> = [];
  for (let k = 0; k <= filas * TROZOS; k++) costa.push([0, (k * LADO) / TROZOS]);
  const vecino = recinto("V", [anillo([-LADO, 0], ...costa, [-LADO, filas * LADO])]);
  return { territorio, resto: [vecino], dentro };
};

describe("costura de repartos al azar", () => {
  it("40 rejillas de municipios con los nudos y el contorno movidos se cosen sin cruces, huecos ni solapes", () => {
    let extremos = 0;
    let movidos = 0;
    let lejos = 0;
    let lineasAlContorno = 0;
    for (let semilla = 1; semilla <= 40; semilla++) {
      const columnas = 1 + (semilla % 4);
      const filas = 1 + (Math.floor(semilla / 4) % 3);
      // Cada línea entre dos columnas o entre dos filas llega al contorno por sus dos puntas.
      lineasAlContorno += columnas - 1 + (filas - 1);
      const repartos = rejilla(columnas, filas, semilla);
      const salida = coser(repartos);
      if (Result.isFailure(salida)) assert.fail(`semilla ${semilla}: ${salida.failure.motivo}`);
      else {
        // Una línea cambia, como mucho, entre el contorno y su segundo vértice, a 100 m de él.
        lejos += comprobar(repartos, salida.success.recintos, 1300).lejosDelContorno;
        extremos += salida.success.informe.extremos;
        movidos += salida.success.informe.extremos - salida.success.informe.extremosEnSuJunta;
      }
    }
    assert.strictEqual(extremos, 2 * lineasAlContorno);
    assert.isAbove(movidos, 1.9 * lineasAlContorno);
    assert.isAbove(lejos, 3000);
  });

  it("da lo mismo dos veces, y con los recintos en otro orden", () => {
    const repartos = rejilla(3, 3, 7);
    const una = cosido(repartos);
    const otra = cosido({
      territorio: repartos.territorio.toReversed(),
      resto: repartos.resto,
      dentro: repartos.dentro.toReversed(),
    });
    assert.deepStrictEqual(cosido(repartos), una);
    assert.deepStrictEqual(
      otra.recintos.map((r) => [r.codigo, contornoDe([r], [])]),
      una.recintos.map((r) => [r.codigo, contornoDe([r], [])]),
    );
  });
});

import { dentroDelPoligono } from "@celda/dominio/poligono";
import { assert, describe, it } from "@effect/vitest";

import type { AnilloEntero } from "./gml.ts";
import {
  codificarArco,
  construirTopologia,
  crucesDeArcos,
  simplificarArco,
  simplificarArcos,
} from "./topologia.ts";

const MILLON = 1_000_000;

/** Un anillo o un arco en millonésimas a partir de sus vértices en grados. */
const enteros = (...vertices: ReadonlyArray<readonly [number, number]>): AnilloEntero =>
  vertices.flatMap(([x, y]) => [Math.round(x * MILLON), Math.round(y * MILLON)]);

/** Los vértices de un arco en grados, para leer las pruebas. */
const grados = (arco: ReadonlyArray<number>) =>
  Array.from({ length: arco.length / 2 }, (_, k) => [
    (arco[2 * k] ?? 0) / MILLON,
    (arco[2 * k + 1] ?? 0) / MILLON,
  ]);

describe("arcos compartidos", () => {
  it("el lado que comparten dos vecinos es un solo arco, recorrido al revés por uno de ellos", () => {
    const oeste = enteros([1, 40], [2, 40], [2, 40.5], [2, 41], [1, 41], [1, 40]);
    const este = enteros([2, 40], [3, 40], [3, 41], [2, 41], [2, 40.5], [2, 40]);
    const { arcos, recintos } = construirTopologia([[[oeste]], [[este]]]);
    assert.lengthOf(arcos, 3);
    const [refsOeste = []] = recintos[0]?.[0] ?? [];
    const [refsEste = []] = recintos[1]?.[0] ?? [];
    const compartido = refsOeste.find((r) => refsEste.includes(~r));
    assert.isDefined(compartido);
    assert.deepStrictEqual(grados(arcos[compartido ?? 0] ?? []), [
      [2, 40],
      [2, 40.5],
      [2, 41],
    ]);
  });

  it("un enclave y el agujero que llena son el mismo arco, aunque empiecen en otro vértice", () => {
    const hueco = enteros([1.4, 40.4], [1.6, 40.4], [1.6, 40.6], [1.4, 40.6], [1.4, 40.4]);
    const enclave = enteros([1.6, 40.6], [1.6, 40.4], [1.4, 40.4], [1.4, 40.6], [1.6, 40.6]);
    const rodea = enteros([1, 40], [2, 40], [2, 41], [1, 41], [1, 40]);
    const { arcos, recintos } = construirTopologia([[[rodea, hueco]], [[enclave]]]);
    assert.lengthOf(arcos, 2);
    const [agujero] = recintos[0]?.[0]?.[1] ?? [];
    const [exterior] = recintos[1]?.[0]?.[0] ?? [];
    assert.strictEqual(agujero === exterior ? agujero : ~(agujero ?? 0), exterior);
  });

  it("donde se juntan tres recintos se parten los tres anillos", () => {
    const a = enteros([0, 40], [1, 40], [1, 41], [0, 41], [0, 40]);
    const b = enteros([1, 40], [2, 40], [2, 41], [1, 41], [1, 40]);
    const c = enteros([0, 41], [1, 41], [2, 41], [2, 42], [0, 42], [0, 41]);
    const { arcos, recintos } = construirTopologia([[[a]], [[b]], [[c]]]);
    // El límite de A y B, el de A y C, el de B y C y el resto de cada uno.
    assert.lengthOf(arcos, 6);
    assert.lengthOf(recintos[2]?.[0]?.[0] ?? [], 3);
  });
});

describe("simplificación de un arco", () => {
  it("quita lo que se aparta menos de la tolerancia, pero guarda el vértice más lejano", () => {
    // A 41° de latitud, 0,0001° son unos 11 m.
    const arco = enteros([2, 41], [2.01, 41.0001], [2.02, 41], [2.03, 41.0002], [2.04, 41]);
    assert.deepStrictEqual(grados(simplificarArco(arco, 50, MILLON)), [
      [2, 41],
      [2.03, 41.0002],
      [2.04, 41],
    ]);
  });

  it("guarda lo que se aparta más de la tolerancia", () => {
    const arco = enteros([2, 41], [2.01, 41.001], [2.02, 41], [2.03, 41.0001], [2.04, 41]);
    // El vértice a 111 m se queda, y con él el de 2,02°, a unos 74 m de la recta que queda; el
    // de 11 m, no.
    assert.deepStrictEqual(grados(simplificarArco(arco, 50, MILLON)), [
      [2, 41],
      [2.01, 41.001],
      [2.02, 41],
      [2.04, 41],
    ]);
  });

  it("un anillo cerrado más pequeño que la tolerancia sigue siendo un anillo", () => {
    const circulo = Array.from({ length: 24 }, (_, k) => {
      const angulo = (2 * Math.PI * k) / 24;
      return [2 + 0.0002 * Math.cos(angulo), 41 + 0.0002 * Math.sin(angulo)] as const;
    });
    const anillo = enteros(...circulo, circulo[0] ?? [2, 41]);
    const simplificado = simplificarArco(anillo, 50, MILLON);
    const distintos = new Set(grados(simplificado).map((v) => v.join(" ")));
    assert.isAtLeast(distintos.size, 4);
    assert.deepStrictEqual(simplificado.slice(0, 2), simplificado.slice(-2));
  });
});

describe("codificación de un arco", () => {
  it("redondea, quita los vértices repetidos y guarda diferencias", () => {
    const arco = [2_000_004, 41_000_006, 2_000_003, 41_000_008, 2_000_014, 41_000_026];
    assert.deepStrictEqual(codificarArco(arco, 10), [200_000, 4_100_001, 1, 2]);
  });

  it("un arco que cae entero en un punto conserva sus dos extremos", () => {
    assert.deepStrictEqual(
      codificarArco([2_000_001, 41_000_001, 2_000_002, 41_000_002], 10),
      [200_000, 4_100_000, 0, 0],
    );
  });
});

/** Un arco en enteros, tal cual: `[x0, y0, x1, y1, …]`. */
const arcoDe = (...vertices: ReadonlyArray<readonly [number, number]>): Array<number> =>
  vertices.flat();

/** El área con signo de un anillo, positiva si gira a la izquierda. */
const areaConSigno = (anillo: ReadonlyArray<number>): number => {
  let doble = 0;
  for (let k = 0; k + 3 < anillo.length; k += 2) {
    doble += (anillo[k] ?? 0) * (anillo[k + 3] ?? 0) - (anillo[k + 2] ?? 0) * (anillo[k + 1] ?? 0);
  }
  return doble / 2;
};

/** Los vértices de un arco como polígono de `dentroDelPoligono`. */
const poligonoDe = (anillo: ReadonlyArray<number>) => [
  Array.from(
    { length: anillo.length / 2 },
    (_, k) => [anillo[2 * k] ?? 0, anillo[2 * k + 1] ?? 0] as const,
  ),
];

/** El anillo que cierran un límite de oeste a este y el siguiente al norte, unidos por sus extremos. */
const franjaEntre = (sur: ReadonlyArray<number>, norte: ReadonlyArray<number>): Array<number> => {
  const vuelta: Array<number> = [];
  for (let k = norte.length - 2; k >= 0; k -= 2) vuelta.push(norte[k] ?? 0, norte[k + 1] ?? 0);
  return [...sur, ...vuelta, sur[0] ?? 0, sur[1] ?? 0];
};

/** Si `corto` sale de `largo` quitando vértices, sin cambiar el orden ni los extremos. */
const esParteDe = (corto: ReadonlyArray<number>, largo: ReadonlyArray<number>): boolean => {
  let k = 0;
  for (let c = 0; c < corto.length; c += 2) {
    while (k < largo.length && (largo[k] !== corto[c] || largo[k + 1] !== corto[c + 1])) k += 2;
    if (k >= largo.length) return false;
    k += 2;
  }
  return (
    corto[0] === largo[0] &&
    corto[1] === largo[1] &&
    corto.at(-2) === largo.at(-2) &&
    corto.at(-1) === largo.at(-1)
  );
};

/** Números al azar que se repiten: las pruebas no dependen de `Math.random`. */
const azarCon = (semilla: number) => () => {
  semilla = (semilla + 0x6d_2b_79_f5) | 0;
  let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

// A 40° de latitud, una unidad de millonésimas son 0,11 m al norte y 0,085 m al este.
const ESTE = 2_000_000;
const NORTE = 40_000_000;

/**
 * Dos límites que van de oeste a este, uno 100 m al norte del otro, con dientes de 70 m que se
 * meten entre los del otro: un corredor estrecho que serpentea entre los dos.
 */
const peines = (): readonly [Array<number>, Array<number>] => {
  const sur: Array<readonly [number, number]> = [[ESTE, NORTE]];
  const norte: Array<readonly [number, number]> = [[ESTE, NORTE + 900]];
  for (let diente = 0; diente < 6; diente++) {
    const x = ESTE + 2000 + diente * 4000;
    sur.push([x - 300, NORTE], [x, NORTE + 630], [x + 300, NORTE]);
    norte.push([x + 1700, NORTE + 900], [x + 2000, NORTE + 270], [x + 2300, NORTE + 900]);
  }
  sur.push([ESTE + 26_000, NORTE]);
  norte.push([ESTE + 26_000, NORTE + 900]);
  return [arcoDe(...sur), arcoDe(...norte)];
};

describe("pelos de un anillo", () => {
  it("un tramo que va a un vértice y vuelve por donde ha ido no deja ningún arco", () => {
    const limpio = enteros([1, 40], [2, 40], [2, 41], [1, 41], [1, 40]);
    const conPelo = enteros([1, 40], [2, 40], [2.001, 40], [2, 40], [2, 41], [1, 41], [1, 40]);
    const dePunta = enteros([2.001, 40], [2, 40], [2, 41], [1, 41], [1, 40], [2, 40], [2.001, 40]);
    const esperada = construirTopologia([[[limpio]]]);
    assert.deepStrictEqual(construirTopologia([[[conPelo]]]), esperada);
    assert.deepStrictEqual(construirTopologia([[[dePunta]]]), esperada);
    assert.lengthOf(crucesDeArcos(esperada.arcos, MILLON), 0);
  });

  it("un pelo de ida y vuelta por dos vértices también se quita", () => {
    const limpio = enteros([1, 40], [2, 40], [2, 41], [1, 41], [1, 40]);
    const conPelo = enteros(
      [1, 40],
      [2, 40],
      [2.001, 40],
      [2.002, 40],
      [2.001, 40],
      [2, 40],
      [2, 41],
      [1, 41],
      [1, 40],
    );
    assert.deepStrictEqual(construirTopologia([[[conPelo]]]), construirTopologia([[[limpio]]]));
  });
});

describe("cruces entre arcos", () => {
  const cruces = (...arcos: ReadonlyArray<ReadonlyArray<number>>) => crucesDeArcos(arcos, MILLON);

  it("dos arcos que solo comparten un extremo, y los segmentos seguidos de uno, no se cruzan", () => {
    assert.lengthOf(
      cruces(
        arcoDe([0, 0], [100, 0], [200, 50], [300, 0]),
        arcoDe([300, 0], [300, 100]),
        arcoDe([300, 0], [400, -100], [0, -100], [0, 0]),
      ),
      0,
    );
  });

  it("encuentra el cruce de dos segmentos, aunque estén en arcos distintos", () => {
    const [cruce, ...mas] = cruces(arcoDe([0, 0], [100, 100]), arcoDe([0, 100], [100, 0]));
    assert.deepStrictEqual(cruce?.arcos, [0, 1]);
    assert.lengthOf(mas, 0);
  });

  it("encuentra el arco que se cruza consigo mismo", () => {
    const lazo = arcoDe([0, 0], [100, 100], [100, 0], [0, 100]);
    assert.deepStrictEqual(
      cruces(lazo).map((c) => c.arcos),
      [[0, 0]],
    );
  });

  it("un arco que acaba en medio de otro, sin vértice, cuenta", () => {
    assert.lengthOf(cruces(arcoDe([0, 0], [200, 0]), arcoDe([100, 0], [100, 100])), 1);
  });

  it("dos arcos uno encima del otro cuentan, también si son el mismo segmento", () => {
    assert.lengthOf(cruces(arcoDe([0, 0], [200, 0]), arcoDe([100, 0], [300, 0])), 1);
    assert.lengthOf(cruces(arcoDe([0, 0], [200, 0]), arcoDe([200, 0], [0, 0])), 1);
    // Un arco que vuelve sobre su último segmento.
    assert.lengthOf(cruces(arcoDe([0, 0], [200, 0], [100, 0])), 1);
  });

  it("encuentra un cruce entre segmentos de celdas distintas", () => {
    // Dos segmentos de 10 km: cada uno pasa por decenas de celdas de la rejilla.
    assert.lengthOf(
      cruces(arcoDe([0, 0], [100_000, 100_000]), arcoDe([0, 100_000], [100_000, 0])),
      1,
    );
  });
});

describe("simplificación de todos los arcos a la vez", () => {
  it("sin nada alrededor, cada arco sale como con `simplificarArco`", () => {
    const azar = azarCon(7);
    const arcos = Array.from({ length: 20 }, (_, a) => {
      // Cada arco, en su franja: no se acercan unos a otros.
      const vertices = Array.from(
        { length: 40 },
        (_, k) => [ESTE + k * 500, NORTE + a * 100_000 + Math.round(azar() * 3000)] as const,
      );
      return arcoDe(...vertices);
    });
    for (const tolerancia of [0, 2, 50, 200]) {
      assert.deepStrictEqual(
        simplificarArcos(arcos, tolerancia, MILLON),
        arcos.map((arco) => simplificarArco(arco, tolerancia, MILLON)),
      );
    }
  });

  it("un corredor estrecho no se cierra: simplificados por separado, sus dos lados se cruzan", () => {
    const lados = peines();
    assert.lengthOf(crucesDeArcos(lados, MILLON), 0);
    // A 80 m, más que los 70 m de los dientes, cada lado por su cuenta se queda en una punta.
    const sueltos = lados.map((lado) => simplificarArco(lado, 80, MILLON));
    assert.isAbove(crucesDeArcos(sueltos, MILLON).length, 0);
    const juntos = simplificarArcos(lados, 80, MILLON);
    assert.lengthOf(crucesDeArcos(juntos, MILLON), 0);
    // El corredor, cerrado por sus extremos, sigue siendo un anillo que no se pisa.
    const [sur = [], norte = []] = juntos;
    const corredor = franjaEntre(sur, norte);
    assert.lengthOf(crucesDeArcos([corredor], MILLON), 0);
    assert.isAbove(areaConSigno(corredor), 0);
    for (const [k, lado] of juntos.entries()) assert.isTrue(esParteDe(lado, lados[k] ?? []));
  });

  it("un enclave junto a un límite que da un rodeo sigue al mismo lado del límite", () => {
    // El límite rodea por el norte, a 60 m, un enclave de 10 m que queda al sur de él, y más al
    // este sube 170 m.
    const limite = arcoDe(
      [ESTE, NORTE],
      [ESTE + 2000, NORTE],
      [ESTE + 2500, NORTE + 540],
      [ESTE + 3000, NORTE],
      [ESTE + 4000, NORTE + 1500],
      [ESTE + 5000, NORTE],
    );
    const enclave = arcoDe(
      [ESTE + 2450, NORTE + 200],
      [ESTE + 2550, NORTE + 200],
      [ESTE + 2500, NORTE + 290],
      [ESTE + 2450, NORTE + 200],
    );
    // Lo que queda al sur del límite, cerrado por abajo.
    const alSur = (arco: ReadonlyArray<number>) =>
      poligonoDe([...arco, ESTE + 5000, NORTE - 5000, ESTE, NORTE - 5000, ESTE, NORTE]);
    const dentro = (arco: ReadonlyArray<number>) =>
      dentroDelPoligono({ longitud: ESTE + 2500, latitud: NORTE + 230 }, alSur(arco));
    assert.isTrue(dentro(limite));
    // A 80 m, el rodeo de 60 m sobra. El límite suelto pasa por debajo del enclave sin cruzarlo,
    // y el enclave queda al otro lado: buscar cruces no basta para verlo.
    const suelto = simplificarArco(limite, 80, MILLON);
    assert.isFalse(dentro(suelto));
    assert.lengthOf(crucesDeArcos([suelto, enclave], MILLON), 0);
    const [junto = [], suyo = []] = simplificarArcos([limite, enclave], 80, MILLON);
    assert.isTrue(dentro(junto));
    assert.lengthOf(crucesDeArcos([junto, suyo], MILLON), 0);
    assert.deepStrictEqual(suyo, enclave);
  });

  it("dos arcos que salen del mismo vértice siguen en el mismo orden a su alrededor", () => {
    // Del mismo vértice salen un arco largo, que sube hacia el norte antes de irse al este, y uno
    // corto que queda a su derecha.
    const largo = arcoDe(
      [ESTE, NORTE],
      [ESTE + 300, NORTE + 450],
      [ESTE + 2000, NORTE + 900],
      [ESTE + 4000, NORTE],
    );
    const corto = arcoDe([ESTE, NORTE], [ESTE + 600, NORTE + 480]);
    /** A qué lado del primer segmento de `arco` queda el final del corto: negativo, a la derecha. */
    const lado = (arco: ReadonlyArray<number>) =>
      ((arco[2] ?? 0) - ESTE) * 480 - ((arco[3] ?? 0) - NORTE) * 600;
    assert.isBelow(lado(largo), 0);
    // Suelto, a 80 m, el largo pierde su primer vértice y el corto pasa a su izquierda sin que se
    // crucen: solo comparten el vértice del que salen.
    const suelto = simplificarArco(largo, 80, MILLON);
    assert.isAbove(lado(suelto), 0);
    assert.lengthOf(crucesDeArcos([suelto, corto], MILLON), 0);
    const [junto = []] = simplificarArcos([largo, corto], 80, MILLON);
    assert.isBelow(lado(junto), 0);
    assert.lengthOf(crucesDeArcos([junto, corto], MILLON), 0);
  });

  it("un anillo cerrado pequeño sigue siendo un anillo con su sentido", () => {
    const circulo = Array.from({ length: 24 }, (_, k) => {
      const angulo = (2 * Math.PI * k) / 24;
      return [
        ESTE + Math.round(200 * Math.cos(angulo)),
        NORTE + Math.round(200 * Math.sin(angulo)),
      ] as const;
    });
    const anillo = arcoDe(...circulo, circulo[0] ?? [0, 0]);
    const [simplificado = []] = simplificarArcos([anillo], 50, MILLON);
    assert.isTrue(esParteDe(simplificado, anillo));
    assert.isAtLeast(simplificado.length / 2, 5);
    assert.isAbove(areaConSigno(simplificado), 0);
    assert.lengthOf(crucesDeArcos([simplificado], MILLON), 0);
  });

  it("no depende del orden de los arcos", () => {
    const [sur, norte] = peines();
    const directo = simplificarArcos([sur, norte], 80, MILLON);
    const inverso = simplificarArcos([norte, sur], 80, MILLON);
    assert.deepStrictEqual(directo, inverso.toReversed());
  });

  it("no acepta vértices sin redondear", () => {
    assert.throws(() => simplificarArcos([[0.5, 0, 10, 0, 20, 5, 30, 0]], 1, MILLON));
  });

  it("con cualquier tolerancia, unas franjas con dientes y enclaves quedan como estaban", () => {
    let conCrucesSueltos = 0;
    for (let semilla = 1; semilla <= 40; semilla++) {
      const azar = azarCon(semilla);
      // Límites de oeste a este cada 1000 unidades (111 m). En cada columna, un diente de hasta
      // 94 m: hacia arriba en su mitad oeste o hacia abajo en su mitad este, así los de dos
      // límites vecinos se meten unos entre otros sin tocarse. Y enclaves de 5 m sobre la punta de
      // algunos dientes. Cada franja entre dos límites es un recinto.
      const columnas = 12;
      const lineas = 5;
      const limites: Array<Array<number>> = [];
      const enclaves: Array<{ readonly franja: number; readonly arco: Array<number> }> = [];
      for (let linea = 0; linea < lineas; linea++) {
        const y = NORTE + linea * 1000;
        const vertices: Array<readonly [number, number]> = [[ESTE, y]];
        for (let columna = 0; columna < columnas; columna++) {
          const x = ESTE + 1000 + columna * 4000;
          const arriba = (columna + linea) % 2 === 0;
          const alto = Math.round(azar() * 850);
          const punta = 400 + Math.round(azar() * 400);
          if (arriba) {
            vertices.push([x, y], [x + punta, y + alto], [x + 1200, y]);
            vertices.push([x + 1800, y + 3], [x + 2400, y], [x + 3000, y + 3]);
          } else {
            vertices.push([x + 500, y + 3], [x + 1000, y], [x + 1500, y + 3]);
            vertices.push([x + 2000, y], [x + 2000 + punta, y - alto], [x + 3200, y]);
          }
          if (arriba && linea + 1 < lineas && azar() < 0.5) {
            const [ex, ey] = [x + punta, y + alto + 30];
            enclaves.push({
              franja: linea,
              arco: arcoDe([ex - 40, ey], [ex + 40, ey], [ex, ey + 50], [ex - 40, ey]),
            });
          }
        }
        vertices.push([ESTE + 1000 + columnas * 4000, y]);
        limites.push(arcoDe(...vertices));
      }
      const arcos = [...limites, ...enclaves.map((e) => e.arco)];
      assert.lengthOf(crucesDeArcos(arcos, MILLON), 0, `semilla ${semilla}: la entrada`);
      const tolerancia = [5, 20, 60, 120, 400][semilla % 5] ?? 5;
      const juntos = simplificarArcos(arcos, tolerancia, MILLON);
      assert.lengthOf(crucesDeArcos(juntos, MILLON), 0, `semilla ${semilla}`);
      for (const [k, arco] of juntos.entries()) {
        assert.isTrue(esParteDe(arco, arcos[k] ?? []), `semilla ${semilla}, arco ${k}`);
      }
      // Cada franja conserva su sentido y no se pisa, y cada enclave sigue dentro de la suya y
      // fuera de las demás.
      const franjas = Array.from({ length: lineas - 1 }, (_, k) =>
        franjaEntre(juntos[k] ?? [], juntos[k + 1] ?? []),
      );
      for (const [k, franja] of franjas.entries()) {
        assert.isAbove(areaConSigno(franja), 0, `semilla ${semilla}, franja ${k}`);
        assert.lengthOf(crucesDeArcos([franja], MILLON), 0, `semilla ${semilla}, franja ${k}`);
      }
      for (const [e, enclave] of enclaves.entries()) {
        const suyo = juntos[lineas + e] ?? [];
        assert.isAbove(areaConSigno(suyo), 0, `semilla ${semilla}, enclave ${e}`);
        const punto = { longitud: suyo[0] ?? 0, latitud: suyo[1] ?? 0 };
        for (const [k, franja] of franjas.entries()) {
          assert.strictEqual(
            dentroDelPoligono(punto, poligonoDe(franja)),
            k === enclave.franja,
            `semilla ${semilla}, enclave ${e}, franja ${k}`,
          );
        }
      }
      const sueltos = arcos.map((arco) => simplificarArco(arco, tolerancia, MILLON));
      if (crucesDeArcos(sueltos, MILLON).length > 0) conCrucesSueltos += 1;
    }
    // La prueba aprieta: en buena parte de los casos, simplificar por separado cruza arcos.
    assert.isAbove(conCrucesSueltos, 10);
  });
});

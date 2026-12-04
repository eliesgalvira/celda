import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { dentroDelPoligono } from "./barrio.ts";
import {
  indexarMunicipios,
  LimitesCompactos,
  LimitesDeMunicipios,
  lugarDelPunto,
  municipioDelPunto,
  municipiosConHabitantes,
  puntoDeMunicipio,
  RADIO_DEL_NUCLEO_METROS,
  type Territorio,
} from "./municipio.ts";
import { aPlano } from "./plano.ts";

const POR_GRADO = 100_000;

/** Un arco con sus vértices en grados, codificado como en el fichero. */
const arco = (...vertices: ReadonlyArray<readonly [number, number]>): ReadonlyArray<number> => {
  const enteros = vertices.flatMap(([x, y]) => [
    Math.round(x * POR_GRADO),
    Math.round(y * POR_GRADO),
  ]);
  return enteros.map((valor, k) => (k < 2 ? valor : valor - (enteros[k - 2] ?? 0)));
};

/** Un rectángulo cerrado como un solo arco. */
const rectangulo = (oeste: number, sur: number, este: number, norte: number) =>
  arco([oeste, sur], [este, sur], [este, norte], [oeste, norte], [oeste, sur]);

const ARCOS = [
  // 0: el límite en diagonal entre A y B.
  arco([2.02, 41], [2.03, 41.02]),
  // 1: el resto de A.
  arco([2.03, 41.02], [2, 41.02], [2, 41], [2.02, 41]),
  // 2 a 4: el resto de B; el 3 es su límite con el territorio compartido C.
  arco([2.02, 41], [2.05, 41]),
  arco([2.05, 41], [2.05, 41.02]),
  arco([2.05, 41.02], [2.03, 41.02]),
  // 5: el resto de C.
  arco([2.05, 41], [2.07, 41], [2.07, 41.02], [2.05, 41.02]),
  // 6 y 7: D y el hueco que llena el enclave E.
  rectangulo(2.1, 41, 2.2, 41.1),
  rectangulo(2.14, 41.04, 2.16, 41.06),
  // 8 y 9: F y su hueco sin llenar.
  rectangulo(2.3, 41, 2.4, 41.1),
  rectangulo(2.34, 41.04, 2.36, 41.06),
  // 10: un territorio sin provincia.
  rectangulo(2.5, 41, 2.52, 41.02),
  // 11 y 12: Ceuta y Melilla.
  rectangulo(-5.35, 35.87, -5.28, 35.92),
  rectangulo(-2.97, 35.26, -2.92, 35.31),
  // 13 y 14: un municipio en dos islas.
  rectangulo(-16.5, 28, -16.4, 28.1),
  rectangulo(-16.3, 28, -16.2, 28.1),
];

const territorio = (
  codigo: string,
  tipo: Territorio["tipo"],
  provincia: string | null,
  poligonos: Territorio["poligonos"],
): Territorio => ({
  codigo,
  tipo,
  nombre: `Recinto ${codigo}`,
  provincia,
  etiqueta: { longitud: 0, latitud: 0 },
  areaKm2: 1,
  poligonos,
});

const LIMITES: LimitesDeMunicipios = {
  fuente: {
    atribucion: "Instituto Geográfico Nacional",
    producto: "Base de Datos de Límites Jurisdiccionales de España",
    licencia: "CC BY 4.0",
    enlace: "https://www.ign.es/atom/dataset_feeds/lin_lim_mun.es.xml",
    fecha: "2026-08-10",
    huella: "sha256-prueba",
  },
  toleranciaMetros: 50,
  unidadesPorGrado: POR_GRADO,
  provincias: [
    { codigo: "01", nombre: "Araba/Álava", etiqueta: { longitud: 2.15, latitud: 41.02 } },
    { codigo: "08", nombre: "Barcelona", etiqueta: { longitud: 2.03, latitud: 41.01 } },
    { codigo: "09", nombre: "Burgos", etiqueta: { longitud: 2.06, latitud: 41.01 } },
    { codigo: "38", nombre: "Santa Cruz de Tenerife", etiqueta: { longitud: -16.45, latitud: 28 } },
    { codigo: "51", nombre: "Ceuta", etiqueta: { longitud: -5.3, latitud: 35.89 } },
    { codigo: "52", nombre: "Melilla", etiqueta: { longitud: -2.94, latitud: 35.29 } },
  ],
  territorios: [
    territorio("01001", "municipio", "01", [[[6], [~7]]]),
    territorio("08001", "municipio", "08", [[[0, 1]]]),
    territorio("08002", "municipio", "08", [[[~0, 2, 3, 4]]]),
    territorio("08003", "municipio", "08", [[[8], [9]]]),
    territorio("09001", "municipio", "09", [[[7]]]),
    territorio("34070953005", "compartido", "09", [[[~3, 5]]]),
    territorio("34205454001", "sin-provincia", null, [[[10]]]),
    territorio("38001", "municipio", "38", [[[13]], [[14]]]),
    territorio("51001", "municipio", "51", [[[11]]]),
    territorio("52001", "municipio", "52", [[[12]]]),
  ],
  arcos: ARCOS,
};

const INDICE = indexarMunicipios(LIMITES);

const punto = (longitud: number, latitud: number) => ({ longitud, latitud });

/** Los códigos del municipio y de la provincia en que cae un punto. */
const codigos = (longitud: number, latitud: number) => {
  const { municipio, provincia } = municipioDelPunto(punto(longitud, latitud), INDICE);
  return [municipio?.codigo, provincia?.codigo];
};

const leer = Schema.decodeUnknownResult(LimitesDeMunicipios);
const leerCompactos = Schema.decodeUnknownResult(LimitesCompactos);

describe("arcos de los límites", () => {
  it("un arco escrito como texto se lee igual que como lista de números", () => {
    const enTexto = leer({ ...LIMITES, arcos: LIMITES.arcos.map((arco) => arco.join(" ")) });
    assert.deepStrictEqual(Result.getOrThrow(enTexto), LIMITES);
    assert.deepStrictEqual(
      Result.getOrThrow(leer({ ...LIMITES, arcos: ["", "-3 0 12 -7"] })).arcos,
      [[], [-3, 0, 12, -7]],
    );
  });

  it("un texto que no son enteros separados por un espacio no es un arco", () => {
    for (const malo of ["1 2 x", "1  2", "1.5 2", " 1 2", "1 2 ", "1e3 2", "0x10 2", "1 - 2"]) {
      assert.isTrue(Result.isFailure(leer({ ...LIMITES, arcos: [malo] })), `«${malo}»`);
      assert.isTrue(Result.isFailure(leerCompactos({ ...LIMITES, arcos: [malo] })), `«${malo}»`);
    }
  });

  it("los arcos compactos son los mismos números, y con ellos cada punto cae donde caía", () => {
    const compactos = Result.getOrThrow(
      leerCompactos({
        ...LIMITES,
        arcos: LIMITES.arcos.map((arco) => arco.join(" ")),
      }),
    );
    assert.deepStrictEqual(
      compactos.arcos.map((arco) => [...arco]),
      LIMITES.arcos.map((arco) => [...arco]),
    );
    assert.instanceOf(compactos.arcos[0], Int32Array);
    const indice = indexarMunicipios(compactos);
    for (let i = -4; i <= 144; i += 3) {
      for (let j = -4; j <= 48; j += 3) {
        const lugar = punto(2 + i * 0.0005, 41 + j * 0.0005);
        assert.deepStrictEqual(lugarDelPunto(lugar, indice), lugarDelPunto(lugar, INDICE));
      }
    }
  });
});

describe("municipio y provincia de un punto", () => {
  it("un punto dentro de un municipio cae en él y en su provincia", () => {
    assert.deepStrictEqual(codigos(2.005, 41.01), ["08001", "08"]);
    assert.deepStrictEqual(codigos(2.045, 41.01), ["08002", "08"]);
  });

  it("los anillos se rehacen con los arcos compartidos, recorridos en el sentido que toca", () => {
    const [b] = INDICE.poligonosDe(2);
    assert.deepStrictEqual(b?.[0], [
      [2.03, 41.02],
      [2.02, 41],
      [2.05, 41],
      [2.05, 41.02],
      [2.03, 41.02],
    ]);
  });

  it("un punto sobre el límite entre dos municipios cae en uno solo, sea cual sea el orden", () => {
    // El límite es diagonal: el corte del rayo no es exacto, y cada vecino recorre el lado en un
    // sentido distinto.
    const alReves = indexarMunicipios({
      ...LIMITES,
      territorios: LIMITES.territorios.toReversed(),
    });
    for (const [x, y] of [
      [2.025, 41.01],
      [2.0275, 41.015],
      [2.02125, 41.0025],
      [2.02, 41],
    ] as const) {
      const dentro = [1, 2].filter((i) =>
        INDICE.poligonosDe(i).some((poligono) => dentroDelPoligono(punto(x, y), poligono)),
      );
      assert.lengthOf(dentro, 1, `(${x}, ${y})`);
      assert.include(["08001", "08002"], codigos(x, y)[0]);
      assert.strictEqual(
        municipioDelPunto(punto(x, y), alReves).municipio?.codigo,
        codigos(x, y)[0],
      );
    }
  });

  it("mirar arco a arco da lo mismo que reconstruir los anillos, también sobre los vértices", () => {
    // Una malla que pasa por los vértices y los límites de los recintos de prueba y por fuera.
    let dentroDeAlguno = 0;
    for (let i = -4; i <= 144; i++) {
      for (let j = -4; j <= 48; j++) {
        const lugar = punto(2 + i * 0.0005, 41 + j * 0.0005);
        for (const k of LIMITES.territorios.keys()) {
          const conAnillos = INDICE.poligonosDe(k).some((poligono) =>
            dentroDelPoligono(lugar, poligono),
          );
          assert.strictEqual(INDICE.contiene(k, lugar), conAnillos, `recinto ${k}, (${i}, ${j})`);
          if (conAnillos) dentroDeAlguno += 1;
        }
      }
    }
    assert.isAbove(dentroDeAlguno, 1000);
  });

  it("recorrer el exterior de un recinto da los vértices de sus anillos exteriores", () => {
    for (const k of LIMITES.territorios.keys()) {
      const recorridos = new Set<string>();
      INDICE.recorrerExterior(k, (longitud, latitud) => recorridos.add(`${longitud} ${latitud}`));
      const deLosAnillos = new Set(
        INDICE.poligonosDe(k).flatMap(([exterior = []]) => exterior.map(([x, y]) => `${x} ${y}`)),
      );
      assert.deepStrictEqual(recorridos, deLosAnillos, `recinto ${k}`);
    }
  });

  it("los metros al borde de un recinto son los de su lado más cercano, agujeros incluidos", () => {
    /** Lo mismo, lado a lado sobre los anillos reconstruidos. */
    const conAnillos = (k: number, lugar: { longitud: number; latitud: number }) => {
      let minima = Infinity;
      for (const anillo of INDICE.poligonosDe(k).flat()) {
        for (const [i, [x1, y1]] of anillo.entries()) {
          const [x2, y2] = anillo[(i + 1) % anillo.length] ?? [x1, y1];
          const a = aPlano(lugar, { longitud: x1, latitud: y1 });
          const b = aPlano(lugar, { longitud: x2, latitud: y2 });
          const [dx, dy] = [b.este - a.este, b.norte - a.norte];
          const largo = dx * dx + dy * dy;
          const t =
            largo === 0 ? 0 : Math.max(0, Math.min(1, -(a.este * dx + a.norte * dy) / largo));
          minima = Math.min(minima, Math.hypot(a.este + t * dx, a.norte + t * dy));
        }
      }
      return minima;
    };
    let cerca = 0;
    for (let i = -4; i <= 144; i += 2) {
      for (let j = -4; j <= 48; j += 2) {
        const lugar = punto(2 + i * 0.0005, 41 + j * 0.0005);
        for (const k of LIMITES.territorios.keys()) {
          const esperados = conAnillos(k, lugar);
          const metros = INDICE.metrosAlBorde(k, lugar, 200);
          if (esperados <= 200) {
            assert.closeTo(metros, esperados, 1e-6, `recinto ${k}, (${i}, ${j})`);
            cerca += 1;
          } else {
            assert.isAbove(metros, 200, `recinto ${k}, (${i}, ${j})`);
          }
        }
      }
    }
    assert.isAbove(cerca, 500);
  });

  it("un territorio compartido no tiene municipio, pero sí la provincia del territorio", () => {
    assert.deepStrictEqual(codigos(2.06, 41.01), [undefined, "09"]);
  });

  it("un enclave es de su municipio y de su provincia, no del que lo rodea", () => {
    assert.deepStrictEqual(codigos(2.15, 41.05), ["09001", "09"]);
    assert.deepStrictEqual(codigos(2.12, 41.05), ["01001", "01"]);
  });

  it("el hueco de un municipio no es suyo, salvo a 200 m o menos de su borde", () => {
    // A 0,0015° de longitud del borde del hueco: unos 126 m.
    assert.deepStrictEqual(codigos(2.3415, 41.05), ["08003", "08"]);
    // En el centro del hueco, a más de un kilómetro de cualquier borde.
    assert.deepStrictEqual(codigos(2.35, 41.05), [undefined, undefined]);
  });

  it("un punto en el mar a menos de 200 m de la costa va al municipio más cercano", () => {
    // 0,001° de latitud al sur de A son unos 111 m; 0,003°, unos 334 m.
    assert.deepStrictEqual(codigos(2.01, 40.999), ["08001", "08"]);
    assert.deepStrictEqual(codigos(2.01, 40.997), [undefined, undefined]);
    // Frente a B y más lejos de A, va a B.
    assert.deepStrictEqual(codigos(2.04, 40.9985), ["08002", "08"]);
  });

  it("en un territorio sin provincia, o en el mar junto a él, no hay municipio ni provincia", () => {
    assert.deepStrictEqual(codigos(2.51, 41.01), [undefined, undefined]);
    assert.deepStrictEqual(codigos(2.51, 40.999), [undefined, undefined]);
  });

  it("Ceuta y Melilla son municipio y provincia a la vez, al oeste del meridiano cero", () => {
    assert.deepStrictEqual(codigos(-5.31, 35.89), ["51001", "51"]);
    assert.deepStrictEqual(codigos(-2.94, 35.29), ["52001", "52"]);
  });

  it("un municipio en varias islas recoge los puntos de todas", () => {
    assert.deepStrictEqual(codigos(-16.45, 28.05), ["38001", "38"]);
    assert.deepStrictEqual(codigos(-16.25, 28.05), ["38001", "38"]);
    assert.deepStrictEqual(codigos(-16.35, 28.05), [undefined, undefined]);
  });

  it("lejos de todo recinto no hay municipio ni provincia", () => {
    assert.deepStrictEqual(codigos(10, 50), [undefined, undefined]);
  });

  it("el lugar de la ficha lleva el código y el nombre, o null", () => {
    assert.deepStrictEqual(lugarDelPunto(punto(2.005, 41.01), INDICE), {
      municipio: { codigo: "08001", nombre: "Recinto 08001" },
      provincia: { codigo: "08", nombre: "Barcelona" },
    });
    assert.deepStrictEqual(lugarDelPunto(punto(2.06, 41.01), INDICE), {
      municipio: null,
      provincia: { codigo: "09", nombre: "Burgos" },
    });
  });
});

describe("municipios con habitantes", () => {
  it("cruza por código, solo los municipios, y deja null lo que no está en el padrón o en las capitales", () => {
    const municipios = municipiosConHabitantes(
      LIMITES,
      {
        fuente: {
          atribucion: "INE",
          licencia: "CC BY 4.0",
          enlace: "https://www.ine.es/jaxiT3/Tabla.htm?t=29005",
          referencia: "2025-01-01",
          publicada: "2025-12-11",
        },
        municipios: [
          { codigo: "08001", habitantes: 1200 },
          { codigo: "51001", habitantes: 83_595 },
        ],
      },
      {
        capitales: [
          { codigo: "08001", nombre: "Núcleo", posicion: punto(2.01, 41.01) },
          { codigo: "52001", nombre: "Melilla", posicion: punto(-2.94, 35.29) },
        ],
      },
    );
    assert.deepStrictEqual(
      municipios.map((m) => [m.codigo, m.provincia, m.habitantes, m.capital]),
      [
        ["01001", "01", null, null],
        ["08001", "08", 1200, punto(2.01, 41.01)],
        ["08002", "08", null, null],
        ["08003", "08", null, null],
        ["09001", "09", null, null],
        ["38001", "38", null, null],
        ["51001", "51", 83_595, null],
        ["52001", "52", null, punto(-2.94, 35.29)],
      ],
    );
  });
});

describe("punto de un municipio", () => {
  const capital = punto(2, 41);
  const etiqueta = punto(2.1, 41.1);
  /** A `metros` al este de la capital. */
  const alEste = (metros: number) =>
    punto(2 + metros / (111_195 * Math.cos((41 * Math.PI) / 180)), 41);

  it("es la media de sus emplazamientos a menos de 2 km de la capital", () => {
    const cerca = alEste(500);
    const tambien = alEste(1500);
    const lejos = alEste(RADIO_DEL_NUCLEO_METROS + 100);
    const enMedio = puntoDeMunicipio({ capital, etiqueta }, [cerca, lejos, tambien]);
    assert.closeTo(enMedio.longitud, (cerca.longitud + tambien.longitud) / 2, 1e-9);
    assert.strictEqual(enMedio.latitud, 41);
  });

  it("es la capital si todos sus emplazamientos quedan más lejos o no tiene ninguno", () => {
    assert.deepStrictEqual(
      puntoDeMunicipio({ capital, etiqueta }, [alEste(RADIO_DEL_NUCLEO_METROS + 1)]),
      capital,
    );
    assert.deepStrictEqual(puntoDeMunicipio({ capital, etiqueta }, []), capital);
  });

  it("es la etiqueta de su recinto si no tiene capital", () => {
    assert.deepStrictEqual(puntoDeMunicipio({ capital: null, etiqueta }, [alEste(100)]), etiqueta);
  });
});

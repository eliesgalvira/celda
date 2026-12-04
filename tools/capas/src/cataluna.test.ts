import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import { conLosMunicipiosDelIcgc } from "./cataluna.ts";
import { unidadesDelGml } from "./gml.ts";
import { municipiosDelIcgc } from "./icgc.ts";
import {
  gmlDe,
  type MunicipioDePrueba,
  rectangulo,
  shapefileDelIcgc,
  type UnidadDePrueba,
} from "./pruebas.ts";

const MADRID: UnidadDePrueba = {
  codigoNacional: "34132828079",
  nombre: "Madrid",
  poligonos: [[rectangulo(-3.8, 40.3, -3.6, 40.5)]],
};
const DE_HUESCA: UnidadDePrueba = {
  codigoNacional: "34022222001",
  nombre: "Municipio de Huesca",
  poligonos: [[rectangulo(1.95, 41, 2, 41.02)]],
};

const leidas = (...unidades: ReadonlyArray<UnidadDePrueba>) =>
  Result.getOrThrow(unidadesDelGml(gmlDe(unidades)));

/**
 * Dos municipios de Barcelona según el IGN, con un territorio compartido en medio de su límite,
 * uno de Huesca pegado a ellos y Madrid, lejos.
 */
const DEL_IGN = leidas(
  MADRID,
  {
    codigoNacional: "34090808001",
    nombre: "Municipio A",
    poligonos: [
      [
        [
          [2, 41],
          [2.025, 41],
          [2.025, 41.005],
          [2.02, 41.005],
          [2.02, 41.015],
          [2.025, 41.015],
          [2.025, 41.02],
          [2, 41.02],
          [2, 41],
        ],
      ],
    ],
  },
  {
    codigoNacional: "34090853001",
    nombre: "Comunidad de A y B",
    poligonos: [
      [
        [
          [2.02, 41.005],
          [2.025, 41.005],
          [2.03, 41.005],
          [2.03, 41.015],
          [2.025, 41.015],
          [2.02, 41.015],
          [2.02, 41.005],
        ],
      ],
    ],
  },
  {
    codigoNacional: "34090808002",
    nombre: "Municipio B",
    poligonos: [
      [
        [
          [2.025, 41],
          [2.05, 41],
          [2.05, 41.02],
          [2.025, 41.02],
          [2.025, 41.015],
          [2.03, 41.015],
          [2.03, 41.005],
          [2.025, 41.005],
          [2.025, 41],
        ],
      ],
    ],
  },
  DE_HUESCA,
);

/**
 * Los mismos dos municipios según el ICGC: el límite va por medio del territorio compartido, y
 * Cataluña llega 0,001° más al oeste, por dentro de Huesca, y 0,001° menos al norte.
 */
const A_DEL_ICGC: MunicipioDePrueba = {
  codigo: "08001",
  nombre: "Municipi A",
  poligonos: [[rectangulo(1.999, 41, 2.025, 41.019)]],
};
const B_DEL_ICGC: MunicipioDePrueba = {
  codigo: "08002",
  nombre: "Municipi B",
  poligonos: [[rectangulo(2.025, 41, 2.05, 41.019)]],
};

const delIcgc = (...municipios: ReadonlyArray<MunicipioDePrueba>) =>
  Result.getOrThrow(municipiosDelIcgc(shapefileDelIcgc(municipios)));

const motivoDe = (...municipios: ReadonlyArray<MunicipioDePrueba>): string => {
  const salida = conLosMunicipiosDelIcgc(DEL_IGN, delIcgc(...municipios));
  return Result.isFailure(salida) ? salida.failure.motivo : "";
};

/** Oeste, sur, este y norte del primer polígono de una unidad, en millonésimas. */
const cajaDe = (anillo: ReadonlyArray<number> = []) => {
  const xs = anillo.filter((_, k) => k % 2 === 0);
  const ys = anillo.filter((_, k) => k % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

describe("municipios de Cataluña con los límites del ICGC", () => {
  it("reparte Cataluña por la línea del ICGC dentro del contorno del IGN", () => {
    const { unidades, informe } = Result.getOrThrow(
      conLosMunicipiosDelIcgc(DEL_IGN, delIcgc(A_DEL_ICGC, B_DEL_ICGC)),
    );
    // El territorio compartido desaparece: el ICGC lo reparte entre los dos municipios.
    assert.deepStrictEqual(
      unidades.map((unidad) => unidad.codigoNacional),
      ["34132828079", "34090808001", "34090808002", "34022222001"],
    );
    const [, a, b] = unidades;
    // El contorno es el del IGN, de 2° a 2,05° y hasta 41,02°, y el límite, el del ICGC, en 2,025°.
    assert.deepStrictEqual(
      cajaDe(a?.poligonos[0]?.[0]),
      [2_000_000, 41_000_000, 2_025_000, 41_020_000],
    );
    assert.deepStrictEqual(
      cajaDe(b?.poligonos[0]?.[0]),
      [2_025_000, 41_000_000, 2_050_000, 41_020_000],
    );
    // El ICGC acaba el límite 0,001° antes que el contorno del IGN: 111 m.
    assert.closeTo(informe.mayorTrasladoMetros, 111.195, 0.001);
    assert.deepStrictEqual(informe, {
      extremos: 2,
      extremosEnSuJunta: 1,
      mayorTrasladoMetros: informe.mayorTrasladoMetros,
      verticesRecortados: 0,
      verticesDeBucles: 0,
      lineasFuera: 0,
      lineasSinJunta: 0,
      huecos: 0,
      solapes: 0,
    });
  });

  it("cada municipio conserva el código y el nombre del IGN, y el resto de España no se toca", () => {
    const { unidades } = Result.getOrThrow(
      conLosMunicipiosDelIcgc(DEL_IGN, delIcgc(A_DEL_ICGC, B_DEL_ICGC)),
    );
    assert.deepStrictEqual(
      unidades.map((unidad) => unidad.nombre),
      ["Madrid", "Municipio A", "Municipio B", "Municipio de Huesca"],
    );
    assert.strictEqual(unidades[0], DEL_IGN[0]);
    assert.strictEqual(unidades[3], DEL_IGN[4]);
  });

  it("falla si los municipios de Cataluña del IGN y los del ICGC no son los mismos", () => {
    assert.strictEqual(
      motivoDe(A_DEL_ICGC),
      "los municipios de Cataluña del IGN y los del ICGC no son los mismos: 1 solo en el IGN (08002) y 0 solo en el ICGC ()",
    );
    assert.strictEqual(
      motivoDe(A_DEL_ICGC, B_DEL_ICGC, {
        codigo: "08003",
        nombre: "Municipi C",
        poligonos: [[rectangulo(2.05, 41, 2.06, 41.019)]],
      }),
      "los municipios de Cataluña del IGN y los del ICGC no son los mismos: 0 solo en el IGN () y 1 solo en el ICGC (08003)",
    );
  });

  it("falla si no se pueden coser, y dice por qué", () => {
    // Un territorio compartido en el contorno de Cataluña: ese tramo no es de ningún municipio.
    const conCompartidoFuera = leidas(
      { codigoNacional: "34090808001", nombre: "A", poligonos: [[rectangulo(2, 41, 2.02, 41.02)]] },
      {
        codigoNacional: "34090853001",
        nombre: "Comunidad de A y B",
        poligonos: [[rectangulo(2.02, 41, 2.03, 41.02)]],
      },
      {
        codigoNacional: "34090808002",
        nombre: "B",
        poligonos: [[rectangulo(2.03, 41, 2.05, 41.02)]],
      },
    );
    const salida = conLosMunicipiosDelIcgc(conCompartidoFuera, delIcgc(A_DEL_ICGC, B_DEL_ICGC));
    assert.match(
      Result.isFailure(salida) ? salida.failure.motivo : "",
      /^Cataluña no se puede coser: el contorno es de 34090853001, que el segundo reparto no tiene, en 2\.0[23] 41(?:\.02)?$/u,
    );
  });
});

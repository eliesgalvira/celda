// Cada prueba es su propio punto de entrada y monta sus capas, nuevas en cada una.
// @effect-diagnostics strictEffectProvide:off
import { distanciaMetros } from "@celda/dominio/area";
import { dentroDelPoligono } from "@celda/dominio/barrio";
import {
  arcoDe,
  LimitesDeMunicipios,
  municipioDelPunto,
  PadronDeMunicipios,
} from "@celda/dominio/municipio";
import { areaKm2 } from "@celda/dominio/poblacion";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { leerMunicipios } from "./descargaDeMunicipios.ts";
import {
  cruzarConElPadron,
  ficheroDeMunicipios,
  ficheroDePadron,
  TOLERANCIA_METROS,
} from "./municipios.ts";
import { crucesDeArcos } from "./topologia.ts";

/** Los ficheros que escribe `pnpm run municipios`, tal como están en el repositorio. */
const MUNICIPIOS = "../../packages/publicacion/datos/municipios.json";
const PADRON = "../../packages/publicacion/datos/padron.json";

const decodificarLimites = Schema.decodeEffect(Schema.fromJsonString(LimitesDeMunicipios));
const decodificarPadron = Schema.decodeEffect(Schema.fromJsonString(PadronDeMunicipios));

const leer = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const textoLimites = yield* fs.readFileString(MUNICIPIOS);
  const textoPadron = yield* fs.readFileString(PADRON);
  return {
    textoLimites,
    textoPadron,
    limites: yield* decodificarLimites(textoLimites),
    padron: yield* decodificarPadron(textoPadron),
    indice: yield* leerMunicipios(MUNICIPIOS),
  };
}).pipe(Effect.provide(NodeServices.layer));

/** Casos de verdad: dónde está el punto y qué municipio y qué provincia le tocan. */
const CASOS: ReadonlyArray<
  readonly [string, number, number, string | undefined, string | undefined]
> = [
  ["plaza de Catalunya", 2.17, 41.387, "08019", "08"],
  ["L'Hospitalet de Llobregat", 2.1, 41.36, "08101", "08"],
  ["Puerta del Sol", -3.7038, 40.4168, "28079", "28"],
  ["Ceuta", -5.316, 35.889, "51001", "51"],
  ["Melilla", -2.938, 35.292, "52001", "52"],
  ["Palma, en Mallorca", 2.6502, 39.5696, "07040", "07"],
  ["Santa Cruz de Tenerife", -16.2519, 28.4636, "38038", "38"],
  ["Valverde, en El Hierro", -17.915, 27.81, "38048", "38"],
  ["Llívia, rodeada de Francia", 1.9807, 42.4637, "17094", "17"],
  ["el Condado de Treviño, de Burgos y rodeado de Álava", -2.747, 42.735, "09109", "09"],
  ["Bardenas Reales, territorio compartido de Navarra", -1.49, 42.19, undefined, "31"],
  ["Gibraltar, sin provincia", -5.3536, 36.1408, undefined, undefined],
  ["el mar, a 10 km de Barcelona", 2.3, 41.3, undefined, undefined],
];

/**
 * Emplazamientos del registro oficial junto a un límite que, con los límites a 50 m, salían en el
 * municipio de al lado. Son del listado de Barcelona del 28/09/2026
 * (`docs/investigacion/muestras/espana`); el municipio es el de los límites completos del IGN.
 */
const EMPLAZAMIENTOS_JUNTO_A_UN_LIMITE: ReadonlyArray<readonly [string, number, number, string]> = [
  ["Barcelona, a 10 m de L'Hospitalet de Llobregat", 2.112_844, 41.338_757, "08019"],
  ["El Prat de Llobregat, a 16 m de Cornellà de Llobregat", 2.078_983, 41.347_443, "08169"],
  ["Sant Just Desvern, a 29 m de Esplugues de Llobregat", 2.080_364, 41.378_593, "08221"],
  ["Sant Just Desvern, a 31 m de Esplugues de Llobregat", 2.080_333, 41.378_582, "08221"],
];

/**
 * Puntos a 5 m de un límite, con el municipio que les dan los límites completos del IGN. Con los
 * límites a 50 m todos salían en el de al lado, que va en el nombre; el de Toques, además, en otra
 * provincia.
 */
const A_CINCO_METROS_DE_UN_LIMITE: ReadonlyArray<readonly [string, number, number, string]> = [
  ["Madrid, junto a Las Rozas de Madrid", -3.883_897, 40.560_395, "28079"],
  ["Son Servera, junto a Capdepera", 3.432_998, 39.639_241, "07062"],
  ["Xàtiva, junto a el Genovés", -0.470_96, 39.001_406, "46145"],
  ["Robladillo, junto a Geria", -4.883_243, 41.605_119, "47135"],
  ["Motril, junto a Gualchos", -3.417_649, 36.740_768, "18140"],
  ["Illano, junto a Villanueva de Oscos", -6.929_808, 43.357_077, "33029"],
  ["Toques, de A Coruña, junto a Friol, de Lugo", -7.915_759, 43.010_643, "15083"],
  ["Cinco Olivas, junto a Sástago", -0.3698, 41.350_384, "50083"],
  ["Jimera de Líbar, junto a Atajate", -5.256_774, 36.648_704, "29063"],
  ["Ereño, junto a Ibarrangelu", -2.624_377, 43.370_832, "48033"],
  ["Carmona, junto a El Viso del Alcor", -5.685_441, 37.389_464, "41024"],
  ["Santa Brígida, junto a Las Palmas de Gran Canaria", -15.452_163, 28.029_168, "35021"],
];

/** Un arco en diferencias como vértices seguidos, en sus unidades. */
const absoluto = (arco: ReadonlyArray<number>): Array<number> => {
  const vertices: Array<number> = [];
  let x = 0;
  let y = 0;
  for (let k = 0; k + 1 < arco.length; k += 2) {
    x += arco[k] ?? 0;
    y += arco[k + 1] ?? 0;
    vertices.push(x, y);
  }
  return vertices;
};

describe("límites de municipios guardados en el repositorio", () => {
  it.effect("tienen los 8.132 municipios, 81 territorios compartidos y 52 provincias", () =>
    Effect.gen(function* () {
      const { limites, padron } = yield* leer;
      const porTipo = (tipo: string) => limites.territorios.filter((t) => t.tipo === tipo).length;
      assert.strictEqual(porTipo("municipio"), 8132);
      assert.strictEqual(porTipo("compartido"), 81);
      assert.strictEqual(porTipo("sin-provincia"), 7);
      assert.lengthOf(limites.provincias, 52);
      assert.strictEqual(limites.fuente.licencia, "CC BY 4.0");
      assert.strictEqual(padron.fuente.licencia, "CC BY 4.0");
      assert.isTrue(Result.isSuccess(cruzarConElPadron(limites, padron)));
    }),
  );

  it.effect("son lo que escribe la orden, byte a byte", () =>
    Effect.gen(function* () {
      const { textoLimites, textoPadron, limites, padron } = yield* leer;
      assert.isTrue(ficheroDeMunicipios(limites) === textoLimites);
      assert.isTrue(ficheroDePadron(padron) === textoPadron);
    }),
  );

  it.effect("ponen cada punto de prueba en su municipio y su provincia", () =>
    Effect.gen(function* () {
      const { indice } = yield* leer;
      for (const [lugar, longitud, latitud, municipio, provincia] of CASOS) {
        const asignado = municipioDelPunto({ longitud, latitud }, indice);
        assert.deepStrictEqual(
          [asignado.municipio?.codigo, asignado.provincia?.codigo],
          [municipio, provincia],
          lugar,
        );
      }
    }),
  );

  it.effect("están a 2 m y en millonésimas de grado, las de la fuente", () =>
    Effect.gen(function* () {
      const { limites } = yield* leer;
      assert.strictEqual(TOLERANCIA_METROS, 2);
      assert.strictEqual(limites.toleranciaMetros, TOLERANCIA_METROS);
      assert.strictEqual(limites.unidadesPorGrado, 1_000_000);
    }),
  );

  it.effect("ningún arco se cruza con otro ni consigo mismo", () =>
    Effect.gen(function* () {
      const { limites } = yield* leer;
      const cruces = crucesDeArcos(limites.arcos.map(absoluto), limites.unidadesPorGrado);
      assert.deepStrictEqual(cruces.slice(0, 5), []);
    }),
  );

  it.effect("cada anillo se cierra: cada arco empieza donde acaba el anterior", () =>
    Effect.gen(function* () {
      const { limites } = yield* leer;
      const arcos = limites.arcos.map(absoluto);
      /** El primer vértice y el último de un arco recorrido como dice su referencia. */
      const extremos = (referencia: number) => {
        const arco = arcos[arcoDe(referencia)] ?? [];
        const primero = `${arco[0]} ${arco[1]}`;
        const ultimo = `${arco.at(-2)} ${arco.at(-1)}`;
        return referencia >= 0 ? ([primero, ultimo] as const) : ([ultimo, primero] as const);
      };
      let anillos = 0;
      for (const territorio of limites.territorios) {
        for (const anillo of territorio.poligonos.flat()) {
          anillos += 1;
          for (const [k, referencia] of anillo.entries()) {
            const [, acaba] = extremos(referencia);
            const [empieza] = extremos(anillo[(k + 1) % anillo.length] ?? referencia);
            assert.strictEqual(acaba, empieza, `${territorio.codigo}, arco ${referencia}`);
          }
        }
      }
      assert.isAbove(anillos, 8220);
    }),
  );

  it.effect(
    "cada recinto mide lo que con los límites completos, salvo 2 m a lo largo de su borde",
    () =>
      Effect.gen(function* () {
        const { limites, indice } = yield* leer;
        let total = 0;
        let completa = 0;
        for (const [i, territorio] of limites.territorios.entries()) {
          const poligonos = indice.poligonosDe(i);
          let perimetro = 0;
          for (const anillo of poligonos.flat()) {
            for (const [k, [x1, y1]] of anillo.entries()) {
              const [x2, y2] = anillo[(k + 1) % anillo.length] ?? [x1, y1];
              perimetro += distanciaMetros(
                { longitud: x1, latitud: y1 },
                { longitud: x2, latitud: y2 },
              );
            }
          }
          const area = areaKm2(poligonos);
          total += area;
          completa += territorio.areaKm2;
          // `areaKm2` es el área con los límites completos, con cuatro decimales: 100 m².
          assert.isAtMost(
            Math.abs(area - territorio.areaKm2) * 1e6,
            2 * perimetro + 100,
            `${territorio.codigo} ${territorio.nombre}`,
          );
        }
        // Los 505.524 km² de España, con menos de 1 km² de diferencia. A 50 m eran 13 km² de más.
        assert.closeTo(total, completa, 1);
      }),
  );

  it.effect(
    "Llocnou de la Corona, el municipio más pequeño, conserva su forma dentro de Alfafar",
    () =>
      Effect.gen(function* () {
        const { limites, indice } = yield* leer;
        const i = limites.territorios.findIndex((t) => t.codigo === "46152");
        const llocnou = limites.territorios[i];
        assert.strictEqual(llocnou?.nombre, "Llocnou de la Corona");
        // 1,26 hectáreas. A 50 m se quedaba en un cuadrilátero con un 9 % menos.
        const poligonos = indice.poligonosDe(i);
        assert.closeTo(areaKm2(poligonos), llocnou?.areaKm2 ?? 0, 0.02 * (llocnou?.areaKm2 ?? 0));
        assert.isAtLeast(poligonos[0]?.[0]?.length ?? 0, 8);
        const municipioDe = (longitud: number, latitud: number) =>
          municipioDelPunto({ longitud, latitud }, indice).municipio?.codigo;
        assert.strictEqual(municipioDe(-0.381_959, 39.420_583), "46152");
        // Su capital en el Nomenclátor cae 11 m al norte de su recinto, en Alfafar, también con los
        // límites completos: por eso la orden `capitales` la asigna por su nombre.
        assert.strictEqual(municipioDe(-0.381_982, 39.421_399), "46022");
      }),
  );

  it.effect("los emplazamientos junto a un límite caen en su municipio, no en el de al lado", () =>
    Effect.gen(function* () {
      const { indice } = yield* leer;
      for (const casos of [EMPLAZAMIENTOS_JUNTO_A_UN_LIMITE, A_CINCO_METROS_DE_UN_LIMITE]) {
        for (const [lugar, longitud, latitud, municipio] of casos) {
          const asignado = municipioDelPunto({ longitud, latitud }, indice);
          assert.deepStrictEqual(
            [asignado.municipio?.codigo, asignado.provincia?.codigo],
            [municipio, municipio.slice(0, 2)],
            lugar,
          );
        }
      }
    }),
  );

  it.effect("mirar arco a arco da lo mismo que reconstruir los anillos de cada recinto", () =>
    Effect.gen(function* () {
      const { indice } = yield* leer;
      // Puntos repartidos por el área de Barcelona, Gran Canaria y la ría de Vigo, con sus
      // enclaves, sus islas y su costa, contra todos los recintos de su celda.
      let semilla = 2026;
      const azar = () => {
        semilla = (Math.imul(semilla, 1_103_515_245) + 12_345) >>> 0;
        return semilla / 4_294_967_296;
      };
      let dentroDeAlguno = 0;
      for (const [oeste, sur] of [
        [1.9, 41.2],
        [-15.8, 27.7],
        [-8.9, 42.1],
      ] as const) {
        for (let k = 0; k < 700; k++) {
          const punto = { longitud: oeste + azar() * 0.5, latitud: sur + azar() * 0.4 };
          for (const territorio of indice.rejilla.get(
            (Math.floor(punto.longitud / 0.1) + 4000) * 8000 + Math.floor(punto.latitud / 0.1),
          ) ?? []) {
            const conAnillos = indice
              .poligonosDe(territorio)
              .some((poligono) => dentroDelPoligono(punto, poligono));
            assert.strictEqual(indice.contiene(territorio, punto), conAnillos);
            if (conAnillos) dentroDeAlguno += 1;
          }
        }
      }
      assert.isAbove(dentroDeAlguno, 1000);
    }),
  );

  it.effect("un punto en el mar junto a la playa de la Barceloneta es de Barcelona", () =>
    Effect.gen(function* () {
      const { indice } = yield* leer;
      const enElAgua = { longitud: 2.196, latitud: 41.3765 };
      const enAlguno = indice.territorios.some((_, i) =>
        indice.poligonosDe(i).some((poligono) => dentroDelPoligono(enElAgua, poligono)),
      );
      assert.isFalse(enAlguno, "el punto tiene que caer fuera de la costa de los límites");
      assert.strictEqual(municipioDelPunto(enElAgua, indice).municipio?.codigo, "08019");
    }),
  );
});

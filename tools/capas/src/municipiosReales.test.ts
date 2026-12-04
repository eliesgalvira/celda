// Cada prueba es su propio punto de entrada y monta sus capas, nuevas en cada una.
// @effect-diagnostics strictEffectProvide:off
import { distanciaMetros } from "@celda/dominio/area";
import { barrioDelPunto, dentroDelPoligono } from "@celda/dominio/barrio";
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

import { leerLimites } from "./descarga.ts";
import { leerMunicipios } from "./descargaDeMunicipios.ts";
import { PAGINA_ICGC, PROVINCIAS_DE_CATALUNA } from "./icgc.ts";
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
/** Los límites de barrio de Barcelona, del Ayuntamiento, que escribe `pnpm run barrios`. */
const BARRIOS = "../../packages/publicacion/datos/barrios.json";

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
 * (`docs/investigacion/muestras/espana`); el municipio es el de los límites completos. El de
 * Barcelona estaba a 10 m de L'Hospitalet de Llobregat con el límite del IGN; con el del ICGC
 * queda a 112 m.
 */
const EMPLAZAMIENTOS_JUNTO_A_UN_LIMITE: ReadonlyArray<readonly [string, number, number, string]> = [
  ["Barcelona, junto a la Zona Franca", 2.112_844, 41.338_757, "08019"],
  ["Sant Just Desvern, a 29 m de Esplugues de Llobregat", 2.080_364, 41.378_593, "08221"],
  ["Sant Just Desvern, a 31 m de Esplugues de Llobregat", 2.080_333, 41.378_582, "08221"],
];

/**
 * Sitios de Cataluña que el IGN y el ICGC ponen en municipios distintos, con el municipio que les
 * da el ICGC: los límites entre municipios de Cataluña son los suyos (ADR 0017). Cada uno está a
 * más de 100 m de los dos límites, y lleva delante el municipio que le daba el IGN. Los de Zona
 * Universitària son emplazamientos del registro oficial, del mismo listado de Barcelona.
 */
const DONDE_MANDA_EL_ICGC: ReadonlyArray<readonly [string, number, number, string]> = [
  [
    "L'Hospitalet de Llobregat: calle de Esplugues, 35, en Pedralbes",
    2.105_022,
    41.386_616,
    "08019",
  ],
  [
    "L'Hospitalet de Llobregat: avenida Diagonal, 687, en Zona Universitària",
    2.106_914,
    41.382_526,
    "08019",
  ],
  [
    "L'Hospitalet de Llobregat: avenida Diagonal, 661-671, en Zona Universitària",
    2.1095,
    41.383_141,
    "08019",
  ],
  ["L'Hospitalet de Llobregat: entre la Diagonal y Pedralbes", 2.105, 41.384, "08019"],
  [
    "El Prat de Llobregat: calle de la Volta de Llobregat, 20, junto al río",
    2.078_983,
    41.347_443,
    "08073",
  ],
  ["Farrera: la mayor diferencia, de 930 m", 1.3666, 42.4989, "25239"],
  ["Naut Aran: en el puerto de la Bonaigua", 0.978, 42.6633, "25024"],
  ["Torà: junto a Llobera", 1.4436, 41.887, "25129"],
  ["Corbins: junto al Segre", 0.6735, 41.6578, "25012"],
  ["la Comunidad de El Pont de Bar y Cava, que el ICGC no tiene", 1.644_117, 42.348_02, "25030"],
];

/**
 * Sitios junto al contorno de Cataluña que el ICGC pone al otro lado: el contorno es el del IGN,
 * y con él la frontera con Aragón. Cada uno está a más de 50 m de los dos límites y lleva delante
 * lo que dice el ICGC.
 */
const DONDE_MANDA_EL_IGN: ReadonlyArray<readonly [string, number, number, string]> = [
  ["Vielha e Mijaran, según el ICGC: es de Benasque, en Huesca", 0.686, 42.659_95, "22054"],
  ["Vilaller, según el ICGC: es de Montanuy, en Huesca", 0.731_81, 42.537_73, "22157"],
  ["Batea, según el ICGC: es de Nonaspe, en Zaragoza", 0.281_98, 41.153_78, "50189"],
  ["Aragón, según el ICGC: es de Massalcoreig, en Lleida", 0.341_16, 41.482_09, "25131"],
  ["Aragón, según el ICGC: es de el Pont de Suert, en Lleida", 0.709_83, 42.443_66, "25173"],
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
  it.effect("tienen los 8.132 municipios, 80 territorios compartidos y 52 provincias", () =>
    Effect.gen(function* () {
      const { limites, padron } = yield* leer;
      const porTipo = (tipo: string) => limites.territorios.filter((t) => t.tipo === tipo).length;
      assert.strictEqual(porTipo("municipio"), 8132);
      // El IGN trae 81. El de Cataluña, la Comunidad de El Pont de Bar y Cava, lo reparte el ICGC.
      assert.strictEqual(porTipo("compartido"), 80);
      assert.strictEqual(porTipo("sin-provincia"), 7);
      assert.lengthOf(limites.provincias, 52);
      assert.strictEqual(limites.fuente.licencia, "CC BY 4.0");
      assert.strictEqual(padron.fuente.licencia, "CC BY 4.0");
      assert.isTrue(Result.isSuccess(cruzarConElPadron(limites, padron)));
    }),
  );

  it.effect("citan al IGN y, para los límites entre municipios de Cataluña, al ICGC", () =>
    Effect.gen(function* () {
      const { limites } = yield* leer;
      const { interiores, ...delIgn } = limites.fuente;
      assert.strictEqual(delIgn.atribucion, "Instituto Geográfico Nacional");
      assert.strictEqual(delIgn.producto, "Base de Datos de Límites Jurisdiccionales de España");
      assert.match(delIgn.fecha, /^\d{4}-\d{2}-\d{2}$/u);
      assert.lengthOf(interiores ?? [], 1);
      const [delIcgc] = interiores ?? [];
      assert.strictEqual(delIcgc?.atribucion, "Institut Cartogràfic i Geològic de Catalunya");
      assert.strictEqual(delIcgc?.producto, "Divisions administratives");
      assert.strictEqual(delIcgc?.licencia, "CC BY 4.0");
      assert.strictEqual(delIcgc?.enlace, PAGINA_ICGC);
      assert.match(delIcgc?.fecha ?? "", /^\d{4}-\d{2}-\d{2}$/u);
      assert.match(delIcgc?.huella ?? "", /^sha256:[0-9a-f]{64}$/u);
      assert.deepStrictEqual(delIcgc?.provincias, PROVINCIAS_DE_CATALUNA);
    }),
  );

  it.effect(
    "Cataluña tiene sus 947 municipios, sin territorios compartidos y con el área del IGN",
    () =>
      Effect.gen(function* () {
        const { limites } = yield* leer;
        const deCataluna = limites.territorios.filter(
          (t) => t.provincia !== null && PROVINCIAS_DE_CATALUNA.includes(t.provincia),
        );
        const porProvincia = (provincia: string) =>
          deCataluna.filter((t) => t.provincia === provincia && t.tipo === "municipio").length;
        assert.deepStrictEqual(PROVINCIAS_DE_CATALUNA.map(porProvincia), [311, 221, 231, 184]);
        assert.lengthOf(deCataluna, 947);
        // Lo que mide Cataluña con el contorno del IGN, que no cambia: con sus límites de dentro
        // eran 32.070,68 km², contando dos veces 1.444 m² que el IGN da a Bellver de Cerdanya y a
        // Prullans a la vez.
        const area = deCataluna.reduce((suma, t) => suma + t.areaKm2, 0);
        assert.closeTo(area, 32_070.68, 0.01);
        // Barcelona y L'Hospitalet de Llobregat, que con los límites del IGN medían 100,55 y
        // 13,58 km², miden lo que les da el ICGC dentro de la costa del IGN.
        const areaDe = (codigo: string) =>
          deCataluna.find((t) => t.codigo === codigo)?.areaKm2 ?? 0;
        assert.closeTo(areaDe("08019"), 101.6, 0.1);
        assert.closeTo(areaDe("08101"), 12.6, 0.1);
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

  it.effect(
    "en Cataluña los límites entre municipios son los del ICGC: Zona Universitària es de Barcelona",
    () =>
      Effect.gen(function* () {
        const { indice } = yield* leer;
        for (const [lugar, longitud, latitud, municipio] of DONDE_MANDA_EL_ICGC) {
          const punto = { longitud, latitud };
          const asignado = municipioDelPunto(punto, indice);
          assert.deepStrictEqual(
            [asignado.municipio?.codigo, asignado.provincia?.codigo],
            [municipio, municipio.slice(0, 2)],
            lugar,
          );
          // Lejos de cualquier límite: no depende de la simplificación ni del redondeo.
          const territorio = indice.territorios.findIndex((t) => t.codigo === municipio);
          assert.isAbove(indice.metrosAlBorde(territorio, punto, 1000), 100, lugar);
        }
        // Alrededor, cada uno sigue en su sitio: Esplugues de Llobregat y L'Hospitalet de Llobregat.
        const municipioDe = (longitud: number, latitud: number) =>
          municipioDelPunto({ longitud, latitud }, indice).municipio?.codigo;
        assert.strictEqual(municipioDe(2.098, 41.383), "08077");
        assert.strictEqual(municipioDe(2.12, 41.345), "08101");
      }),
  );

  it.effect(
    "el contorno de Cataluña y la frontera con Aragón son los del IGN, no los del ICGC",
    () =>
      Effect.gen(function* () {
        const { indice } = yield* leer;
        for (const [lugar, longitud, latitud, municipio] of DONDE_MANDA_EL_IGN) {
          const punto = { longitud, latitud };
          const asignado = municipioDelPunto(punto, indice);
          assert.deepStrictEqual(
            [asignado.municipio?.codigo, asignado.provincia?.codigo],
            [municipio, municipio.slice(0, 2)],
            lugar,
          );
          const territorio = indice.territorios.findIndex((t) => t.codigo === municipio);
          assert.isAbove(indice.metrosAlBorde(territorio, punto, 1000), 50, lugar);
        }
      }),
  );

  it.effect("los 73 barrios de Barcelona caben en el municipio de Barcelona", () =>
    Effect.gen(function* () {
      const { indice } = yield* leer;
      const barrios = yield* leerLimites(BARRIOS).pipe(Effect.provide(NodeServices.layer));
      assert.lengthOf(barrios.barrios, 73);
      let semilla = 73;
      const azar = () => {
        semilla = (Math.imul(semilla, 1_103_515_245) + 12_345) >>> 0;
        return semilla / 4_294_967_296;
      };
      const enBarrio = new Map<string, number>();
      const enBarcelona = new Map<string, number>();
      for (let k = 0; k < 60_000; k++) {
        const punto = { longitud: 2.05 + azar() * 0.19, latitud: 41.315 + azar() * 0.16 };
        const barrio = barrioDelPunto(punto, barrios.barrios)?.codigo;
        if (barrio === undefined) continue;
        enBarrio.set(barrio, (enBarrio.get(barrio) ?? 0) + 1);
        if (municipioDelPunto(punto, indice).municipio?.codigo === "08019") {
          enBarcelona.set(barrio, (enBarcelona.get(barrio) ?? 0) + 1);
        }
      }
      const suma = (cuentas: ReadonlyMap<string, number>) =>
        [...cuentas.values()].reduce((total, n) => total + n, 0);
      assert.isAbove(suma(enBarrio), 20_000);
      assert.strictEqual(enBarrio.size, 73);
      // Con los límites del IGN quedaba fuera de Barcelona el 1,1 % de los barrios, 1,07 km² de
      // ellos en L'Hospitalet de Llobregat. Con los del ICGC, el 0,1 %, al borde.
      assert.isAbove(suma(enBarcelona) / suma(enBarrio), 0.998);
      // Pedralbes, la Maternitat i Sant Ramon y la Marina del Prat Vermell perdían con el IGN el
      // 13 %, el 10 % y el 4 %.
      for (const barrio of ["21", "20", "12"]) {
        const dentro = (enBarcelona.get(barrio) ?? 0) / (enBarrio.get(barrio) ?? 1);
        assert.isAbove(dentro, 0.99, `barrio ${barrio}`);
      }
      // Ningún barrio pierde más del 2 %.
      for (const [barrio, cuantos] of enBarrio) {
        assert.isAbove((enBarcelona.get(barrio) ?? 0) / cuantos, 0.98, `barrio ${barrio}`);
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

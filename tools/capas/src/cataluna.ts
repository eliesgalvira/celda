import * as Result from "effect/Result";

import { coser, type InformeDeCostura } from "./costura.ts";
import type { UnidadDelIgn } from "./gml.ts";
import { type MunicipioDelIcgc, PROVINCIAS_DE_CATALUNA } from "./icgc.ts";
import { clasificar, MunicipiosIlegibles } from "./municipios.ts";

/**
 * Los municipios de Cataluña con los límites del ICGC dentro del contorno del IGN (ADR 0017).
 *
 * El IGN y el ICGC reparten Cataluña entre los mismos 947 municipios, pero no por las mismas
 * líneas. Medido el 04/12/2026 con los límites del IGN del 10/08/2026 y los del ICGC del
 * 20/01/2026: el 0,36 % de Cataluña, 116 km², cae en un municipio distinto según a quién se
 * pregunte. El IGN da a L'Hospitalet de Llobregat 1,07 km² de los barrios de Barcelona, parte de
 * ellos en Zona Universitària, y sus líneas se apartan de las del ICGC hasta 930 m. La
 * delimitación entre municipios de Cataluña es de la Generalitat, y su mapa es el del ICGC.
 *
 * El contorno de Cataluña no cambia: la frontera con Aragón, donde el ICGC se aparta del IGN hasta
 * 400 m, con la Comunitat Valenciana, Francia y Andorra, y la costa, siguen siendo del IGN,
 * vértice a vértice. Los límites entre comunidades y las fronteras son cosa del Estado, y así los
 * municipios de Aragón y de Castellón no se enteran.
 */

/** Hasta cuántos códigos se nombran en un error. */
const NOMBRADOS = 10;

const lista = (codigos: ReadonlyArray<string>): string =>
  `${codigos.slice(0, NOMBRADOS).join(", ")}${codigos.length > NOMBRADOS ? "…" : ""}`;

/** Las unidades del IGN con Cataluña cosida, y lo que se ha movido al coserla. */
export interface CatalunaCosida {
  readonly unidades: ReadonlyArray<UnidadDelIgn>;
  readonly informe: InformeDeCostura;
}

/**
 * Las unidades del IGN con los municipios de Cataluña repartidos por las líneas del ICGC. Cada
 * municipio conserva su código y su nombre del IGN, que es el del INE (ADR 0025). Un territorio
 * compartido de Cataluña desaparece: el ICGC reparte toda Cataluña entre sus municipios. El resto
 * de España sale tal cual, en el mismo orden.
 *
 * Falla si los municipios de Cataluña del IGN y los del ICGC no son los mismos, código a código,
 * o si no se pueden coser (`coser`).
 */
export const conLosMunicipiosDelIcgc = (
  unidades: ReadonlyArray<UnidadDelIgn>,
  delIcgc: ReadonlyArray<MunicipioDelIcgc>,
): Result.Result<CatalunaCosida, MunicipiosIlegibles> => {
  const clasificadas = unidades.map((unidad) => ({ unidad, ...clasificar(unidad.codigoNacional) }));
  const deCataluna = clasificadas.filter(
    ({ provincia }) => provincia !== null && PROVINCIAS_DE_CATALUNA.includes(provincia),
  );
  const delIgn = new Set(deCataluna.flatMap((u) => (u.tipo === "municipio" ? [u.codigo] : [])));
  const enElIcgc = new Set(delIcgc.map((municipio) => municipio.codigo));
  const soloEnElIgn = [...delIgn].filter((codigo) => !enElIcgc.has(codigo)).toSorted();
  const soloEnElIcgc = [...enElIcgc].filter((codigo) => !delIgn.has(codigo)).toSorted();
  if (soloEnElIgn.length > 0 || soloEnElIcgc.length > 0 || enElIcgc.size !== delIcgc.length) {
    return Result.fail(
      new MunicipiosIlegibles({
        motivo: `los municipios de Cataluña del IGN y los del ICGC no son los mismos: ${soloEnElIgn.length} solo en el IGN (${lista(soloEnElIgn)}) y ${soloEnElIcgc.length} solo en el ICGC (${lista(soloEnElIcgc)})`,
      }),
    );
  }
  const suyas = new Set(deCataluna.map(({ unidad }) => unidad));
  const cosida = coser({
    territorio: deCataluna.map(({ unidad, codigo }) => ({ codigo, poligonos: unidad.poligonos })),
    resto: clasificadas.flatMap(({ unidad, codigo }) =>
      suyas.has(unidad) ? [] : [{ codigo, poligonos: unidad.poligonos }],
    ),
    dentro: delIcgc,
  });
  if (Result.isFailure(cosida)) {
    return Result.fail(
      new MunicipiosIlegibles({
        motivo: `Cataluña no se puede coser: ${cosida.failure.motivo}`,
      }),
    );
  }
  const cosidos = new Map(
    cosida.success.recintos.map(({ codigo, poligonos }) => [codigo, poligonos]),
  );
  return Result.succeed({
    unidades: clasificadas.flatMap(({ unidad, tipo, codigo }) => {
      if (!suyas.has(unidad)) return [unidad];
      const poligonos = cosidos.get(codigo);
      return tipo === "municipio" && poligonos !== undefined ? [{ ...unidad, poligonos }] : [];
    }),
    informe: cosida.success.informe,
  });
};

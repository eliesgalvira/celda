import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type AnilloEntero, MILLONESIMAS, sinEntidades } from "./gml.ts";
import { filasDelDbf, formasDelShp } from "./shapefile.ts";
import { geograficasDeUtm } from "./utm.ts";

/**
 * Lectura de la base municipal del Institut Cartogràfic i Geològic de Catalunya (ICGC), el
 * producto «Divisions administratives» (ADR 0017): los 947 municipios de Cataluña a escala
 * 1:5.000, la oficial, en un Shapefile en UTM ETRS89 del huso 31 norte (EPSG:25831). De aquí salen
 * los límites entre los municipios de Cataluña; el contorno de Cataluña sigue siendo el del IGN.
 */

/** La página del producto, que enlaza la descarga y dice su licencia. */
export const PAGINA_ICGC =
  "https://www.icgc.cat/ca/Geoinformacio-i-mapes/Dades-i-productes/Geoinformacio-cartografica/Divisions-administratives";

/** Los códigos INE de las cuatro provincias de Cataluña. */
export const PROVINCIAS_DE_CATALUNA: ReadonlyArray<string> = ["08", "17", "25", "43"];

/** La base municipal del ICGC no es lo que se esperaba. */
export class IcgcIlegible extends Schema.TaggedError<IcgcIlegible>()("IcgcIlegible", {
  motivo: Schema.String,
}) {}

/** Lo que se usa de la página del producto. */
export interface PaginaDelIcgc {
  readonly producto: string;
  /** Versión de las especificaciones del producto, como «v2r2». */
  readonly version: string;
  /** Fecha de los datos, `AAAA-MM-DD`. */
  readonly fecha: string;
  /** El ZIP con los Shapefile. */
  readonly zip: string;
  /** Si la página dice que los datos van con Creative Commons Reconocimiento 4.0. */
  readonly conCcBy4: boolean;
}

const ZIP_ICGC =
  /href="(https:\/\/datacloud\.icgc\.cat\/datacloud\/divisions-administratives\/shp\/divisions-administratives-(v\d+r\d+)-(\d{4})(\d{2})(\d{2})\.zip)"/u;

/**
 * Lee la página del producto: su nombre, la versión y la fecha, que van en el nombre del ZIP, el
 * enlace del ZIP con los Shapefile y si sigue enlazando la licencia CC BY 4.0.
 */
export const leerPaginaDelIcgc = (html: string): Result.Result<PaginaDelIcgc, IcgcIlegible> => {
  const producto = /<title>([^<|]+?)\s*\|[^<]*<\/title>/u.exec(html)?.[1]?.trim();
  const [, zip, version, anio, mes, dia] = ZIP_ICGC.exec(html) ?? [];
  if (producto === undefined || producto === "") {
    return Result.fail(new IcgcIlegible({ motivo: "la página no dice el nombre del producto" }));
  }
  if (zip === undefined || version === undefined) {
    return Result.fail(new IcgcIlegible({ motivo: "la página no enlaza el ZIP de Shapefile" }));
  }
  return Result.succeed({
    producto: sinEntidades(producto),
    version,
    fecha: `${anio}-${mes}-${dia}`,
    zip,
    conCcBy4: /href="https?:\/\/creativecommons\.org\/licenses\/by\/4\.0\//u.test(html),
  });
};

/** El nombre, dentro del ZIP y sin extensión, de los municipios a escala 1:5.000. */
export const shapefileDeMunicipios = (zip: string): string | undefined => {
  const [, version, fecha] = /-(v\d+r\d+)-(\d{8})\.zip$/u.exec(zip) ?? [];
  return version === undefined || fecha === undefined
    ? undefined
    : `divisions-administratives-${version}-municipis-5000-${fecha}`;
};

const MAGIA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [0, 3, 8, 2, 7, 4, 1, 5, 9, 6],
  [0, 2, 4, 6, 8, 1, 3, 5, 7, 9],
] as const;

/**
 * El dígito de control del INE de un código de municipio de cinco cifras: el de Barcelona,
 * «08019», es 3. El ICGC y el Idescat escriben el código con él detrás, «080193».
 */
export const digitoDeControl = (codigo: string): number => {
  let suma = 0;
  for (const [k, cifra] of [...codigo].entries()) suma += MAGIA[2 - (k % 3)]?.[Number(cifra)] ?? 0;
  return (10 - (suma % 10)) % 10;
};

/** Un municipio de la base del ICGC. */
export interface MunicipioDelIcgc {
  /** Código INE de cinco cifras. */
  readonly codigo: string;
  /** El nombre que le da el ICGC, con el artículo en minúscula: «l'Hospitalet de Llobregat». */
  readonly nombre: string;
  /** Polígonos, cada uno con su anillo exterior y sus agujeros, en millonésimas de grado. */
  readonly poligonos: ReadonlyArray<ReadonlyArray<AnilloEntero>>;
}

/** Los ficheros del Shapefile de municipios. */
export interface ShapefileDelIcgc {
  readonly shp: Uint8Array;
  readonly dbf: Uint8Array;
  /** El sistema de referencia, en texto. */
  readonly prj: string;
  /** La codificación de la tabla, como «UTF-8». */
  readonly cpg: string;
}

/** Huso UTM de Cataluña. */
const HUSO = 31;

/** Lo que tiene que decir el `.prj`: ETRS89, UTM del huso 31 y metros. */
const SISTEMA: ReadonlyArray<RegExp> = [
  /^PROJCS\["ETRS_1989_UTM_Zone_31N"/u,
  /SPHEROID\["GRS_1980",6378137(?:\.0+)?,298\.257222101\]/u,
  /PROJECTION\["Transverse_Mercator"\]/u,
  /PARAMETER\["False_Easting",500000(?:\.0+)?\]/u,
  /PARAMETER\["False_Northing",0(?:\.0+)?\]/u,
  /PARAMETER\["Central_Meridian",3(?:\.0+)?\]/u,
  /PARAMETER\["Scale_Factor",0\.9996\]/u,
  /UNIT\["Meter",1(?:\.0+)?\]\]$/u,
];

/** Dos veces el área de un anillo, con su signo: negativa si gira como las agujas del reloj. */
const areaDoble = (anillo: ArrayLike<number>): number => {
  let suma = 0;
  const [x0 = 0, y0 = 0] = [anillo[0], anillo[1]];
  for (let k = 0; k + 3 < anillo.length; k += 2) {
    suma +=
      ((anillo[k] ?? 0) - x0) * ((anillo[k + 3] ?? 0) - y0) -
      ((anillo[k + 2] ?? 0) - x0) * ((anillo[k + 1] ?? 0) - y0);
  }
  return suma;
};

/** Si el punto cae dentro del anillo, con la regla par-impar. */
const dentro = (anillo: ArrayLike<number>, px: number, py: number): boolean => {
  let cae = false;
  for (let k = 0; k + 3 < anillo.length; k += 2) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = [
      anillo[k],
      anillo[k + 1],
      anillo[k + 2],
      anillo[k + 3],
    ];
    if (y1 > py !== y2 > py && px < x1 + ((py - y1) * (x2 - x1)) / (y2 - y1)) cae = !cae;
  }
  return cae;
};

/** Un anillo en UTM como anillo cerrado en millonésimas de grado. */
const enMillonesimas = (anillo: Float64Array): AnilloEntero => {
  const vertices: Array<number> = [];
  for (let k = 0; k + 1 < anillo.length; k += 2) {
    const [longitud, latitud] = geograficasDeUtm(anillo[k] ?? 0, anillo[k + 1] ?? 0, HUSO);
    vertices.push(Math.round(longitud * MILLONESIMAS), Math.round(latitud * MILLONESIMAS));
  }
  return vertices;
};

/**
 * Los polígonos de una forma del Shapefile, en millonésimas de grado. En un Shapefile los anillos
 * exteriores giran como las agujas del reloj y los agujeros al revés: cada agujero va al menor
 * exterior que contiene su primer lado. Un polígono que al redondear a la resolución del IGN se
 * queda sin área, como un escollo de un palmo, no se guarda.
 */
const poligonosDe = (anillos: ReadonlyArray<Float64Array>) => {
  const exteriores = anillos
    .flatMap((anillo) => {
      const area = areaDoble(anillo);
      const agujeros: Array<Float64Array> = [];
      return area < 0 ? [{ anillo, area: -area, agujeros }] : [];
    })
    .toSorted((a, b) => a.area - b.area);
  for (const agujero of anillos) {
    if (areaDoble(agujero) < 0) continue;
    const px = ((agujero[0] ?? 0) + (agujero[2] ?? 0)) / 2;
    const py = ((agujero[1] ?? 0) + (agujero[3] ?? 0)) / 2;
    const suyo = exteriores.find((exterior) => dentro(exterior.anillo, px, py));
    if (suyo === undefined) throw new Error("tiene un agujero fuera de sus polígonos");
    suyo.agujeros.push(agujero);
  }
  return exteriores.toReversed().flatMap(({ anillo, agujeros }) => {
    const exterior = enMillonesimas(anillo);
    return areaDoble(exterior) === 0 ? [] : [[exterior, ...agujeros.map(enMillonesimas)]];
  });
};

const leerMunicipios = ({ shp, dbf, prj, cpg }: ShapefileDelIcgc) => {
  const sistema = prj.trim();
  if (!SISTEMA.every((parte) => parte.test(sistema))) {
    throw new Error(`el sistema de referencia no es ETRS89 UTM 31N: ${sistema.slice(0, 80)}`);
  }
  const formas = formasDelShp(shp);
  if (Result.isFailure(formas)) throw new Error(formas.failure.motivo);
  const filas = filasDelDbf(dbf, cpg.trim());
  if (Result.isFailure(filas)) throw new Error(filas.failure.motivo);
  if (formas.success.length !== filas.success.length) {
    throw new Error(`hay ${formas.success.length} formas y ${filas.success.length} filas`);
  }
  const vistos = new Set<string>();
  const municipios = filas.success.map((fila, i): MunicipioDelIcgc => {
    const codimuni = fila["CODIMUNI"] ?? "";
    const nombre = fila["NOMMUNI"] ?? "";
    const codigo = codimuni.slice(0, 5);
    if (!/^\d{6}$/u.test(codimuni) || Number(codimuni[5]) !== digitoDeControl(codigo)) {
      throw new Error(`«${codimuni}» no es un código INE con su dígito de control`);
    }
    if (!PROVINCIAS_DE_CATALUNA.includes(codigo.slice(0, 2))) {
      throw new Error(`${codigo} ${nombre} no es de una provincia de Cataluña`);
    }
    if (vistos.has(codigo)) throw new Error(`el código ${codigo} se repite`);
    vistos.add(codigo);
    if (nombre === "") throw new Error(`${codigo} no tiene nombre`);
    try {
      const poligonos = poligonosDe(formas.success[i] ?? []);
      if (poligonos.length === 0) throw new Error("no tiene polígonos");
      return { codigo, nombre, poligonos };
    } catch (causa) {
      throw new Error(
        `${codigo} ${nombre}: ${causa instanceof Error ? causa.message : String(causa)}`,
        { cause: causa },
      );
    }
  });
  return municipios.toSorted((a, b) => (a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 : 0));
};

/**
 * Los municipios del Shapefile del ICGC, por código INE, con sus límites en longitud y latitud
 * ETRS89 redondeadas a millonésimas de grado, la resolución de los límites del IGN. Falla con
 * `IcgcIlegible` si el sistema de referencia no es ETRS89 UTM 31N, si un código no es un código
 * INE de Cataluña con su dígito de control, si se repite o si una geometría no se puede leer.
 */
export const municipiosDelIcgc = (
  ficheros: ShapefileDelIcgc,
): Result.Result<ReadonlyArray<MunicipioDelIcgc>, IcgcIlegible> =>
  Result.try({
    try: () => leerMunicipios(ficheros),
    catch: (causa) =>
      new IcgcIlegible({ motivo: causa instanceof Error ? causa.message : String(causa) }),
  });

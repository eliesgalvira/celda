import * as Effect from "effect/Effect";

import { digitoDeControl } from "./icgc.ts";
import { utmDeGeograficas } from "./utm.ts";

/**
 * Ficheros de prueba con la forma de los de verdad: el GML de unidades administrativas del IGN,
 * el Shapefile de municipios del ICGC y el ZIP en que llega cada uno.
 */

/** Un vértice en grados, longitud y latitud. */
export type Vertice = readonly [number, number];

/** Una unidad administrativa de prueba: sus polígonos con sus anillos cerrados, en grados. */
export interface UnidadDePrueba {
  readonly codigoNacional: string;
  readonly nombre: string;
  readonly poligonos: ReadonlyArray<ReadonlyArray<ReadonlyArray<Vertice>>>;
}

const SISTEMA = "http://www.opengis.net/def/crs/EPSG/0/4258";

/** Un anillo como `gml:posList`, con latitud antes que longitud y seis decimales. */
const posList = (anillo: ReadonlyArray<Vertice>): string =>
  anillo.map(([x, y]) => `${y.toFixed(6)} ${x.toFixed(6)}`).join(" ");

const poligono = (anillos: ReadonlyArray<ReadonlyArray<Vertice>>, n: number): string => {
  const [exterior = [], ...agujeros] = anillos;
  return [
    `<gml:surfaceMember><gml:Polygon gml:id="GEOMETRY_${n}" srsName="${SISTEMA}">`,
    `<gml:exterior><gml:LinearRing><gml:posList>${posList(exterior)}</gml:posList></gml:LinearRing></gml:exterior>`,
    ...agujeros.map(
      (agujero) =>
        `<gml:interior><gml:LinearRing><gml:posList>${posList(agujero)}</gml:posList></gml:LinearRing></gml:interior>`,
    ),
    "</gml:Polygon></gml:surfaceMember>",
  ].join("\n");
};

/** Un GML de unidades administrativas como el de la descarga del IGN, con lo que se lee de él. */
export const gmlDe = (unidades: ReadonlyArray<UnidadDePrueba>): string =>
  [
    "<?xml version='1.0' encoding='UTF-8'?>",
    `<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" numberMatched="${unidades.length}" numberReturned="${unidades.length}">`,
    ...unidades.map((unidad, i) =>
      [
        "<wfs:member>",
        `<au:AdministrativeUnit gml:id="AU_ADMINISTRATIVEUNIT_${unidad.codigoNacional}">`,
        `<au:geometry><gml:MultiSurface gml:id="G${i}" srsName="${SISTEMA}">`,
        ...unidad.poligonos.map((anillos, k) => poligono(anillos, i * 100 + k)),
        "</gml:MultiSurface></au:geometry>",
        `<au:nationalCode>${unidad.codigoNacional}</au:nationalCode>`,
        `<au:name><gn:GeographicalName><gn:spelling><gn:SpellingOfName><gn:text>${unidad.nombre.replaceAll("&", "&amp;")}</gn:text></gn:SpellingOfName></gn:spelling></gn:GeographicalName></au:name>`,
        "</au:AdministrativeUnit>",
        "</wfs:member>",
      ].join("\n"),
    ),
    "</wfs:FeatureCollection>",
  ].join("\n");

/** Un rectángulo cerrado, en el sentido contrario a las agujas del reloj. */
export const rectangulo = (
  oeste: number,
  sur: number,
  este: number,
  norte: number,
): ReadonlyArray<Vertice> => [
  [oeste, sur],
  [este, sur],
  [este, norte],
  [oeste, norte],
  [oeste, sur],
];

const u16 = (valor: number) => [valor & 0xff, (valor >>> 8) & 0xff];
const u32 = (valor: number) => [...u16(valor & 0xff_ff), ...u16(valor >>> 16)];

/**
 * Un ZIP con estos ficheros, de texto o de bytes, comprimidos con deflate, sin CRC: el lector de
 * Celda no lo mira.
 */
export const zipDe = (ficheros: ReadonlyArray<readonly [string, string | Uint8Array]>) =>
  Effect.gen(function* () {
    const locales: Array<number> = [];
    const central: Array<number> = [];
    for (const [nombre, contenido] of ficheros) {
      const datos =
        contenido instanceof Uint8Array ? contenido.slice() : new TextEncoder().encode(contenido);
      const comprimidos = new Uint8Array(
        yield* Effect.promise(() =>
          new Response(
            new Blob([datos]).stream().pipeThrough(new CompressionStream("deflate-raw")),
          ).arrayBuffer(),
        ),
      );
      const bytesNombre = [...new TextEncoder().encode(nombre)];
      const comun = [
        ...u16(20),
        ...u16(0),
        ...u16(8),
        ...u32(0),
        ...u32(0),
        ...u32(comprimidos.length),
        ...u32(datos.length),
        ...u16(bytesNombre.length),
        ...u16(0),
      ];
      central.push(
        ...u32(0x02_01_4b_50),
        ...u16(20),
        ...comun,
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(locales.length),
        ...bytesNombre,
      );
      locales.push(...u32(0x04_03_4b_50), ...comun, ...bytesNombre, ...comprimidos);
    }
    const fin = [
      ...u32(0x06_05_4b_50),
      ...u16(0),
      ...u16(0),
      ...u16(ficheros.length),
      ...u16(ficheros.length),
      ...u32(central.length),
      ...u32(locales.length),
      ...u16(0),
    ];
    return new Uint8Array([...locales, ...central, ...fin]);
  });

/**
 * Los municipios de prueba: A y B comparten un límite en diagonal, B linda con un territorio
 * compartido de Burgos, y aparte hay un territorio sin provincia.
 */
export const GML_MUNICIPIOS_DE_PRUEBA = gmlDe([
  {
    codigoNacional: "34090808002",
    nombre: "Municipio B",
    poligonos: [
      [
        [
          [2.02, 41],
          [2.05, 41],
          [2.05, 41.02],
          [2.03, 41.02],
          [2.02, 41],
        ],
      ],
    ],
  },
  {
    codigoNacional: "34090808001",
    nombre: "Municipio A",
    poligonos: [
      [
        [
          [2, 41],
          [2.02, 41],
          [2.03, 41.02],
          [2, 41.02],
          [2, 41],
        ],
      ],
    ],
  },
  {
    codigoNacional: "34070953005",
    nombre: "Comunidad de prueba",
    poligonos: [[rectangulo(2.05, 41, 2.07, 41.02)]],
  },
  {
    codigoNacional: "34205454001",
    nombre: "Territorio sin provincia",
    poligonos: [[rectangulo(2.5, 41, 2.52, 41.02)]],
  },
]);

/** Las provincias de prueba, con la de los territorios no asociados. */
export const GML_PROVINCIAS_DE_PRUEBA = gmlDe([
  {
    codigoNacional: "34090800000",
    nombre: "Barcelona",
    poligonos: [[rectangulo(2, 41, 2.05, 41.02)]],
  },
  {
    codigoNacional: "34070900000",
    nombre: "Burgos",
    poligonos: [[rectangulo(2.05, 41, 2.07, 41.02)]],
  },
  {
    codigoNacional: "34205400000",
    nombre: "Territorios no asociados a ninguna provincia",
    poligonos: [[rectangulo(2.5, 41, 2.52, 41.02)]],
  },
]);

/** La fuente de los límites de prueba. */
export const FUENTE_DE_PRUEBA = {
  atribucion: "Instituto Geográfico Nacional",
  producto: "Base de Datos de Límites Jurisdiccionales de España",
  licencia: "CC BY 4.0",
  enlace: "https://www.ign.es/atom/dataset_feeds/lin_lim_mun.es.xml",
  fecha: "2026-08-10",
  huella: "sha256:prueba",
};

/**
 * El CSV de la tabla 29005 del INE para los municipios de prueba: con BOM, punto y coma, miles
 * con punto, varios años y un código antiguo sin valor en el último.
 */
export const CSV_DE_PRUEBA = [
  "﻿Municipios;Sexo;Periodo;Total",
  "08001 Municipio A;Total;2025;1.234",
  "08001 Municipio A;Hombres;2025;600",
  "08001 Municipio A;Total;2024;1.200",
  "08002 Municipio B;Total;2025;56",
  "08002 Municipio B;Total;2024;50",
  '08999 Municipio antiguo;Total;2025;""',
  "08999 Municipio antiguo;Total;2024;10",
  "",
].join("\r\n");

/** El canal ATOM del IGN, con lo que se lee de él. */
export const canalDePrueba = (derechos = "CC BY 4.0 ign.es") =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="es">',
    "  <title>Base de Datos de Límites Jurisdiccionales de España</title>",
    `  <rights>${derechos}</rights>`,
    "  <updated>2026-08-10T15:00:00Z</updated>",
    "  <entry>",
    "    <title>Límites Jurisdiccionales de España | application/gml+xml | ETRS89</title>",
    "    <updated>2026-08-10T15:00:00Z</updated>",
    '    <link rel="alternate" href="https://centrodedescargas.cnig.es/CentroDescargas/documentos/atom/au/lineas_limite_gml.zip" type="application/gml+xml"/>',
    "  </entry>",
    "</feed>",
  ].join("\n");

/** Un trozo del aviso legal del INE con su licencia. */
export const AVISO_DE_PRUEBA =
  '<p>La licencia de uso de la información estadística de este sitio web es la <a href="https://creativecommons.org/licenses/by/4.0/deed.es">Creative Commons Reconocimiento 4.0</a> (CC BY 4.0).</p>';

const u32be = (valor: number) => [...u32(valor)].toReversed();

const f64 = (valor: number) => [...new Uint8Array(new Float64Array([valor]).buffer)];

/**
 * Un `.shp` de polígonos con estas formas, cada una con sus anillos y cada anillo con sus
 * vértices, como los da quien lo escribe: sin cajas, que el lector de Celda no mira.
 */
export const shpDe = (
  formas: ReadonlyArray<ReadonlyArray<ReadonlyArray<Vertice>>>,
  tipo = 5,
): Uint8Array<ArrayBuffer> => {
  const registros = formas.flatMap((anillos, n) => {
    const partes: Array<number> = [];
    let puntos = 0;
    for (const anillo of anillos) {
      partes.push(puntos);
      puntos += anillo.length;
    }
    const contenido = [
      ...u32(tipo),
      ...Array.from({ length: 32 }, () => 0),
      ...u32(anillos.length),
      ...u32(puntos),
      ...partes.flatMap(u32),
      ...anillos.flat().flatMap(([x, y]) => [...f64(x), ...f64(y)]),
    ];
    return [...u32be(n + 1), ...u32be(contenido.length / 2), ...contenido];
  });
  const cabecera = [
    ...u32be(9994),
    ...Array.from({ length: 20 }, () => 0),
    ...u32be((100 + registros.length) / 2),
    ...u32(1000),
    ...u32(tipo),
    ...Array.from({ length: 64 }, () => 0),
  ];
  return new Uint8Array([...cabecera, ...registros]);
};

/** Un `.dbf` con estos campos de texto, cada uno con su largo en bytes, y estas filas. */
export const dbfDe = (
  campos: ReadonlyArray<readonly [string, number]>,
  filas: ReadonlyArray<Readonly<Record<string, string>>>,
): Uint8Array<ArrayBuffer> => {
  const texto = new TextEncoder();
  const largo = 1 + campos.reduce((suma, [, bytes]) => suma + bytes, 0);
  const descriptores = campos.flatMap(([nombre, bytes]) => [
    ...Array.from({ length: 11 }, (_, k) => nombre.charCodeAt(k) || 0),
    "C".charCodeAt(0),
    ...u32(0),
    bytes,
    ...Array.from({ length: 15 }, () => 0),
  ]);
  const cabecera = [
    3,
    126,
    1,
    20,
    ...u32(filas.length),
    ...u16(32 + descriptores.length + 1),
    ...u16(largo),
    ...Array.from({ length: 20 }, () => 0),
  ];
  const registros = filas.flatMap((fila) => [
    0x20,
    ...campos.flatMap(([nombre, bytes]) => {
      const valor = [...texto.encode(fila[nombre] ?? "")];
      return [...valor, ...Array.from({ length: bytes - valor.length }, () => 0x20)];
    }),
  ]);
  return new Uint8Array([...cabecera, ...descriptores, 0x0d, ...registros]);
};

/** El `.prj` de los Shapefile del ICGC: ETRS89 en UTM del huso 31 norte. */
export const PRJ_DEL_ICGC =
  'PROJCS["ETRS_1989_UTM_Zone_31N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",3.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

/** Un municipio de prueba como los del ICGC: su código INE, su nombre y sus polígonos en grados. */
export interface MunicipioDePrueba {
  readonly codigo: string;
  readonly nombre: string;
  /** Polígonos con sus anillos cerrados, el exterior girando a la izquierda, como en el GML. */
  readonly poligonos: ReadonlyArray<ReadonlyArray<ReadonlyArray<Vertice>>>;
}

/**
 * El Shapefile de municipios del ICGC con estos municipios: en UTM del huso 31, con los anillos
 * exteriores girando como las agujas del reloj y los agujeros al revés, y el código con su dígito
 * de control.
 */
export const shapefileDelIcgc = (municipios: ReadonlyArray<MunicipioDePrueba>) => ({
  shp: shpDe(
    municipios.map(({ poligonos }) =>
      poligonos.flatMap((anillos) =>
        anillos.map((anillo) => anillo.toReversed().map(([x, y]) => utmDeGeograficas(x, y, 31))),
      ),
    ),
  ),
  dbf: dbfDe(
    [
      ["CODIMUNI", 6],
      ["NOMMUNI", 60],
    ],
    municipios.map(({ codigo, nombre }) => ({
      CODIMUNI: `${codigo}${digitoDeControl(codigo)}`,
      NOMMUNI: nombre,
    })),
  ),
  prj: PRJ_DEL_ICGC,
  cpg: "UTF-8",
});

/** El nombre, sin extensión, del Shapefile de municipios dentro del ZIP de prueba del ICGC. */
export const BASE_DEL_ICGC = "divisions-administratives-v2r2-municipis-5000-20260120";

/** El ZIP del ICGC con el Shapefile de estos municipios. */
export const zipDelIcgc = (municipios: ReadonlyArray<MunicipioDePrueba>) => {
  const { shp, dbf, prj, cpg } = shapefileDelIcgc(municipios);
  return zipDe([
    [`${BASE_DEL_ICGC}.shp`, shp],
    [`${BASE_DEL_ICGC}.dbf`, dbf],
    [`${BASE_DEL_ICGC}.prj`, prj],
    [`${BASE_DEL_ICGC}.cpg`, cpg],
  ]);
};

/** Los municipios de prueba de Cataluña como los da el ICGC: los mismos A y B que da el IGN. */
export const MUNICIPIOS_DEL_ICGC_DE_PRUEBA: ReadonlyArray<MunicipioDePrueba> = [
  {
    codigo: "08001",
    nombre: "Municipi A",
    poligonos: [
      [
        [
          [2, 41],
          [2.02, 41],
          [2.03, 41.02],
          [2, 41.02],
          [2, 41],
        ],
      ],
    ],
  },
  {
    codigo: "08002",
    nombre: "Municipi B",
    poligonos: [
      [
        [
          [2.02, 41],
          [2.05, 41],
          [2.05, 41.02],
          [2.03, 41.02],
          [2.02, 41],
        ],
      ],
    ],
  },
];

/** La página del producto del ICGC, con lo que se lee de ella. */
export const paginaDelIcgcDePrueba = (
  licencia = '<a href="http://creativecommons.org/licenses/by/4.0/deed.ca">Geoinformació de l’ICGC subjecta a una llicència de Reconeixement 4.0 Internacional de Creative Commons.</a>',
) =>
  [
    "<!DOCTYPE html>",
    '<html lang="ca"><head><title>Divisions administratives | icgc</title></head><body>',
    "<h1>Divisions administratives</h1>",
    licencia,
    "<p>Darrera actualització. Data: 20/01/2026.</p>",
    '<a href="https://datacloud.icgc.cat/datacloud/divisions-administratives/gpkg/divisions-administratives-v2r2-20260120.zip">Geopackage</a>',
    '<a href="https://datacloud.icgc.cat/datacloud/divisions-administratives/shp/divisions-administratives-v2r2-20260120.zip">SHP</a>',
    "</body></html>",
  ].join("\n");

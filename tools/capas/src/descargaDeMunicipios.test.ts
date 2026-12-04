// Cada prueba es su propio punto de entrada y monta sus capas, nuevas en cada una.
// @effect-diagnostics strictEffectProvide:off
import { LimitesDeMunicipios, PadronDeMunicipios } from "@celda/dominio/municipio";
import {
  clienteDePrueba,
  NO_HAY_ROBOTS,
  type Peticion,
  type Respuesta,
} from "@celda/ingesta/pruebas/http";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { descargarMunicipios, fechaDeCabecera, leerCanalDelIgn } from "./descargaDeMunicipios.ts";
import { GML_MUNICIPIOS, GML_PROVINCIAS } from "./municipios.ts";
import {
  AVISO_DE_PRUEBA,
  canalDePrueba,
  CSV_DE_PRUEBA,
  GML_MUNICIPIOS_DE_PRUEBA,
  GML_PROVINCIAS_DE_PRUEBA,
  type MunicipioDePrueba,
  MUNICIPIOS_DEL_ICGC_DE_PRUEBA,
  paginaDelIcgcDePrueba,
  rectangulo,
  zipDe,
  zipDelIcgc,
} from "./pruebas.ts";

const decodificarLimites = Schema.decodeSync(Schema.fromJsonString(LimitesDeMunicipios));
const decodificarPadron = Schema.decodeSync(Schema.fromJsonString(PadronDeMunicipios));

const CANAL = "/atom/dataset_feeds/lin_lim_mun.es.xml";
const ZIP = "/CentroDescargas/documentos/atom/au/lineas_limite_gml.zip";
const PAGINA_ICGC =
  "/ca/Geoinformacio-i-mapes/Dades-i-productes/Geoinformacio-cartografica/Divisions-administratives";
const ZIP_ICGC =
  "/datacloud/divisions-administratives/shp/divisions-administratives-v2r2-20260120.zip";
const AVISO = "/dyngs/AYU/index.htm?cid=125";
const CSV = "/jaxiT3/files/t/es/csv_bdsc/29005.csv";

interface Fuentes {
  readonly canal?: string;
  readonly robotsIcgc?: Respuesta;
  readonly paginaIcgc?: string;
  readonly municipiosDelIcgc?: ReadonlyArray<MunicipioDePrueba>;
  readonly robotsIne?: Respuesta;
  readonly aviso?: string;
  readonly csv?: string;
}

/**
 * Descarga con los sitios de prueba en una carpeta temporal, `veces` seguidas. Devuelve cómo
 * acabó la última, las peticiones de todas y qué quedó escrito.
 */
const descargar = (fuentes: Fuentes = {}, veces = 1) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const carpeta = yield* fs.makeTempDirectoryScoped();
    const zip = yield* zipDe([
      [GML_MUNICIPIOS, GML_MUNICIPIOS_DE_PRUEBA],
      [GML_PROVINCIAS, GML_PROVINCIAS_DE_PRUEBA],
    ]);
    const zipIcgc = yield* zipDelIcgc(fuentes.municipiosDelIcgc ?? MUNICIPIOS_DEL_ICGC_DE_PRUEBA);
    // Lo que contesta cada sitio a cada ruta. Un sitio sin `robots.txt` aquí no tiene.
    const respuestas = new Map<string, Respuesta>([
      [`www.ign.es${CANAL}`, { estado: 200, cuerpo: fuentes.canal ?? canalDePrueba() }],
      [`centrodedescargas.cnig.es${ZIP}`, { estado: 200, cuerpo: new Uint8Array(zip) }],
      [
        "www.icgc.cat/robots.txt",
        fuentes.robotsIcgc ?? { estado: 200, cuerpo: "User-agent: *\nDisallow: /admin/\n" },
      ],
      [
        `www.icgc.cat${PAGINA_ICGC}`,
        { estado: 200, cuerpo: fuentes.paginaIcgc ?? paginaDelIcgcDePrueba() },
      ],
      [`datacloud.icgc.cat${ZIP_ICGC}`, { estado: 200, cuerpo: new Uint8Array(zipIcgc) }],
      [
        "www.ine.es/robots.txt",
        fuentes.robotsIne ?? { estado: 200, cuerpo: "User-agent: *\nDisallow: /cgi-bin/\n" },
      ],
      [`www.ine.es${AVISO}`, { estado: 200, cuerpo: fuentes.aviso ?? AVISO_DE_PRUEBA }],
      [
        `www.ine.es${CSV}`,
        {
          estado: 200,
          cuerpo: fuentes.csv ?? CSV_DE_PRUEBA,
          cabeceras: { "last-modified": "Thu, 11 Dec 2025 10:00:09 GMT" },
        },
      ],
    ]);
    const responder = (url: URL): Respuesta => {
      const ruta = `${url.pathname}${url.search}`;
      const sinRuta = ruta === "/robots.txt" ? NO_HAY_ROBOTS : { estado: 404, cuerpo: "" };
      return respuestas.get(`${url.host}${ruta}`) ?? sinRuta;
    };
    const peticiones = yield* Ref.make<ReadonlyArray<Peticion>>([]);
    const opciones = {
      municipios: `${carpeta}/municipios.json`,
      padron: `${carpeta}/padron.json`,
      cache: `${carpeta}/cache`,
      pausa: Duration.zero,
    };
    const una = Effect.result(
      descargarMunicipios(opciones).pipe(Effect.provide(clienteDePrueba(peticiones, responder))),
    );
    let salida = yield* una;
    for (let vez = 1; vez < veces; vez++) salida = yield* una;
    const leer = (ruta: string) => fs.readFileString(ruta).pipe(Effect.orElseSucceed(() => ""));
    const hechas = yield* Ref.get(peticiones);
    return {
      fallo: Result.isFailure(salida) ? salida.failure._tag : undefined,
      rutas: hechas.map((p) => p.ruta),
      agentes: hechas.map((p) => p.userAgent ?? ""),
      municipios: yield* leer(opciones.municipios),
      padron: yield* leer(opciones.padron),
      cache: yield* fs.readDirectory(opciones.cache).pipe(Effect.orElseSucceed(() => [])),
    };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("orden municipios", () => {
  it("lee del canal del IGN el producto, los derechos, la fecha y el ZIP", () => {
    assert.deepStrictEqual(
      leerCanalDelIgn(canalDePrueba()),
      Result.succeed({
        producto: "Base de Datos de Límites Jurisdiccionales de España",
        licencia: "CC BY 4.0 ign.es",
        fecha: "2026-08-10",
        zip: "https://centrodedescargas.cnig.es/CentroDescargas/documentos/atom/au/lineas_limite_gml.zip",
      }),
    );
    assert.isTrue(Result.isFailure(leerCanalDelIgn("<feed><title>Otro</title></feed>")));
  });

  it("lee la fecha de una cabecera HTTP", () => {
    assert.strictEqual(fechaDeCabecera("Thu, 11 Dec 2025 10:00:09 GMT"), "2025-12-11");
    assert.isUndefined(fechaDeCabecera("ayer"));
  });

  it.effect("descarga, comprueba licencias y fechas, y guarda los límites y el padrón", () =>
    Effect.gen(function* () {
      const { fallo, rutas, agentes, municipios, padron, cache } = yield* descargar();
      assert.isUndefined(fallo);
      // Primero el robots.txt de cada sitio; cada ZIP, después de comprobar su licencia.
      assert.deepStrictEqual(rutas, [
        "/robots.txt",
        CANAL,
        "/robots.txt",
        ZIP,
        "/robots.txt",
        PAGINA_ICGC,
        "/robots.txt",
        ZIP_ICGC,
        "/robots.txt",
        AVISO,
        CSV,
      ]);
      for (const agente of agentes) assert.match(agente, /^Celda \(generador de capas;/u);

      const limites = decodificarLimites(municipios);
      assert.strictEqual(limites.fuente.fecha, "2026-08-10");
      assert.strictEqual(limites.fuente.licencia, "CC BY 4.0");
      assert.match(limites.fuente.huella, /^sha256:[0-9a-f]{64}$/u);
      // La fuente de los límites entre los municipios de Cataluña, con lo que hay que citar.
      const [interior] = limites.fuente.interiores ?? [];
      assert.deepStrictEqual(
        { ...interior, huella: "" },
        {
          atribucion: "Institut Cartogràfic i Geològic de Catalunya",
          producto: "Divisions administratives",
          licencia: "CC BY 4.0",
          enlace: `https://www.icgc.cat${PAGINA_ICGC}`,
          fecha: "2026-01-20",
          huella: "",
          provincias: ["08", "17", "25", "43"],
        },
      );
      assert.match(interior?.huella ?? "", /^sha256:[0-9a-f]{64}$/u);
      assert.notStrictEqual(interior?.huella, limites.fuente.huella);
      // Los municipios llevan el nombre del IGN, que es el del INE, no el del ICGC.
      assert.deepStrictEqual(
        limites.territorios.map((t) => [t.codigo, t.nombre]),
        [
          ["08001", "Municipio A"],
          ["08002", "Municipio B"],
          ["34070953005", "Comunidad de prueba"],
          ["34205454001", "Territorio sin provincia"],
        ],
      );
      const leido = decodificarPadron(padron);
      assert.deepStrictEqual(leido.fuente, {
        atribucion: "INE",
        licencia: "CC BY 4.0",
        enlace: "https://www.ine.es/jaxiT3/Tabla.htm?t=29005",
        publicada: "2025-12-11",
        referencia: "2025-01-01",
      });
      assert.deepStrictEqual(cache.toSorted(), [
        "icgc-divisions-administratives-v2r2-2026-01-20-shp.zip",
        "lineas_limite_gml-2026-08-10.zip",
      ]);
    }),
  );

  it.effect("con los ZIP de la misma fecha en la caché no los vuelve a pedir", () =>
    Effect.gen(function* () {
      const { fallo, rutas } = yield* descargar({}, 2);
      assert.isUndefined(fallo);
      assert.strictEqual(rutas.filter((r) => r === ZIP).length, 1);
      assert.strictEqual(rutas.filter((r) => r === ZIP_ICGC).length, 1);
      assert.lengthOf(rutas, 11 + 7);
    }),
  );

  it.effect(
    "los límites entre los municipios de Cataluña son los del ICGC, con el contorno del IGN",
    () =>
      Effect.gen(function* () {
        // El ICGC lleva el límite entre A y B por 2,025°, recto, y Cataluña hasta 2,06°. El IGN lo
        // lleva en diagonal, y Cataluña acaba en 2,05°, donde empieza el territorio de Burgos.
        const { fallo, municipios } = yield* descargar({
          municipiosDelIcgc: [
            {
              codigo: "08001",
              nombre: "Municipi A",
              poligonos: [[rectangulo(2, 41, 2.025, 41.02)]],
            },
            {
              codigo: "08002",
              nombre: "Municipi B",
              poligonos: [[rectangulo(2.025, 41, 2.06, 41.02)]],
            },
          ],
        });
        assert.isUndefined(fallo);
        const limites = decodificarLimites(municipios);
        const [a, b, deBurgos] = limites.territorios;
        // 2,025° × 0,02° y 2,5 × 2 centésimas de grado a 41° de latitud: mitad y mitad.
        assert.closeTo(a?.areaKm2 ?? 0, b?.areaKm2 ?? 0, 0.001);
        assert.closeTo((a?.areaKm2 ?? 0) + (b?.areaKm2 ?? 0), 9.33, 0.01);
        assert.closeTo(deBurgos?.areaKm2 ?? 0, 3.73, 0.01);
      }),
  );

  it.effect(
    "si la página del ICGC ya no enlaza CC BY 4.0, para antes de pedir su ZIP y no escribe nada",
    () =>
      Effect.gen(function* () {
        const salida = yield* descargar({
          paginaIcgc: paginaDelIcgcDePrueba("<p>Tots els drets reservats</p>"),
        });
        assert.strictEqual(salida.fallo, "FuenteDeMunicipiosCambiada");
        assert.notInclude(salida.rutas, ZIP_ICGC);
        assert.strictEqual(salida.municipios, "");
        assert.strictEqual(salida.padron, "");
      }),
  );

  it.effect("respeta el robots.txt del ICGC", () =>
    Effect.gen(function* () {
      const salida = yield* descargar({
        robotsIcgc: {
          estado: 200,
          cuerpo: "User-agent: *\nDisallow: /ca/Geoinformacio-i-mapes/\n",
        },
      });
      assert.strictEqual(salida.fallo, "ProhibidoPorRobots");
      assert.notInclude(salida.rutas, PAGINA_ICGC);
      assert.strictEqual(salida.municipios, "");
    }),
  );

  it.effect(
    "si los municipios de Cataluña del ICGC no son los del IGN, falla sin escribir nada",
    () =>
      Effect.gen(function* () {
        const salida = yield* descargar({
          municipiosDelIcgc: MUNICIPIOS_DEL_ICGC_DE_PRUEBA.slice(0, 1),
        });
        assert.strictEqual(salida.fallo, "MunicipiosIlegibles");
        assert.notInclude(salida.rutas, CSV);
        assert.strictEqual(salida.municipios, "");
        assert.strictEqual(salida.padron, "");
      }),
  );

  it.effect("si el canal ya no dice CC BY 4.0, para antes de pedir el ZIP y no escribe nada", () =>
    Effect.gen(function* () {
      const salida = yield* descargar({ canal: canalDePrueba("Todos los derechos reservados") });
      assert.strictEqual(salida.fallo, "FuenteDeMunicipiosCambiada");
      assert.deepStrictEqual(salida.rutas, ["/robots.txt", CANAL]);
      assert.deepStrictEqual(salida.cache, []);
      assert.strictEqual(salida.municipios, "");
      assert.strictEqual(salida.padron, "");
    }),
  );

  it.effect("si el aviso legal del INE ya no dice CC BY 4.0, no pide el padrón", () =>
    Effect.gen(function* () {
      const salida = yield* descargar({ aviso: "<p>Todos los derechos reservados</p>" });
      assert.strictEqual(salida.fallo, "FuenteDeMunicipiosCambiada");
      assert.notInclude(salida.rutas, CSV);
      assert.strictEqual(salida.municipios, "");
    }),
  );

  it.effect("respeta el robots.txt del INE", () =>
    Effect.gen(function* () {
      const salida = yield* descargar({
        robotsIne: { estado: 200, cuerpo: "User-agent: *\nDisallow: /jaxiT3/\n" },
      });
      assert.strictEqual(salida.fallo, "ProhibidoPorRobots");
      assert.notInclude(salida.rutas, CSV);
      assert.strictEqual(salida.padron, "");
    }),
  );

  it.effect("si un municipio de los límites no está en el padrón, falla sin escribir nada", () =>
    Effect.gen(function* () {
      const sinB = CSV_DE_PRUEBA.split("\r\n")
        .filter((fila) => !fila.startsWith("08002"))
        .join("\r\n");
      const salida = yield* descargar({ csv: sinB });
      assert.strictEqual(salida.fallo, "MunicipiosIlegibles");
      assert.strictEqual(salida.municipios, "");
      assert.strictEqual(salida.padron, "");
    }),
  );
});

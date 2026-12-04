import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import {
  digitoDeControl,
  leerPaginaDelIcgc,
  municipiosDelIcgc,
  shapefileDeMunicipios,
} from "./icgc.ts";
import {
  dbfDe,
  MUNICIPIOS_DEL_ICGC_DE_PRUEBA,
  paginaDelIcgcDePrueba,
  rectangulo,
  shapefileDelIcgc,
} from "./pruebas.ts";

describe("página del producto del ICGC", () => {
  it("da el nombre del producto, la versión, la fecha, el ZIP de Shapefile y la licencia", () => {
    assert.deepStrictEqual(
      leerPaginaDelIcgc(paginaDelIcgcDePrueba()),
      Result.succeed({
        producto: "Divisions administratives",
        version: "v2r2",
        fecha: "2026-01-20",
        zip: "https://datacloud.icgc.cat/datacloud/divisions-administratives/shp/divisions-administratives-v2r2-20260120.zip",
        conCcBy4: true,
      }),
    );
  });

  it("dice si la página ya no enlaza la licencia CC BY 4.0", () => {
    const pagina = leerPaginaDelIcgc(paginaDelIcgcDePrueba("<p>Tots els drets reservats</p>"));
    assert.isFalse(Result.getOrThrow(pagina).conCcBy4);
  });

  it("falla si la página no enlaza el ZIP de Shapefile", () => {
    const sinZip = paginaDelIcgcDePrueba().replace("/shp/", "/dwg/");
    assert.isTrue(Result.isFailure(leerPaginaDelIcgc(sinZip)));
    assert.isTrue(Result.isFailure(leerPaginaDelIcgc("<html></html>")));
  });

  it("el Shapefile de municipios a 1:5.000 lleva la versión y la fecha del ZIP", () => {
    assert.strictEqual(
      shapefileDeMunicipios("https://x/shp/divisions-administratives-v2r2-20260120.zip"),
      "divisions-administratives-v2r2-municipis-5000-20260120",
    );
    assert.isUndefined(shapefileDeMunicipios("https://x/shp/otra-cosa.zip"));
  });
});

describe("dígito de control del INE", () => {
  it("es el que el ICGC escribe detrás del código de cada municipio", () => {
    // Barcelona, Abrera, L'Hospitalet de Llobregat, Llívia, Lleida, Les Piles y La Canonja.
    for (const codimuni of ["080193", "080018", "081017", "170947", "251207", "431055", "439076"]) {
      assert.strictEqual(digitoDeControl(codimuni.slice(0, 5)), Number(codimuni[5]), codimuni);
    }
  });
});

describe("municipios del Shapefile del ICGC", () => {
  it("pasa de UTM a millonésimas de grado y da el código INE sin el dígito de control", () => {
    const municipios = Result.getOrThrow(
      municipiosDelIcgc(shapefileDelIcgc(MUNICIPIOS_DEL_ICGC_DE_PRUEBA)),
    );
    assert.deepStrictEqual(
      municipios.map(({ codigo, nombre }) => [codigo, nombre]),
      [
        ["08001", "Municipi A"],
        ["08002", "Municipi B"],
      ],
    );
    // Los mismos vértices que da el GML del IGN, y en el sentido de las agujas del reloj.
    assert.deepStrictEqual(municipios[0]?.poligonos, [
      [
        [
          2_000_000, 41_000_000, 2_000_000, 41_020_000, 2_030_000, 41_020_000, 2_020_000,
          41_000_000, 2_000_000, 41_000_000,
        ],
      ],
    ]);
  });

  it("pone cada agujero en su polígono, y los ordena por código", () => {
    const municipios = Result.getOrThrow(
      municipiosDelIcgc(
        shapefileDelIcgc([
          {
            codigo: "17094",
            nombre: "Llívia",
            poligonos: [[rectangulo(1.97, 42.45, 1.99, 42.47)]],
          },
          {
            codigo: "08019",
            nombre: "Barcelona",
            poligonos: [
              [rectangulo(2.3, 41.3, 2.31, 41.31)],
              [rectangulo(2.1, 41.3, 2.2, 41.4), rectangulo(2.14, 41.34, 2.16, 41.36).toReversed()],
            ],
          },
        ]),
      ),
    );
    assert.deepStrictEqual(
      municipios.map(({ codigo, poligonos }) => [codigo, poligonos.map((p) => p.length)]),
      [
        ["08019", [2, 1]],
        ["17094", [1]],
      ],
    );
  });

  it("no guarda un polígono que se queda sin área al redondear", () => {
    const escollo = rectangulo(2.3, 41.3, 2.300_000_2, 41.300_000_2);
    const [barcelona] = Result.getOrThrow(
      municipiosDelIcgc(
        shapefileDelIcgc([
          {
            codigo: "08019",
            nombre: "Barcelona",
            poligonos: [[rectangulo(2.1, 41.3, 2.2, 41.4)], [escollo]],
          },
        ]),
      ),
    );
    assert.lengthOf(barcelona?.poligonos ?? [], 1);
  });

  const motivoDe = (ficheros: Parameters<typeof municipiosDelIcgc>[0]): string => {
    const leidos = municipiosDelIcgc(ficheros);
    return Result.isFailure(leidos) ? leidos.failure.motivo : "";
  };

  it("no da por bueno otro sistema de referencia", () => {
    const ficheros = shapefileDelIcgc(MUNICIPIOS_DEL_ICGC_DE_PRUEBA);
    for (const prj of [
      ficheros.prj.replace("Zone_31N", "Zone_30N"),
      ficheros.prj.replace('"Central_Meridian",3.0', '"Central_Meridian",-3.0'),
      ficheros.prj.replace("GRS_1980", "WGS_1984"),
      'GEOGCS["GCS_ETRS_1989"]',
    ]) {
      assert.match(
        motivoDe({ ...ficheros, prj }),
        /^el sistema de referencia no es ETRS89 UTM 31N/u,
      );
    }
  });

  it("no da por bueno un código sin su dígito de control, de fuera de Cataluña o repetido", () => {
    const [a, b] = MUNICIPIOS_DEL_ICGC_DE_PRUEBA;
    if (a === undefined || b === undefined) return;
    const ficheros = shapefileDelIcgc([a, b]);
    const conCodigos = (...codigos: ReadonlyArray<string>) => ({
      ...ficheros,
      dbf: dbfDe(
        [
          ["CODIMUNI", 6],
          ["NOMMUNI", 60],
        ],
        codigos.map((CODIMUNI, k) => ({ CODIMUNI, NOMMUNI: `Municipi ${k}` })),
      ),
    });
    assert.strictEqual(
      motivoDe(conCodigos("080019", "080023")),
      "«080019» no es un código INE con su dígito de control",
    );
    assert.strictEqual(
      motivoDe(conCodigos("08001", "080023")),
      "«08001» no es un código INE con su dígito de control",
    );
    assert.strictEqual(
      motivoDe(conCodigos("080018", "280796")),
      "28079 Municipi 1 no es de una provincia de Cataluña",
    );
    assert.strictEqual(motivoDe(conCodigos("080018", "080018")), "el código 08001 se repite");
    assert.strictEqual(motivoDe(conCodigos("080018")), "hay 2 formas y 1 filas");
  });
});

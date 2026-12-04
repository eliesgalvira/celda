import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import { dbfDe, shpDe } from "./pruebas.ts";
import { filasDelDbf, formasDelShp } from "./shapefile.ts";

describe("polígonos de un .shp", () => {
  it("lee cada forma con sus anillos y sus coordenadas tal cual, sin redondear", () => {
    const formas = formasDelShp(
      shpDe([
        [
          [
            [429_090.099_999_999_86, 4_574_939.570_000_001],
            [429_090.092_500_001_2, 4_574_938.999_299_998],
            [429_063.600_699_999_84, 4_574_951.680_500_002],
            [429_090.099_999_999_86, 4_574_939.570_000_001],
          ],
        ],
        [
          [
            [0, 0],
            [0, 10],
            [10, 10],
            [10, 0],
            [0, 0],
          ],
          [
            [2, 2],
            [4, 2],
            [4, 4],
            [2, 2],
          ],
        ],
      ]),
    );
    assert.isTrue(Result.isSuccess(formas));
    const [una = [], otra = []] = Result.getOrThrow(formas);
    assert.deepStrictEqual(
      [...(una[0] ?? [])],
      [
        429_090.099_999_999_86, 4_574_939.570_000_001, 429_090.092_500_001_2, 4_574_938.999_299_998,
        429_063.600_699_999_84, 4_574_951.680_500_002, 429_090.099_999_999_86,
        4_574_939.570_000_001,
      ],
    );
    assert.deepStrictEqual(
      otra.map((anillo) => [...anillo]),
      [
        [0, 0, 0, 10, 10, 10, 10, 0, 0, 0],
        [2, 2, 4, 2, 4, 4, 2, 2],
      ],
    );
  });

  it("lee también los polígonos con altura, que empiezan igual", () => {
    const anillo = [
      [0, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ] as const;
    assert.lengthOf(Result.getOrThrow(formasDelShp(shpDe([[anillo]], 15))), 1);
  });

  it("no da por bueno lo que no es un .shp, lo que no son polígonos ni un fichero cortado", () => {
    const anillo = [
      [0, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ] as const;
    const shp = shpDe([[anillo]]);
    const largoNegativo = shp.slice();
    new DataView(largoNegativo.buffer).setInt32(104, -4, false);
    const abierto = [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ] as const;
    for (const [malo, motivo] of [
      [new Uint8Array(200), "no empieza como un .shp"],
      [shpDe([[anillo]], 3), "la forma 1 es de tipo 3, no un polígono"],
      [shp.subarray(0, shp.length - 8), "la forma 1 está cortada"],
      [largoNegativo, "la forma 1 está cortada"],
      [shpDe([[anillo.slice(0, 3)]]), "la forma 1 no cuadra con su tamaño"],
      [shpDe([[abierto]]), "la forma 1 tiene un anillo sin cerrar"],
    ] as const) {
      const leido = formasDelShp(malo);
      assert.strictEqual(Result.isFailure(leido) ? leido.failure.motivo : "", motivo);
    }
  });
});

describe("filas de un .dbf", () => {
  const CAMPOS = [
    ["CODIMUNI", 6],
    ["NOMMUNI", 30],
  ] as const;

  it("lee cada campo como texto, en UTF-8 y sin el relleno", () => {
    const dbf = dbfDe(CAMPOS, [
      { CODIMUNI: "080193", NOMMUNI: "Barcelona" },
      { CODIMUNI: "081017", NOMMUNI: "l'Hospitalet de Llobregat" },
      { CODIMUNI: "431055", NOMMUNI: "les Piles de Gaià" },
    ]);
    assert.deepStrictEqual(Result.getOrThrow(filasDelDbf(dbf, "UTF-8")), [
      { CODIMUNI: "080193", NOMMUNI: "Barcelona" },
      { CODIMUNI: "081017", NOMMUNI: "l'Hospitalet de Llobregat" },
      { CODIMUNI: "431055", NOMMUNI: "les Piles de Gaià" },
    ]);
  });

  it("no da por bueno un fichero cortado, con una fila borrada o en otra codificación", () => {
    const dbf = dbfDe(CAMPOS, [{ CODIMUNI: "431055", NOMMUNI: "les Piles de Gaià" }]);
    const borrada = dbf.slice();
    borrada[dbf.length - 37] = 0x2a;
    const latina = dbf.slice();
    latina[dbf.length - 2] = 0xe0;
    for (const [malo, motivo] of [
      [dbf.subarray(0, dbf.length - 1), "el .dbf está cortado"],
      [borrada, "la fila 1 del .dbf está borrada"],
      [new Uint8Array(40), "los campos del .dbf no cuadran con el largo de sus filas"],
    ] as const) {
      const leido = filasDelDbf(malo, "UTF-8");
      assert.strictEqual(Result.isFailure(leido) ? leido.failure.motivo : "", motivo);
    }
    assert.isTrue(Result.isFailure(filasDelDbf(latina, "UTF-8")));
  });
});

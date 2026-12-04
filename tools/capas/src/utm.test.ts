import { assert, describe, it } from "@effect/vitest";

import { geograficasDeUtm, utmDeGeograficas } from "./utm.ts";

/** Metros en un grado de latitud, con el radio medio de la Tierra. */
const METROS_POR_GRADO = 111_195;

/** Metros entre dos puntos en grados que están a centímetros uno del otro. */
const metros = (a: readonly [number, number], b: readonly [number, number]): number =>
  Math.hypot(
    (a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180) * METROS_POR_GRADO,
    (a[1] - b[1]) * METROS_POR_GRADO,
  );

/**
 * Puntos en UTM ETRS89 del huso 31 norte (EPSG:25831) con su longitud y su latitud ETRS89
 * (EPSG:4258) según PROJ 9.8.1 (`cs2cs -f "%.13f" EPSG:25831 EPSG:4258`), que proyecta con el
 * algoritmo de Poder y Engsager, distinto del de aquí: el puerto de Barcelona, las cuatro
 * esquinas de Cataluña, el meridiano central y el borde oeste del huso en el ecuador.
 */
const DE_PROJ: ReadonlyArray<readonly [number, number, number, number]> = [
  [429_090.1, 4_574_939.57, 2.152_710_251_634_9, 41.322_812_832_055_5],
  [260_000, 4_750_000, 0.062_043_207_412_6, 42.864_898_714_593_9],
  [530_000, 4_480_000, 3.353_892_501_716, 40.470_136_221_511_2],
  [316_000, 4_521_000, 0.818_190_616_562_6, 40.819_402_588_250_2],
  [500_000, 4_600_000, 3, 41.551_664_523_452_8],
  [258_000, 4_488_000, 0.143_870_279_878_4, 40.507_438_075_715_1],
  [527_000, 4_752_000, 3.330_826_154_608_5, 42.920_143_396_368_5],
  [166_021.443_1, 0, 0.000_000_000_174_7, 0],
];

/** Una milésima de milímetro, en metros. */
const MICRA = 1e-6;

describe("de UTM ETRS89 a longitud y latitud", () => {
  it("da lo mismo que PROJ con menos de una micra de diferencia, mil veces menos que 1 mm", () => {
    for (const [x, y, longitud, latitud] of DE_PROJ) {
      assert.isBelow(metros(geograficasDeUtm(x, y, 31), [longitud, latitud]), MICRA, `${x} ${y}`);
    }
  });

  it("vale para otro huso: la Puerta del Sol, en el 30", () => {
    // `cs2cs EPSG:25830 EPSG:4258` con 440000 4474000.
    assert.isBelow(
      metros(
        geograficasDeUtm(440_000, 4_474_000, 30),
        [-3.707_199_123_387_7, 40.414_460_493_711_1],
      ),
      MICRA,
    );
  });

  it("en el meridiano central la longitud es exacta y no depende de la Y", () => {
    for (const y of [0, 1_000_000, 4_500_000, 4_750_000]) {
      assert.strictEqual(geograficasDeUtm(500_000, y, 31)[0], 3);
    }
    assert.strictEqual(geograficasDeUtm(500_000, 0, 31)[1], 0);
  });

  it("a un lado y a otro del meridiano central sale lo mismo, cambiado de lado", () => {
    const [este, latitudEste] = geograficasDeUtm(620_000, 4_600_000, 31);
    const [oeste, latitudOeste] = geograficasDeUtm(380_000, 4_600_000, 31);
    assert.closeTo(este - 3, 3 - oeste, 1e-13);
    assert.closeTo(latitudEste, latitudOeste, 1e-13);
  });
});

describe("de longitud y latitud a UTM ETRS89", () => {
  it("da lo mismo que PROJ con menos de una micra de diferencia", () => {
    // `cs2cs -f "%.6f" EPSG:4258 EPSG:25831`: la plaza de Catalunya, Vielha y el delta del Ebro.
    for (const [longitud, latitud, x, y] of [
      [2.1734, 41.3851, 430_887.564_331, 4_581_837.853_239],
      [0.66, 42.7, 308_340.808_135, 4_730_156.101_319],
      [0.5, 40.52, 288_217.680_79, 4_488_477.685_674],
    ] as const) {
      const [suX, suY] = utmDeGeograficas(longitud, latitud, 31);
      assert.isBelow(Math.hypot(suX - x, suY - y), MICRA, `${longitud} ${latitud}`);
    }
  });

  it("ida y vuelta por todo el huso y de Canarias a los Pirineos vuelve al mismo sitio", () => {
    let peor = 0;
    for (let x = 170_000; x <= 830_000; x += 30_000) {
      for (let y = 3_000_000; y <= 4_900_000; y += 50_000) {
        const [longitud, latitud] = geograficasDeUtm(x, y, 31);
        const [suX, suY] = utmDeGeograficas(longitud, latitud, 31);
        peor = Math.max(peor, Math.hypot(suX - x, suY - y));
      }
    }
    // Lo que queda es el redondeo de los números de 64 bits: nanómetros.
    assert.isBelow(peor, 1e-7);
  });
});

import { assert, describe, it } from "@effect/vitest";

import {
  alturaConTecla,
  alturaTrasToque,
  altoDuranteArrastre,
  duenoDelGesto,
  esArrastre,
  paradaTrasArrastre,
  pixelesDeAltura,
  velocidadAlSoltar,
} from "./hoja.ts";

/** Un móvil de 390 × 844 px. */
const ALTO = 844;

describe("alturas de la hoja inferior", () => {
  it("resumen deja ver el mapa, media llega a la mitad y completa deja la cabecera a la vista", () => {
    const resumen = pixelesDeAltura("resumen", ALTO);
    const media = pixelesDeAltura("media", ALTO);
    const completa = pixelesDeAltura("completa", ALTO);
    assert.isBelow(resumen, ALTO / 4);
    assert.isAbove(media, ALTO / 2);
    assert.isBelow(media, ALTO * 0.6);
    assert.strictEqual(completa, ALTO - 64);
  });

  it("en una ventana muy baja las tres alturas siguen en orden y caben", () => {
    for (const alto of [320, 400, 600, 1200]) {
      const [resumen, media, completa] = (["resumen", "media", "completa"] as const).map((a) =>
        pixelesDeAltura(a, alto),
      );
      assert.isBelow(resumen ?? 0, media ?? 0, `${alto}`);
      assert.isAtMost(media ?? 0, completa ?? 0, `${alto}`);
      assert.isAtMost(completa ?? 0, alto, `${alto}`);
    }
  });

  it("un toque en el tirador sube una altura, y desde completa vuelve al resumen", () => {
    assert.strictEqual(alturaTrasToque("resumen"), "media");
    assert.strictEqual(alturaTrasToque("media"), "completa");
    assert.strictEqual(alturaTrasToque("completa"), "resumen");
  });

  it("al soltar despacio se queda en la parada más cercana, y cerca del borde de abajo se cierra", () => {
    const soltar = (pixeles: number) =>
      paradaTrasArrastre({ pixeles, velocidad: 0, altoVentana: ALTO });
    assert.strictEqual(soltar(60), "cerrada");
    assert.strictEqual(soltar(130), "resumen");
    assert.strictEqual(soltar(200), "resumen");
    assert.strictEqual(soltar(pixelesDeAltura("media", ALTO) - 30), "media");
    assert.strictEqual(soltar(pixelesDeAltura("media", ALTO) + 60), "media");
    assert.strictEqual(soltar(ALTO - 100), "completa");
  });

  it("al soltar con impulso sigue hacia donde iba, aunque esté más cerca de la otra", () => {
    const media = pixelesDeAltura("media", ALTO);
    // Un poco por encima de la media, lanzada hacia arriba: completa.
    assert.strictEqual(
      paradaTrasArrastre({ pixeles: media + 20, velocidad: 1.2, altoVentana: ALTO }),
      "completa",
    );
    // Un poco por encima de la media, lanzada hacia abajo: media, la siguiente por debajo.
    assert.strictEqual(
      paradaTrasArrastre({ pixeles: media + 20, velocidad: -1.2, altoVentana: ALTO }),
      "media",
    );
    // Desde el resumen hacia abajo: se cierra.
    assert.strictEqual(
      paradaTrasArrastre({ pixeles: 150, velocidad: -2, altoVentana: ALTO }),
      "cerrada",
    );
    // Desde casi arriba hacia arriba: completa.
    assert.strictEqual(
      paradaTrasArrastre({ pixeles: ALTO - 50, velocidad: 2, altoVentana: ALTO }),
      "completa",
    );
  });

  it("la velocidad al soltar es la del último instante, aunque se repita la posición o el dedo se pare", () => {
    const muestras = [
      { y: 700, t: 1000 },
      { y: 740, t: 1040 },
      { y: 780, t: 1080 },
      { y: 780, t: 1082 },
    ];
    assert.isBelow(velocidadAlSoltar(muestras, 1090), -0.8);
    assert.strictEqual(velocidadAlSoltar(muestras, 1400), 0);
    assert.strictEqual(velocidadAlSoltar([], 1400), 0);
  });

  it("mientras se arrastra, la hoja sigue al dedo sin salirse de la pantalla", () => {
    const inicio = pixelesDeAltura("resumen", ALTO);
    assert.strictEqual(altoDuranteArrastre(inicio, 100, ALTO), inicio + 100);
    assert.strictEqual(altoDuranteArrastre(inicio, 5000, ALTO), ALTO - 40);
    assert.strictEqual(altoDuranteArrastre(inicio, -5000, ALTO), 0);
  });

  it("un gesto es de la hoja en el tirador, en el resumen y al tirar hacia abajo desde el principio", () => {
    const abajo = {
      dx: 0,
      dy: 40,
      enElTirador: false,
      desplazado: false,
      altura: "media",
    } as const;
    assert.strictEqual(duenoDelGesto(abajo), "hoja");
    assert.strictEqual(duenoDelGesto({ ...abajo, desplazado: true }), "contenido");
    assert.strictEqual(duenoDelGesto({ ...abajo, dy: -40 }), "contenido");
    assert.strictEqual(duenoDelGesto({ ...abajo, dy: -40, altura: "resumen" }), "hoja");
    assert.strictEqual(duenoDelGesto({ ...abajo, dx: 80 }), "contenido");
    assert.strictEqual(duenoDelGesto({ ...abajo, dy: -40, enElTirador: true }), "hoja");
  });

  it("un dedo que tiembla sobre un botón lo pulsa, y no arrastra", () => {
    assert.isFalse(esArrastre({ dx: 5, dy: 7 }));
    assert.isTrue(esArrastre({ dx: 0, dy: -12 }));
  });

  it("con el teclado, las flechas suben y bajan una altura, e Inicio y Fin van a los extremos", () => {
    assert.strictEqual(alturaConTecla("resumen", "ArrowUp"), "media");
    assert.strictEqual(alturaConTecla("completa", "ArrowUp"), "completa");
    assert.strictEqual(alturaConTecla("media", "ArrowDown"), "resumen");
    assert.strictEqual(alturaConTecla("resumen", "ArrowDown"), "resumen");
    assert.strictEqual(alturaConTecla("media", "Home"), "resumen");
    assert.strictEqual(alturaConTecla("resumen", "End"), "completa");
    assert.isUndefined(alturaConTecla("media", "a"));
  });
});

import { assert, describe, it } from "@effect/vitest";

import { areaKm2 } from "./poblacion.ts";

/** Un grado de latitud mide unos 111,2 km; uno de longitud, eso por el coseno de la latitud. */
const KM_POR_GRADO = (6_371.0088 * Math.PI) / 180;

const cuadrado = (x: number, y: number, lado: number) =>
  [
    [x, y],
    [x + lado, y],
    [x + lado, y + lado],
    [x, y + lado],
  ] as const;

describe("área de un barrio", () => {
  it("mide un cuadrado de 1 km de lado, en cualquier sentido de giro", () => {
    const lado = 1 / KM_POR_GRADO;
    const ancho = lado / Math.cos((41.39 * Math.PI) / 180);
    const anillo = [
      [2.16, 41.39],
      [2.16 + ancho, 41.39],
      [2.16 + ancho, 41.39 + lado],
      [2.16, 41.39 + lado],
    ] as const;
    assert.closeTo(areaKm2([[anillo]]), 1, 0.001);
    assert.closeTo(areaKm2([[anillo.toReversed()]]), 1, 0.001);
  });

  it("mide bien un municipio grande, con 0,6° de norte a sur, sin importar su primer vértice", () => {
    // El área exacta en la esfera de un rectángulo entre dos paralelos y dos meridianos.
    const radio = 6_371.0088;
    const [oeste, sur, lado] = [-6.6, 39.2, 0.6];
    const exacta =
      radio ** 2 *
      ((lado * Math.PI) / 180) *
      (Math.sin(((sur + lado) * Math.PI) / 180) - Math.sin((sur * Math.PI) / 180));
    const anillo = cuadrado(oeste, sur, lado);
    for (const empezando of [anillo, [...anillo.slice(2), ...anillo.slice(0, 2)]]) {
      assert.isBelow(Math.abs(areaKm2([[empezando]]) / exacta - 1), 1e-4);
    }
  });

  it("mide un anillo de 300.000 vértices, como el contorno de la península a 2 m", () => {
    // Un círculo de 0,5° de radio en el ecuador, donde un grado mide lo mismo en las dos
    // direcciones.
    const cuantos = 300_000;
    const circulo = Array.from({ length: cuantos }, (_, k) => {
      const angulo = (2 * Math.PI * k) / cuantos;
      return [0.5 * Math.cos(angulo), 0.5 * Math.sin(angulo)] as const;
    });
    const esperada = Math.PI * (0.5 * KM_POR_GRADO) ** 2;
    assert.isBelow(Math.abs(areaKm2([[circulo]]) / esperada - 1), 1e-4);
  });

  it("resta los agujeros y suma los polígonos sueltos", () => {
    const grande = areaKm2([[cuadrado(2.1, 41.3, 0.01)]]);
    const conAgujero = areaKm2([[cuadrado(2.1, 41.3, 0.01), cuadrado(2.102, 41.302, 0.005)]]);
    assert.closeTo(conAgujero, grande * 0.75, grande * 0.002);
    const dos = areaKm2([[cuadrado(2.1, 41.3, 0.01)], [cuadrado(2.2, 41.3, 0.01)]]);
    assert.closeTo(dos, grande * 2, grande * 0.002);
  });
});

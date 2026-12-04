/**
 * De coordenadas UTM en ETRS89 a longitud y latitud en ETRS89, y al revés. El ICGC publica sus
 * límites en UTM del huso 31 norte (EPSG:25831) y Celda trabaja en grados (EPSG:4258), sobre el
 * mismo elipsoide: no hay cambio de datum, solo deshacer la proyección.
 *
 * Es la proyección transversa de Mercator con las series de Krüger en el tercer aplanamiento `n`,
 * hasta `n⁴`, como las da Karney («Transverse Mercator with an accuracy of a few nanometers»,
 * 2011, ecuaciones 35 y 36). Lo que se deja fuera, de `n⁵` en adelante, es menos de una micra en
 * todo el huso. La latitud sale de la latitud conforme con el método de Newton, sin serie.
 */

/** Semieje mayor del elipsoide GRS80, en metros. */
const SEMIEJE_MAYOR = 6_378_137;

/** Aplanamiento del elipsoide GRS80. */
const APLANAMIENTO = 1 / 298.257_222_101;

/** Factor de escala en el meridiano central de un huso UTM. */
const ESCALA = 0.9996;

/** Lo que se suma a la coordenada X para que no haya negativas, en metros. */
const FALSO_ESTE = 500_000;

/** Tercer aplanamiento. */
const N = APLANAMIENTO / (2 - APLANAMIENTO);

/** Primera excentricidad. */
const EXCENTRICIDAD = Math.sqrt(APLANAMIENTO * (2 - APLANAMIENTO));

/** Radio de la esfera con el mismo meridiano que el elipsoide, ya con la escala del huso. */
const RADIO = ((ESCALA * SEMIEJE_MAYOR) / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);

/** Coeficientes de la serie que va de la esfera conforme al plano (Karney, ecuación 35). */
const ALFA = [
  N / 2 - (2 * N ** 2) / 3 + (5 * N ** 3) / 16 + (41 * N ** 4) / 180,
  (13 * N ** 2) / 48 - (3 * N ** 3) / 5 + (557 * N ** 4) / 1440,
  (61 * N ** 3) / 240 - (103 * N ** 4) / 140,
  (49_561 * N ** 4) / 161_280,
] as const;

/** Coeficientes de la serie que va del plano a la esfera conforme (Karney, ecuación 36). */
const BETA = [
  N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96 - N ** 4 / 360,
  N ** 2 / 48 + N ** 3 / 15 - (437 * N ** 4) / 1440,
  (17 * N ** 3) / 480 - (37 * N ** 4) / 840,
  (4397 * N ** 4) / 161_280,
] as const;

const GRADOS = 180 / Math.PI;

/** El meridiano central de un huso UTM, en grados: el 31 es el de 3° este. */
const meridianoCentral = (huso: number): number => huso * 6 - 183;

/**
 * La tangente de la latitud conforme a partir de la tangente de la latitud geodésica (Karney,
 * ecuaciones 7 a 9).
 */
const tangenteConforme = (tangente: number): number => {
  const sigma = Math.sinh(
    EXCENTRICIDAD * Math.atanh((EXCENTRICIDAD * tangente) / Math.hypot(1, tangente)),
  );
  return tangente * Math.hypot(1, sigma) - sigma * Math.hypot(1, tangente);
};

/** Cuántas vueltas da como mucho el método de Newton; le bastan dos o tres. */
const VUELTAS = 8;

/** La tangente de la latitud geodésica a partir de la de la latitud conforme, por Newton. */
const tangenteGeodesica = (conforme: number): number => {
  let tangente = conforme;
  for (let vuelta = 0; vuelta < VUELTAS; vuelta++) {
    const diferencia = conforme - tangenteConforme(tangente);
    const paso =
      (diferencia * (1 + (1 - EXCENTRICIDAD ** 2) * tangente ** 2)) /
      ((1 - EXCENTRICIDAD ** 2) * Math.hypot(1, tangente) * Math.hypot(1, conforme - diferencia));
    tangente += paso;
    if (Math.abs(paso) < 1e-15 * Math.max(1, Math.abs(tangente))) break;
  }
  return tangente;
};

/**
 * La longitud y la latitud ETRS89, en grados, de un punto en UTM ETRS89 del hemisferio norte: su
 * X y su Y en metros y su huso. Dentro del huso se aparta del punto exacto menos de una micra.
 */
export const geograficasDeUtm = (x: number, y: number, huso: number): readonly [number, number] => {
  const xi = y / RADIO;
  const eta = (x - FALSO_ESTE) / RADIO;
  let xiConforme = xi;
  let etaConforme = eta;
  for (const [j, beta] of BETA.entries()) {
    const doble = 2 * (j + 1);
    xiConforme -= beta * Math.sin(doble * xi) * Math.cosh(doble * eta);
    etaConforme -= beta * Math.cos(doble * xi) * Math.sinh(doble * eta);
  }
  const conforme = Math.sin(xiConforme) / Math.hypot(Math.sinh(etaConforme), Math.cos(xiConforme));
  return [
    meridianoCentral(huso) + Math.atan2(Math.sinh(etaConforme), Math.cos(xiConforme)) * GRADOS,
    Math.atan(tangenteGeodesica(conforme)) * GRADOS,
  ];
};

/**
 * La X y la Y, en metros, en UTM ETRS89 del huso que se pida, de un punto del hemisferio norte
 * dado por su longitud y su latitud ETRS89 en grados. Es la inversa de `geograficasDeUtm`.
 */
export const utmDeGeograficas = (
  longitud: number,
  latitud: number,
  huso: number,
): readonly [number, number] => {
  const lambda = (longitud - meridianoCentral(huso)) / GRADOS;
  const conforme = tangenteConforme(Math.tan(latitud / GRADOS));
  const xiConforme = Math.atan2(conforme, Math.cos(lambda));
  const etaConforme = Math.asinh(Math.sin(lambda) / Math.hypot(conforme, Math.cos(lambda)));
  let xi = xiConforme;
  let eta = etaConforme;
  for (const [j, alfa] of ALFA.entries()) {
    const doble = 2 * (j + 1);
    xi += alfa * Math.sin(doble * xiConforme) * Math.cosh(doble * etaConforme);
    eta += alfa * Math.cos(doble * xiConforme) * Math.sinh(doble * etaConforme);
  }
  return [FALSO_ESTE + RADIO * eta, RADIO * xi];
};

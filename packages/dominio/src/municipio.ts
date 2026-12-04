import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { Coordenada, distanciaMetros } from "./area.ts";
import type { Anillo, Poligono } from "./barrio.ts";
import { aPlano } from "./plano.ts";
import { cortaElLado } from "./poligono.ts";
import { FuenteDePoblacion } from "./poblacion.ts";

/**
 * Municipios y provincias de España (ADR 0017). Los límites salen de la Base de Datos de Límites
 * Jurisdiccionales del IGN, salvo los que separan dos municipios de Cataluña, que salen de la base
 * municipal del ICGC, y los habitantes, del padrón del INE; los descarga a mano la orden
 * `municipios` de `tools/capas`, que los guarda simplificados en el repositorio. La capital de
 * cada municipio sale del Nomenclátor Geográfico Básico de España del IGN, con la orden
 * `capitales`. El publicador pone a cada emplazamiento su municipio y su provincia con
 * `municipioDelPunto`, y a cada municipio su punto en el mapa con `puntoDeMunicipio`.
 */

/**
 * De dónde salen los límites entre los municipios de unas provincias cuando no son los del IGN,
 * con lo que hay que citar: en las de Cataluña, la base municipal del ICGC (ADR 0017).
 */
export const FuenteDeLimitesInteriores = Schema.Struct({
  atribucion: Schema.String,
  /** Nombre del producto tal como lo da quien lo publica. */
  producto: Schema.String,
  licencia: Schema.String,
  /** La página del producto, que enlaza la descarga y dice la licencia. */
  enlace: Schema.String,
  /** Fecha de los datos, `AAAA-MM-DD`. */
  fecha: Schema.String,
  /** SHA-256 del fichero descargado del que salen. */
  huella: Schema.String,
  /** Códigos INE de las provincias cuyos límites entre municipios salen de aquí. */
  provincias: Schema.Array(Schema.String),
});
export type FuenteDeLimitesInteriores = typeof FuenteDeLimitesInteriores.Type;

/** De dónde salen los límites: lo que hay que citar en una obra derivada del IGN. */
export const FuenteDeMunicipios = Schema.Struct({
  atribucion: Schema.String,
  /** Nombre del producto tal como lo da el canal de descarga del IGN. */
  producto: Schema.String,
  licencia: Schema.String,
  /** Canal ATOM del conjunto. */
  enlace: Schema.String,
  /** Fecha de los datos según el canal, `AAAA-MM-DD`. */
  fecha: Schema.String,
  /** SHA-256 del fichero descargado del que salen, para saber si dos descargas son la misma. */
  huella: Schema.String,
  /**
   * Las fuentes de los límites entre municipios que no son del IGN, cada una con sus provincias.
   * El contorno de esas provincias sigue siendo del IGN. Falta en lo publicado antes del
   * 04/12/2026, cuando todos los límites eran del IGN.
   */
  interiores: Schema.optionalKey(Schema.Array(FuenteDeLimitesInteriores)),
});
export type FuenteDeMunicipios = typeof FuenteDeMunicipios.Type;

/**
 * La fuente de los límites entre los municipios de una provincia, si no es el IGN: hay que
 * citarla, además del IGN, en lo que diga el municipio de un sitio de esa provincia.
 */
export const fuenteDeLosInteriores = (
  fuente: FuenteDeMunicipios,
  provincia: string | undefined,
): FuenteDeLimitesInteriores | undefined =>
  provincia === undefined
    ? undefined
    : fuente.interiores?.find((interior) => interior.provincias.includes(provincia));

/** Una provincia: su código INE de dos cifras, su nombre en el IGN y dónde va su etiqueta. */
export const Provincia = Schema.Struct({
  codigo: Schema.String,
  nombre: Schema.String,
  etiqueta: Coordenada,
});
export type Provincia = typeof Provincia.Type;

/**
 * Qué es cada recinto del IGN: un municipio, un territorio compartido por varios municipios sin
 * ser de ninguno (Bardenas Reales, las «Comunidad de…» de Burgos) o un territorio sin provincia
 * (Gibraltar, las plazas de soberanía).
 */
export const TipoDeTerritorio = Schema.Literals(["municipio", "compartido", "sin-provincia"]);
export type TipoDeTerritorio = typeof TipoDeTerritorio.Type;

/**
 * Un recinto del IGN. Su límite no lleva coordenadas, sino los arcos de `LimitesDeMunicipios`
 * que lo forman: el lado que comparten dos vecinos es un solo arco, así que simplificarlo no abre
 * huecos ni solapes entre ellos.
 */
export const Territorio = Schema.Struct({
  /**
   * Código INE de cinco cifras si es un municipio («08019»). Si no, el código nacional de once
   * cifras del IGN, que no se confunde con ninguno del INE.
   */
  codigo: Schema.String,
  tipo: TipoDeTerritorio,
  nombre: Schema.String,
  /** Código INE de la provincia, o `null` en un territorio sin provincia. */
  provincia: Schema.NullOr(Schema.String),
  /** Un punto dentro del recinto, cerca de su centro. */
  etiqueta: Coordenada,
  /** Área en km², calculada con el límite sin simplificar. */
  areaKm2: Schema.Finite,
  /**
   * Polígonos, cada uno con su anillo exterior y sus agujeros. Un anillo es una lista de arcos:
   * `i` recorre el arco `i` tal cual y `~i` (`-i - 1`), al revés.
   */
  poligonos: Schema.Array(Schema.Array(Schema.Array(Schema.Int))),
});
export type Territorio = typeof Territorio.Type;

/**
 * Un arco escrito como texto: enteros en base diez separados por un espacio. Así van los de toda
 * España en `municipios.json`: son tres millones de números, y como listas, importar el fichero
 * costaba a las pruebas y a los empaquetadores un literal por número, más de 2 GB de memoria.
 */
const TextoDeArco = Schema.String.pipe(Schema.check(Schema.isPattern(/^(?:-?\d+(?: -?\d+)*)?$/u)));

/** Los números de un `TextoDeArco`, sin crear una cadena por número. */
const numerosDe = (texto: string): Int32Array<ArrayBuffer> => {
  if (texto === "") return new Int32Array(0);
  let cuantos = 1;
  for (let k = 0; k < texto.length; k++) if (texto.charCodeAt(k) === 32) cuantos += 1;
  const numeros = new Int32Array(cuantos);
  let n = 0;
  let valor = 0;
  let negativo = false;
  for (let k = 0; k <= texto.length; k++) {
    const letra = k < texto.length ? texto.charCodeAt(k) : 32;
    if (letra === 32) {
      numeros[n] = negativo ? -valor : valor;
      n += 1;
      valor = 0;
      negativo = false;
    } else if (letra === 45) {
      negativo = true;
    } else {
      valor = valor * 10 + (letra - 48);
    }
  }
  return numeros;
};

const ArcoEnTexto = TextoDeArco.pipe(
  Schema.decodeTo(
    Schema.Array(Schema.Int),
    SchemaTransformation.transform({
      decode: (texto: string): ReadonlyArray<number> => [...numerosDe(texto)],
      encode: (arco: ReadonlyArray<number>): string => arco.join(" "),
    }),
  ),
);

/** Un arco, como lista de números o como texto: los dos se leen igual. */
const Arco = Schema.Union([Schema.Array(Schema.Int), ArcoEnTexto]);

/**
 * Un arco escrito como texto y leído a enteros de 32 bits, que ocupan la mitad que una lista y no
 * cuentan en el montón de V8.
 */
const ArcoCompacto = TextoDeArco.pipe(
  Schema.decodeTo(
    Schema.instanceOf(Int32Array),
    SchemaTransformation.transform({
      decode: numerosDe,
      encode: (arco: Int32Array<ArrayBuffer>): string => arco.join(" "),
    }),
  ),
);

/** Los límites de todos los recintos de España, simplificados y con su fuente. */
export const LimitesDeMunicipios = Schema.Struct({
  fuente: FuenteDeMunicipios,
  /** Tolerancia de la simplificación, en metros. */
  toleranciaMetros: Schema.Finite,
  /** Cuántas unidades de los arcos hay en un grado. */
  unidadesPorGrado: Schema.Int,
  provincias: Schema.Array(Provincia),
  /** Ordenados por código. Si dos se solapan, gana el primero. */
  territorios: Schema.Array(Territorio),
  /**
   * Los arcos, cada uno como `[x0, y0, dx1, dy1, …]`: el primer vértice y la diferencia de cada
   * uno con el anterior, en enteros de `1 / unidadesPorGrado` grados, longitud antes que latitud.
   */
  arcos: Schema.Array(Arco),
});
export type LimitesDeMunicipios = typeof LimitesDeMunicipios.Type;

/**
 * Los límites de toda España tal como los lee la publicación de `municipios.json`, con los arcos
 * compactos. Solo sirven para `indexarMunicipios`: la ingesta nocturna corre con el montón de V8
 * limitado a 512 MB, y los arcos como listas de números ocupaban decenas de megas de él.
 */
export const LimitesCompactos = Schema.Struct({
  ...LimitesDeMunicipios.fields,
  arcos: Schema.Array(ArcoCompacto),
});
export type LimitesCompactos = typeof LimitesCompactos.Type;

/** Lo que `indexarMunicipios` usa de unos límites: de cada arco, sus números y cuántos son. */
export interface LimitesParaIndexar extends Omit<LimitesDeMunicipios, "arcos"> {
  readonly arcos: ReadonlyArray<ArrayLike<number>>;
}

/** De dónde salen las capitales: lo que hay que citar en una obra derivada del IGN. */
export const FuenteDeCapitales = Schema.Struct({
  atribucion: Schema.String,
  /** Nombre del producto tal como lo da el servicio del IGN. */
  producto: Schema.String,
  licencia: Schema.String,
  /** Las capacidades del servicio WFS, que dicen la licencia. */
  enlace: Schema.String,
  /** El último cambio de alguna capital según el servicio, `AAAA-MM-DD`. */
  fecha: Schema.String,
});
export type FuenteDeCapitales = typeof FuenteDeCapitales.Type;

/**
 * La capital de cada municipio: el punto oficial de su núcleo principal en el Nomenclátor
 * Geográfico Básico de España del IGN, con el nombre del núcleo. La descarga a mano la orden
 * `capitales` de `tools/capas`.
 */
export const CapitalesDeMunicipios = Schema.Struct({
  fuente: FuenteDeCapitales,
  /** Por código INE, ordenadas, una por municipio. */
  capitales: Schema.Array(
    Schema.Struct({ codigo: Schema.String, nombre: Schema.String, posicion: Coordenada }),
  ),
});
export type CapitalesDeMunicipios = typeof CapitalesDeMunicipios.Type;

/** Los habitantes de cada municipio en el padrón, con la fuente que hay que citar. */
export const PadronDeMunicipios = Schema.Struct({
  fuente: FuenteDePoblacion,
  /** Por código INE, ordenados. */
  municipios: Schema.Array(Schema.Struct({ codigo: Schema.String, habitantes: Schema.Int })),
});
export type PadronDeMunicipios = typeof PadronDeMunicipios.Type;

const Nombrado = Schema.Struct({ codigo: Schema.String, nombre: Schema.String });

/**
 * El municipio y la provincia de un emplazamiento, tal como los cuenta su ficha. En el lote de
 * fichas la fuente va una sola vez, en `fuenteDeLugares`, y `leerLoteDeProvincia` la copia en
 * cada ficha.
 */
export const Lugar = Schema.Struct({
  /** `null` en un territorio compartido, fuera de España o en el mar lejos de la costa. */
  municipio: Schema.NullOr(Nombrado),
  /** `null` fuera de España, en el mar lejos de la costa o en un territorio sin provincia. */
  provincia: Schema.NullOr(Nombrado),
  fuente: Schema.optionalKey(FuenteDeMunicipios),
});
export type Lugar = typeof Lugar.Type;

/**
 * Hasta dónde se busca el municipio de un punto que no cae en ninguno. La costa de los límites
 * deja en el mar emplazamientos que están en un muelle o en un espigón: en el listado de
 * Barcelona del 28/09/2026, dos del puerto, también con los límites a 2 m.
 */
export const DISTANCIA_A_LA_COSTA_METROS = 200;

/** Lado de las celdas de la rejilla del índice, en grados. */
const LADO_CELDA = 0.1;

/** Metros en un grado de latitud, con el radio medio de la Tierra. */
const METROS_POR_GRADO = 111_195;

const claveDeCelda = (columna: number, fila: number): number => (columna + 4000) * 8000 + fila;

/**
 * Los límites listos para preguntar en qué municipio cae un punto: una rejilla de celdas de
 * 0,1° con los recintos que llegan a cada una. Si un punto cae en un recinto se mira arco a
 * arco, sin reconstruir sus anillos, y los vértices de un arco solo se leen cuando el punto cae
 * en su caja: el índice de toda España ocupa poco aunque se use con decenas de miles de puntos.
 */
export interface IndiceDeMunicipios {
  readonly fuente: FuenteDeMunicipios;
  readonly provincias: ReadonlyMap<string, Provincia>;
  readonly territorios: ReadonlyArray<Territorio>;
  /** Oeste, sur, este y norte de cada recinto, en grados. */
  readonly cajas: Float64Array;
  /** Por celda, los recintos cuya caja, con el margen de la costa, llega a ella. */
  readonly rejilla: ReadonlyMap<number, ReadonlyArray<number>>;
  /**
   * Los polígonos de un recinto, en grados, para dibujarlo o recorrer su borde. Se reconstruyen
   * la primera vez que se piden y se guardan.
   */
  readonly poligonosDe: (territorio: number) => ReadonlyArray<Poligono>;
  /**
   * Si el punto cae en el recinto: en el anillo exterior de alguno de sus polígonos y fuera de
   * sus agujeros, con la regla de bordes de `dentroDelPoligono`.
   */
  readonly contiene: (territorio: number, punto: Coordenada) => boolean;
  /**
   * Los metros de un punto al borde del recinto, si no pasan de `tope`. Si pasan, lo que da es
   * mayor que `tope`, pero puede no ser la distancia: los arcos lejanos no se recorren.
   */
  readonly metrosAlBorde: (territorio: number, punto: Coordenada, tope: number) => number;
  /**
   * Pasa a `visitar` cada vértice del anillo exterior de cada polígono del recinto, sin
   * reconstruir los anillos. Los vértices donde se juntan dos arcos llegan dos veces.
   */
  readonly recorrerExterior: (
    territorio: number,
    visitar: (longitud: number, latitud: number) => void,
  ) => void;
}

/** Cuántos números se guardan de cada arco: su caja y la latitud de sus dos extremos. */
const POR_ARCO = 6;

/**
 * La caja de cada arco, oeste, sur, este y norte, y la latitud de su primer vértice y del último,
 * en grados y sin reconstruir sus vértices: `POR_ARCO` números seguidos por arco.
 */
const cajasDeLosArcos = (
  arcos: ReadonlyArray<ArrayLike<number>>,
  porGrado: number,
): Float64Array => {
  const cajas = new Float64Array(arcos.length * POR_ARCO);
  for (const [i, arco] of arcos.entries()) {
    let x = 0;
    let y = 0;
    let oeste = Infinity;
    let sur = Infinity;
    let este = -Infinity;
    let norte = -Infinity;
    for (let k = 0; k + 1 < arco.length; k += 2) {
      x += arco[k] ?? 0;
      y += arco[k + 1] ?? 0;
      oeste = Math.min(oeste, x);
      este = Math.max(este, x);
      sur = Math.min(sur, y);
      norte = Math.max(norte, y);
    }
    cajas.set(
      [
        oeste / porGrado,
        sur / porGrado,
        este / porGrado,
        norte / porGrado,
        (arco[1] ?? 0) / porGrado,
        y / porGrado,
      ],
      i * POR_ARCO,
    );
  }
  return cajas;
};

/** Los vértices de un arco en grados, seguidos: `[x0, y0, x1, y1, …]`. */
const gradosDelArco = (arco: ArrayLike<number>, porGrado: number): Float64Array => {
  const grados = new Float64Array(arco.length);
  let x = 0;
  let y = 0;
  for (let k = 0; k + 1 < arco.length; k += 2) {
    x += arco[k] ?? 0;
    y += arco[k + 1] ?? 0;
    grados[k] = x / porGrado;
    grados[k + 1] = y / porGrado;
  }
  return grados;
};

const verticesDelArco = (arco: ArrayLike<number>, porGrado: number): Anillo => {
  const vertices: Array<readonly [number, number]> = [];
  let x = 0;
  let y = 0;
  for (let k = 0; k + 1 < arco.length; k += 2) {
    x += arco[k] ?? 0;
    y += arco[k + 1] ?? 0;
    vertices.push([x / porGrado, y / porGrado]);
  }
  return vertices;
};

/** El arco al que se refiere `referencia`: `i` o `~i`. */
export const arcoDe = (referencia: number): number => (referencia >= 0 ? referencia : ~referencia);

/** Un anillo a partir de sus arcos: cada arco empieza donde acaba el anterior. */
export const anilloDeArcos = (
  referencias: ReadonlyArray<number>,
  verticesDe: (arco: number) => Anillo,
): Anillo => {
  const anillo: Array<Anillo[number]> = [];
  for (const referencia of referencias) {
    const vertices = verticesDe(arcoDe(referencia));
    const ordenados = referencia >= 0 ? vertices : vertices.toReversed();
    for (let k = anillo.length === 0 ? 0 : 1; k < ordenados.length; k++) {
      const vertice = ordenados[k];
      if (vertice !== undefined) anillo.push(vertice);
    }
  }
  return anillo;
};

/**
 * Prepara los límites para `municipioDelPunto`. Recorre los arcos una vez para sacar la caja de
 * cada arco y de cada recinto; los vértices se leen después, arco a arco, cuando hacen falta.
 */
export const indexarMunicipios = (limites: LimitesParaIndexar): IndiceDeMunicipios => {
  const porGrado = limites.unidadesPorGrado;
  const deArcos = cajasDeLosArcos(limites.arcos, porGrado);
  const cajas = new Float64Array(limites.territorios.length * 4);
  const rejilla = new Map<number, Array<number>>();
  for (const [i, territorio] of limites.territorios.entries()) {
    let [oeste, sur, este, norte] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const poligono of territorio.poligonos) {
      for (const referencia of poligono[0] ?? []) {
        const k = arcoDe(referencia) * POR_ARCO;
        oeste = Math.min(oeste, deArcos[k] ?? Infinity);
        sur = Math.min(sur, deArcos[k + 1] ?? Infinity);
        este = Math.max(este, deArcos[k + 2] ?? -Infinity);
        norte = Math.max(norte, deArcos[k + 3] ?? -Infinity);
      }
    }
    cajas.set([oeste, sur, este, norte], i * 4);
    if (!Number.isFinite(oeste)) continue;
    const margenLatitud = DISTANCIA_A_LA_COSTA_METROS / METROS_POR_GRADO;
    const coseno = Math.cos((Math.max(Math.abs(sur), Math.abs(norte)) * Math.PI) / 180);
    const margenLongitud = margenLatitud / Math.max(coseno, 0.01);
    const desdeColumna = Math.floor((oeste - margenLongitud) / LADO_CELDA);
    const hastaColumna = Math.floor((este + margenLongitud) / LADO_CELDA);
    const desdeFila = Math.floor((sur - margenLatitud) / LADO_CELDA);
    const hastaFila = Math.floor((norte + margenLatitud) / LADO_CELDA);
    for (let columna = desdeColumna; columna <= hastaColumna; columna++) {
      for (let fila = desdeFila; fila <= hastaFila; fila++) {
        const clave = claveDeCelda(columna, fila);
        const lista = rejilla.get(clave);
        if (lista === undefined) rejilla.set(clave, [i]);
        else lista.push(i);
      }
    }
  }

  const arcosLeidos = new Map<number, Anillo>();
  const verticesDe = (arco: number): Anillo => {
    let vertices = arcosLeidos.get(arco);
    if (vertices === undefined) {
      vertices = verticesDelArco(limites.arcos[arco] ?? [], porGrado);
      arcosLeidos.set(arco, vertices);
    }
    return vertices;
  };
  const poligonosLeidos = new Map<number, ReadonlyArray<Poligono>>();
  const poligonosDe = (territorio: number): ReadonlyArray<Poligono> => {
    let poligonos = poligonosLeidos.get(territorio);
    if (poligonos === undefined) {
      poligonos = (limites.territorios[territorio]?.poligonos ?? []).map((anillos) =>
        anillos.map((referencias) => anilloDeArcos(referencias, verticesDe)),
      );
      poligonosLeidos.set(territorio, poligonos);
    }
    return poligonos;
  };

  const gradosLeidos = new Map<number, Float64Array>();
  const gradosDe = (arco: number): Float64Array => {
    let grados = gradosLeidos.get(arco);
    if (grados === undefined) {
      grados = gradosDelArco(limites.arcos[arco] ?? [], porGrado);
      gradosLeidos.set(arco, grados);
    }
    return grados;
  };
  /**
   * Si un rayo hacia el este desde el punto corta el anillo un número impar de veces. Los lados
   * del anillo son los de sus arcos, y cortar un lado no depende del sentido en que se recorra,
   * así que se cuenta arco a arco: dos recintos vecinos cuentan lo mismo en el arco que comparten.
   */
  const enElAnillo = (referencias: ReadonlyArray<number>, x: number, y: number): boolean => {
    let dentro = false;
    for (const referencia of referencias) {
      const arco = arcoDe(referencia);
      const k = arco * POR_ARCO;
      // Ningún lado pasa por la latitud del punto, o todos quedan al oeste: no corta ninguno.
      if ((deArcos[k + 1] ?? 0) > y || (deArcos[k + 3] ?? 0) <= y || (deArcos[k + 2] ?? 0) < x) {
        continue;
      }
      if ((deArcos[k] ?? 0) > x) {
        // Todo el arco queda al este: el rayo corta cada lado que pasa por su latitud, y son
        // impares si los dos extremos del arco quedan uno a cada lado de ella.
        if ((deArcos[k + 4] ?? 0) > y !== (deArcos[k + 5] ?? 0) > y) dentro = !dentro;
        continue;
      }
      const v = gradosDe(arco);
      for (let n = 2; n + 1 < v.length; n += 2) {
        if (cortaElLado(x, y, v[n] ?? 0, v[n + 1] ?? 0, v[n - 2] ?? 0, v[n - 1] ?? 0)) {
          dentro = !dentro;
        }
      }
    }
    return dentro;
  };
  const contiene = (territorio: number, { longitud, latitud }: Coordenada): boolean => {
    for (const [exterior, ...agujeros] of limites.territorios[territorio]?.poligonos ?? []) {
      if (
        exterior !== undefined &&
        enElAnillo(exterior, longitud, latitud) &&
        !agujeros.some((agujero) => enElAnillo(agujero, longitud, latitud))
      ) {
        return true;
      }
    }
    return false;
  };

  const metrosAlBorde = (territorio: number, punto: Coordenada, tope: number): number => {
    let minima = Infinity;
    for (const referencia of (limites.territorios[territorio]?.poligonos ?? []).flat(2)) {
      const arco = arcoDe(referencia);
      const k = arco * POR_ARCO;
      // Lo más cerca que puede quedar el arco: el punto de su caja más cercano.
      const deLaCaja = aPlano(punto, {
        longitud: Math.max(deArcos[k] ?? 0, Math.min(deArcos[k + 2] ?? 0, punto.longitud)),
        latitud: Math.max(deArcos[k + 1] ?? 0, Math.min(deArcos[k + 3] ?? 0, punto.latitud)),
      });
      if (Math.hypot(deLaCaja.este, deLaCaja.norte) > tope) continue;
      const v = gradosDe(arco);
      for (let n = 2; n + 1 < v.length; n += 2) {
        const a = aPlano(punto, { longitud: v[n] ?? 0, latitud: v[n + 1] ?? 0 });
        const b = aPlano(punto, { longitud: v[n - 2] ?? 0, latitud: v[n - 1] ?? 0 });
        const dx = b.este - a.este;
        const dy = b.norte - a.norte;
        const largo = dx * dx + dy * dy;
        const t = largo === 0 ? 0 : Math.max(0, Math.min(1, -(a.este * dx + a.norte * dy) / largo));
        minima = Math.min(minima, Math.hypot(a.este + t * dx, a.norte + t * dy));
      }
    }
    return minima;
  };

  const recorrerExterior: IndiceDeMunicipios["recorrerExterior"] = (territorio, visitar) => {
    for (const [exterior = []] of limites.territorios[territorio]?.poligonos ?? []) {
      for (const referencia of exterior) {
        const v = gradosDe(arcoDe(referencia));
        for (let n = 0; n + 1 < v.length; n += 2) visitar(v[n] ?? 0, v[n + 1] ?? 0);
      }
    }
  };

  return {
    fuente: limites.fuente,
    provincias: new Map(limites.provincias.map((p) => [p.codigo, p])),
    territorios: limites.territorios,
    cajas,
    rejilla,
    poligonosDe,
    contiene,
    metrosAlBorde,
    recorrerExterior,
  };
};

/** Dónde cae un emplazamiento: su municipio y su provincia. */
export interface Asignacion {
  /**
   * El municipio, o `undefined` en un territorio compartido, en uno sin provincia, fuera de
   * España o en el mar a más de `DISTANCIA_A_LA_COSTA_METROS` de la costa.
   */
  readonly municipio: Territorio | undefined;
  /** La provincia del municipio, o la del territorio compartido en que cae. */
  readonly provincia: Provincia | undefined;
}

const SIN_ASIGNAR: Asignacion = { municipio: undefined, provincia: undefined };

const asignacionDe = (indice: IndiceDeMunicipios, territorio: number): Asignacion => {
  const encontrado = indice.territorios[territorio];
  if (encontrado === undefined || encontrado.provincia === null) return SIN_ASIGNAR;
  return {
    municipio: encontrado.tipo === "municipio" ? encontrado : undefined,
    provincia: indice.provincias.get(encontrado.provincia),
  };
};

const enLaCaja = (indice: IndiceDeMunicipios, territorio: number, punto: Coordenada): boolean => {
  const k = territorio * 4;
  return (
    punto.longitud >= (indice.cajas[k] ?? Infinity) &&
    punto.latitud >= (indice.cajas[k + 1] ?? Infinity) &&
    punto.longitud <= (indice.cajas[k + 2] ?? -Infinity) &&
    punto.latitud <= (indice.cajas[k + 3] ?? -Infinity)
  );
};

/**
 * El municipio y la provincia en que cae un punto, por punto en polígono con la misma regla de
 * bordes que los barrios: un punto sobre el límite entre dos municipios cae en uno solo. Si no
 * cae en ningún recinto, va al más cercano a `DISTANCIA_A_LA_COSTA_METROS` o menos; si empatan,
 * al primero. En un territorio compartido no tiene municipio, pero sí la provincia del
 * territorio. En un territorio sin provincia no tiene ninguna de las dos cosas.
 */
export const municipioDelPunto = (punto: Coordenada, indice: IndiceDeMunicipios): Asignacion => {
  const candidatos =
    indice.rejilla.get(
      claveDeCelda(Math.floor(punto.longitud / LADO_CELDA), Math.floor(punto.latitud / LADO_CELDA)),
    ) ?? [];
  for (const territorio of candidatos) {
    if (enLaCaja(indice, territorio, punto) && indice.contiene(territorio, punto)) {
      return asignacionDe(indice, territorio);
    }
  }
  let cercano: number | undefined;
  let distancia = DISTANCIA_A_LA_COSTA_METROS;
  for (const territorio of candidatos) {
    const metros = indice.metrosAlBorde(territorio, punto, DISTANCIA_A_LA_COSTA_METROS);
    if (metros < distancia || (metros === distancia && cercano === undefined)) {
      cercano = territorio;
      distancia = metros;
    }
  }
  return cercano === undefined ? SIN_ASIGNAR : asignacionDe(indice, cercano);
};

/** El lugar que cuenta la ficha de un emplazamiento en `posicion`, sin la fuente. */
export const lugarDelPunto = (posicion: Coordenada, indice: IndiceDeMunicipios): Lugar => {
  const { municipio, provincia } = municipioDelPunto(posicion, indice);
  return {
    municipio:
      municipio === undefined ? null : { codigo: municipio.codigo, nombre: municipio.nombre },
    provincia:
      provincia === undefined ? null : { codigo: provincia.codigo, nombre: provincia.nombre },
  };
};

/** Un municipio con sus habitantes, para las tablas de zonas y el ejercicio. */
export interface MunicipioConHabitantes {
  readonly codigo: string;
  readonly nombre: string;
  readonly provincia: string;
  /** La etiqueta de su recinto (`Territorio`). */
  readonly etiqueta: Coordenada;
  /** `null` si las capitales aún no lo tienen, como un municipio recién creado. */
  readonly capital: Coordenada | null;
  readonly areaKm2: number;
  /** `null` si el padrón aún no lo tiene, como un municipio recién creado. */
  readonly habitantes: number | null;
}

/**
 * Los municipios de los límites, por código, con los habitantes del padrón y su capital. Se
 * cruzan por código INE, nunca por nombre: el IGN escribe «La Roda» y el INE, «Roda, La».
 */
export const municipiosConHabitantes = (
  limites: Pick<LimitesDeMunicipios, "territorios">,
  padron: PadronDeMunicipios,
  capitales: Pick<CapitalesDeMunicipios, "capitales">,
): ReadonlyArray<MunicipioConHabitantes> => {
  const habitantes = new Map(padron.municipios.map((m) => [m.codigo, m.habitantes]));
  const capital = new Map(capitales.capitales.map((c) => [c.codigo, c.posicion]));
  return limites.territorios.flatMap((t) =>
    t.tipo === "municipio" && t.provincia !== null
      ? [
          {
            codigo: t.codigo,
            nombre: t.nombre,
            provincia: t.provincia,
            etiqueta: t.etiqueta,
            capital: capital.get(t.codigo) ?? null,
            areaKm2: t.areaKm2,
            habitantes: habitantes.get(t.codigo) ?? null,
          },
        ]
      : [],
  );
};

/**
 * Hasta dónde llega el núcleo de un municipio alrededor de su capital. Medido el 06/10/2026 con
 * la publicación de toda España: con 2 km, el punto queda a menos de 25 px de la capital en el
 * zoom 11 en el 75 % de los municipios con emplazamientos (a 470 m de mediana) y en el 92 % de
 * los de más de 100.000 habitantes (ADR 0017).
 */
export const RADIO_DEL_NUCLEO_METROS = 2000;

/**
 * Dónde va un municipio en el mapa: en la media de sus emplazamientos a menos de
 * `RADIO_DEL_NUCLEO_METROS` de su capital o, si no tiene ninguno, en la capital. Así su hexágono
 * cae en el pueblo aunque el término sea mucho mayor, como Gavà, que sube al Garraf. La media de
 * todos sus emplazamientos caía en el mar o en otro municipio en 48 casos. Un municipio sin
 * capital va a la etiqueta de su recinto.
 */
export const puntoDeMunicipio = (
  municipio: Pick<MunicipioConHabitantes, "capital" | "etiqueta">,
  posiciones: ReadonlyArray<Coordenada>,
): Coordenada => {
  const { capital } = municipio;
  if (capital === null) return municipio.etiqueta;
  const nucleo = posiciones.filter((p) => distanciaMetros(capital, p) < RADIO_DEL_NUCLEO_METROS);
  if (nucleo.length === 0) return capital;
  return {
    longitud: nucleo.reduce((suma, p) => suma + p.longitud, 0) / nucleo.length,
    latitud: nucleo.reduce((suma, p) => suma + p.latitud, 0) / nucleo.length,
  };
};

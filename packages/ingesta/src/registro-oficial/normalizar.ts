import {
  anioDeReferencia,
  type Banda,
  bandasEnOrden,
  compararTexto,
  mhzDeRangos,
  type Rango,
} from "@celda/dominio/banda";
import type { Compania } from "@celda/dominio/compania";
import {
  type MedidaDeExposicion,
  medidasEnOrden,
  type ValorDeMedida,
} from "@celda/dominio/exposicion";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  type FichaCruda,
  type FichaLeida,
  type FilaDeNiveles,
  type FilaFicha,
  laQueSeQueda,
  type Listado,
  type ListadoCrudo,
  type Registro,
  type RegistroDeOtroTitular,
  seQueda,
} from "../extractor.ts";
import { repararTexto, textoDeHtml } from "../texto.ts";
import type { Caja } from "../zona.ts";

export const ORIGEN = "https://geoportal.minetur.gob.es";

/**
 * Razones sociales del registro y su compañía. El registro conserva nombres antiguos:
 * `VODAFONE ESPAÑA, S.A.` junto a `S.A.U.`, `ORANGE ESPAGNE` tras la fusión en MasOrange,
 * `RETEVISION MOVIL SA`, la de Amena antes de ser Orange, y `DS MOBILE NETWORKS`, la sociedad de
 * red de Digi.
 */
const TITULARES: ReadonlyArray<readonly [RegExp, Compania]> = [
  [/^TELEF[OÓ]NICA M[OÓ]VILES/iu, "movistar"],
  [/^VODAFONE ESPA[NÑ]A/iu, "vodafone"],
  [/^ORANGE ESPAG?[NÑ]/iu, "orange"],
  [/^RETEVISI[OÓ]N M[OÓ]VIL/iu, "orange"],
  [/^DS MOBILE NETWORKS/iu, "digi"],
  [/^DIGI SPAIN TELECOM/iu, "digi"],
  [/^XFERA M[OÓ]VILES/iu, "yoigo"],
];

export const companiaDeTitular = (titular: string): Compania | undefined =>
  TITULARES.find(([patron]) => patron.test(titular.trim()))?.[1];

/**
 * Titulares del registro que no son compañías de Celda: las licencias locales de la banda de
 * 2,6 GHz en TDD, que dan servicio en un solo municipio. Sus registros se guardan aparte y no van
 * al mapa, y sus bandas en la ficha de otra estación base se dejan fuera.
 */
const OTROS_TITULARES: ReadonlyArray<RegExp> = [
  /^TELEAST/iu,
  /^TELE CARAVACA/iu,
  /^UTE AIRE.?ALVI/iu,
  /^DESARROLLOS URBANOS LAURENTINO/iu,
];

/** Si una razón social es de otro titular, que no es una compañía de Celda. */
export const esOtroTitular = (titular: string): boolean =>
  OTROS_TITULARES.some((patron) => patron.test(titular.trim()));

/** La dirección tiene la forma «vía, número. MUNICIPIO, PROVINCIA». */
export const municipioDeDireccion = (direccion: string): string => {
  const partes = direccion.split(". ");
  const final = partes.at(-1) ?? "";
  const coma = final.lastIndexOf(",");
  return partes.length > 1 && coma > 0 ? final.slice(0, coma).trim() : "";
};

/** Enlace a la ficha. `codEmplazamiento` va en UTF-8: en Latin-1 la ficha no lo reconoce. */
export const urlDeFicha = (codigo: string, clave: string): string =>
  `${ORIGEN}/VCTEL/detalleEstacion.do?emplazamiento=${encodeURIComponent(codigo)}&codEmplazamiento=${encodeURIComponent(clave)}`;

/**
 * Listado de una caja en grados ETRS89, con los parámetros que manda el visor. El valor de
 * `zoom` no cambia la respuesta, pero una petición sin él y sin los seis decimales recibió `{}`.
 */
export const urlDeListado = (caja: Caja): string =>
  `${ORIGEN}/VCTEL/infoantenasGeoJSON.do?idCapa=null&zoom=4&bbox=${caja.map((grados) => grados.toFixed(6)).join(",")}`;

const Elemento = Schema.Struct({
  id: Schema.String,
  geometry: Schema.Struct({
    coordinates: Schema.Tuple([Schema.Finite, Schema.Finite]),
  }),
  properties: Schema.Struct({
    Gis_ID: Schema.String,
    Dirección: Schema.String,
  }),
});
type Elemento = typeof Elemento.Type;

/** Una caja sin estaciones devuelve `{}` en lugar de una colección vacía. */
export const RespuestaListado = Schema.fromJsonString(
  Schema.Union([Schema.Struct({ features: Schema.Array(Schema.Unknown) }), Schema.Struct({})]),
);

/** Tope de elementos por respuesta. Una caja que llega a él se divide siempre. */
export const TOPE_LISTADO = 1000;

export type Lectura =
  | { readonly tipo: "registro"; readonly registro: Registro }
  | {
      readonly tipo: "otro-titular";
      readonly titular: string;
      readonly local: boolean;
      readonly crudo: ListadoCrudo;
    }
  | { readonly tipo: "aviso"; readonly aviso: string };

/** Lo que escribe el registro de un elemento del listado, sin limpiar (ADR 0027). */
export const crudoDeElemento = (elemento: Elemento): ListadoCrudo => ({
  id: elemento.id,
  gisId: elemento.properties.Gis_ID,
  direccion: elemento.properties.Dirección,
  longitud: elemento.geometry.coordinates[0],
  latitud: elemento.geometry.coordinates[1],
});

/**
 * Un registro con la compañía y el texto reparados, a partir de lo que escribe el registro. Es la
 * limpieza de Celda: se puede volver a hacer con lo guardado cuando cambia, sin pedir nada.
 */
export const registroDeCrudo = (crudo: ListadoCrudo): Lectura => {
  const separador = crudo.id.lastIndexOf(" - ");
  const titular = separador > 0 ? crudo.id.slice(0, separador) : crudo.id;
  const compania = companiaDeTitular(titular);
  if (compania === undefined) {
    return { tipo: "otro-titular", titular, local: esOtroTitular(titular), crudo };
  }
  const direccion = repararTexto(crudo.direccion);
  const codigo = crudo.gisId.trim();
  return {
    tipo: "registro",
    registro: {
      clave: crudo.id,
      compania,
      codigo,
      posicion: { longitud: crudo.longitud, latitud: crudo.latitud },
      direccion,
      municipio: municipioDeDireccion(direccion),
      url: urlDeFicha(codigo, crudo.id),
      crudo,
    },
  };
};

/** Convierte un elemento del listado en un registro con la compañía y el texto reparados. */
export const registroDeElemento = (elemento: Elemento): Lectura =>
  registroDeCrudo(crudoDeElemento(elemento));

const decodificarElemento = Schema.decodeUnknownOption(Elemento);

/**
 * Registros de los elementos de todas las cajas, sin repetir: un elemento en el borde de dos
 * cajas sale en las dos. Si dos elementos con la misma clave dicen cosas distintas, se queda uno
 * (`laQueSeQueda`) sea cual sea su orden. Salen ordenados por clave.
 */
export const listadoDeElementos = (elementos: ReadonlyArray<unknown>): Listado => {
  const registros = new Map<string, Registro>();
  const otros = new Map<string, RegistroDeOtroTitular>();
  const avisos: Array<string> = [];
  for (const elemento of elementos) {
    const lectura = Option.map(decodificarElemento(elemento), registroDeElemento);
    if (Option.isNone(lectura)) {
      avisos.push("Elemento del listado con un formato desconocido");
    } else if (lectura.value.tipo === "aviso") {
      avisos.push(lectura.value.aviso);
    } else if (lectura.value.tipo === "otro-titular") {
      const { titular, local, crudo } = lectura.value;
      if (!local) avisos.push(`Titular desconocido: ${crudo.id}`);
      const otro = otros.get(crudo.id);
      if (otro === undefined || laQueSeQueda(otro.crudo, crudo) !== otro.crudo) {
        otros.set(crudo.id, { titular, local, crudo });
      }
    } else {
      const { registro } = lectura.value;
      const previo = registros.get(registro.clave);
      if (previo === undefined || !seQueda(previo, registro)) {
        registros.set(registro.clave, registro);
      }
    }
  }
  const listado: Listado = {
    registros: [...registros.values()].sort((a, b) => compararTexto(a.clave, b.clave)),
    avisos,
  };
  return otros.size === 0
    ? listado
    : {
        ...listado,
        otros: [...otros.values()].sort((a, b) => compararTexto(a.crudo.id, b.crudo.id)),
      };
};

/**
 * La banda de 26 GHz (de 24,25 a 27,5 GHz), que el registro escribe en GHz en la columna de MHz,
 * como «25.70 - 26.70» en la ficha `0802073` de Telefónica.
 */
const BANDA_DE_26_GHZ = { desde: 24.25, hasta: 27.5 };

/**
 * Un rango en MHz. Uno que cae entero en la banda de 26 GHz escrita en GHz se pasa a MHz: en MHz
 * no hay ninguna banda móvil por debajo de 100.
 */
const rangoEnMhz = (desde: number, hasta: number): Rango =>
  desde >= BANDA_DE_26_GHZ.desde && hasta <= BANDA_DE_26_GHZ.hasta && desde <= hasta
    ? { desdeMhz: Math.round(desde * 1000), hastaMhz: Math.round(hasta * 1000) }
    : { desdeMhz: desde, hastaMhz: hasta };

/** «1910.00 - 1915.00; 2155.00 - 2170.00» son dos rangos de un mismo expediente. */
const rangosDeTexto = (texto: string): ReadonlyArray<Rango> | undefined => {
  const rangos = texto.split(";").map((parte) => {
    const [desde, hasta] = parte.split(" - ").map((n) => Number(n.trim()));
    return desde !== undefined &&
      hasta !== undefined &&
      Number.isFinite(desde) &&
      Number.isFinite(hasta)
      ? rangoEnMhz(desde, hasta)
      : undefined;
  });
  return rangos.every((r) => r !== undefined) ? rangos : undefined;
};

/** Convierte una fila de la ficha en una banda, o explica por qué no puede. */
export const bandaDeFila = (fila: FilaFicha): Result.Result<Banda, string> => {
  const compania = companiaDeTitular(fila.operador);
  const rangos = rangosDeTexto(fila.bandaMhz);
  if (compania === undefined) {
    return Result.fail(`Operador desconocido en la ficha: ${fila.operador}`);
  }
  if (rangos === undefined) {
    return Result.fail(`Banda ilegible en la ficha: ${fila.bandaMhz}`);
  }
  const referencia = repararTexto(fila.referencia);
  return Result.succeed({
    referencia,
    compania,
    rangos,
    mhz: mhzDeRangos(rangos),
    anio: anioDeReferencia(referencia),
  });
};

/**
 * Una banda guardada con la limpieza de hoy: la que daría su fila si se leyera ahora. Sirve para
 * comparar la primera lectura en crudo de una ficha con lo que se guardó antes de tenerla, sin
 * que un arreglo de la lectura parezca un cambio del registro (ADR 0027).
 */
export const bandaAlDia = (banda: Banda): Banda => {
  const rangos = banda.rangos.map((r) => rangoEnMhz(r.desdeMhz, r.hastaMhz));
  const referencia = repararTexto(banda.referencia);
  return {
    referencia,
    compania: banda.compania,
    rangos,
    mhz: mhzDeRangos(rangos),
    anio: anioDeReferencia(referencia),
  };
};

/**
 * Un registro guardado con la limpieza de hoy, para comparar el primer listado en crudo con lo
 * que se guardó antes de tenerlo: la dirección y el municipio limpios otra vez y la compañía de su
 * razón social, si hoy se reconoce.
 */
export const registroAlDia = (registro: Registro): Registro => {
  const separador = registro.clave.lastIndexOf(" - ");
  const titular = separador > 0 ? registro.clave.slice(0, separador) : registro.clave;
  const direccion = repararTexto(registro.direccion);
  return {
    ...registro,
    compania: companiaDeTitular(titular) ?? registro.compania,
    codigo: registro.codigo.trim(),
    direccion,
    municipio: municipioDeDireccion(direccion),
  };
};

/**
 * Las bandas de todas las filas, o el motivo de la primera que no se puede leer. Las de otros
 * titulares, que no son compañías de Celda, se dejan fuera.
 */
export const bandasDeFilas = (
  filas: ReadonlyArray<FilaFicha>,
): Result.Result<ReadonlyArray<Banda>, string> =>
  Result.all(filas.filter((fila) => !esOtroTitular(fila.operador)).map(bandaDeFila));

/**
 * Un número de la tabla de niveles. El registro los escribe con punto decimal (`0.98806`); se
 * acepta también la coma (`0,98806`) y el exponente (`1.0E-4`), por si cambia cómo los escribe.
 * Cualquier otra cosa, como un separador de miles, no se da por número.
 */
const numeroDeNiveles = (texto: string): number | undefined => {
  const numero = texto.replace(",", ".");
  return /^\d+(\.\d*)?([eE][+-]?\d+)?$/u.test(numero) ? Number(numero) : undefined;
};

/**
 * El valor de una medida. El registro publica como «<0.01» la que quedó por debajo de lo que detecta
 * el equipo. Nada queda por debajo de 0, así que «<0» no es un valor.
 */
const valorDeNiveles = (texto: string): ValorDeMedida | undefined => {
  if (!texto.startsWith("<")) {
    const microvatiosPorCm2 = numeroDeNiveles(texto);
    return microvatiosPorCm2 === undefined ? undefined : { microvatiosPorCm2 };
  }
  const umbral = numeroDeNiveles(texto.slice(1).trim());
  return umbral === undefined || umbral === 0
    ? undefined
    : { microvatiosPorCm2: umbral, bajoUmbral: true };
};

/** Convierte una fila de la tabla de niveles en una medida, o explica por qué no puede. */
export const medidaDeFila = (fila: FilaDeNiveles): Result.Result<MedidaDeExposicion, string> => {
  const distanciaMetros = numeroDeNiveles(fila.distancia);
  const acimutGrados = numeroDeNiveles(fila.acimut);
  const valor = valorDeNiveles(fila.valor);
  return distanciaMetros === undefined || acimutGrados === undefined || valor === undefined
    ? Result.fail(
        `Medida ilegible en la ficha: ${fila.distancia} m, ${fila.acimut}°, ${fila.valor} µW/cm²`,
      )
    : Result.succeed({ distanciaMetros, acimutGrados, ...valor });
};

/**
 * Las medidas de todas las filas, o el motivo de la primera que no se puede leer. Una fila con
 * alguna celda vacía no es una medida: el registro publica alguna sin valor, como una de
 * `CATR6190A` de Orange el 26/09/2026.
 */
export const medidasDeFilas = (
  filas: ReadonlyArray<FilaDeNiveles>,
): Result.Result<ReadonlyArray<MedidaDeExposicion>, string> =>
  Result.all(
    filas
      .filter((fila) => fila.distancia !== "" && fila.acimut !== "" && fila.valor !== "")
      .map(medidaDeFila),
  );

/**
 * Versión de `leerFicha`. Una ficha leída con una versión anterior vuelve a la cola aunque no le
 * toque la relectura, para que lo que se lee de más llegue a todas sin esperar a ella. Se sube
 * cada vez que `leerFicha` saca algo nuevo de la ficha o lo saca de otra forma:
 *
 * 1. Las bandas.
 * 2. Las medidas de exposición del ministerio (#73).
 * 3. La banda de 26 GHz escrita en GHz se lee en MHz, las bandas de las licencias locales de
 *    2,6 GHz se dejan fuera y la ficha guarda la huella de sus tablas en crudo (ADR 0027).
 * 4. Las medidas bajo umbral, que el registro publica como «<x». Hasta entonces el «<» se tomaba
 *    por el principio de una etiqueta y la fila contaba como una sin valor.
 */
export const VERSION_DE_LECTURA = 4;

/**
 * Las bandas y las medidas de exposición de las tablas de una ficha tal como las escribe el
 * registro, o por qué no se pueden leer. Es la limpieza de Celda: se puede volver a hacer con lo
 * guardado cuando cambia (ADR 0027). Salen en su orden (`bandasEnOrden` y `medidasEnOrden`) y no
 * en el de la página, que el registro cambia de una petición a otra.
 */
export const fichaDeCruda = (
  cruda: FichaCruda,
): Result.Result<Pick<FichaLeida, "bandas" | "medidasDeExposicion">, string> =>
  Result.map(
    Result.all({
      bandas: bandasDeFilas(cruda.caracteristicas),
      medidasDeExposicion: medidasDeFilas(cruda.niveles),
    }),
    ({ bandas, medidasDeExposicion }) => ({
      bandas: bandasEnOrden(bandas),
      medidasDeExposicion: medidasEnOrden(medidasDeExposicion),
    }),
  );

/** Las bandas y las medidas de exposición de una ficha en HTML, o por qué no se puede leer. */
export const leerFicha = (html: string): Result.Result<FichaLeida, string> =>
  Result.flatMap(filasDeFicha(html), (cruda) =>
    Result.map(fichaDeCruda(cruda), (leida): FichaLeida => ({ ...leida, cruda })),
  );

const celdas = (fila: string): ReadonlyArray<string> =>
  [...fila.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/giu)].map((celda) => textoDeHtml(celda[1] ?? ""));

/**
 * Las filas de tres celdas de un trozo de la ficha. La primera de cada tabla son sus títulos,
 * que empiezan por `titulo`, y no cuenta.
 */
const filasDeTabla = (
  tabla: string,
  titulo: string,
): ReadonlyArray<readonly [string, string, string]> =>
  [...tabla.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/giu)]
    .map((fila) => celdas(fila[1] ?? ""))
    .filter((c) => c.length === 3 && !(c[0] ?? "").startsWith(titulo))
    .map(([a = "", b = "", c = ""]) => [a, b, c] as const);

/**
 * Si una página es una ficha del geoportal, aunque sea la del aviso de código no válido: todas
 * llevan la tabla `tablaDetalleEstacion`. Una página sin ella, con HTTP 200, no la ha escrito el
 * visor de fichas: un cortafuegos, una página de mantenimiento o un cambio de formato.
 */
export const esFichaDelGeoportal = (html: string): boolean => html.includes("tablaDetalleEstacion");

/** Lo que se apunta de una estación base cuya ficha dice que el registro no la tiene. */
export const AVISO_SIN_FICHA = "La ficha dice «Código de emplazamiento no válido»";

/**
 * Si la ficha es el aviso de código no válido, que llega con HTTP 200: el registro no tiene
 * ficha de esa estación base aunque su listado la incluya, como `061723` de Vodafone o
 * `CLMR6422A` de Orange el 02/10/2026. No es una página ilegible: es lo que dice el registro.
 */
export const esFichaSinEmplazamiento = (html: string): boolean =>
  /c&oacute;digo de emplazamiento no v&aacute;lido|código de emplazamiento no válido/iu.test(html);

/** Lo que se saca de una ficha en HTML, y con qué resultado se archiva. */
export type LecturaDeFicha =
  | { readonly resultado: "leida"; readonly ficha: FichaLeida }
  | { readonly resultado: "sin-ficha" }
  | { readonly resultado: "ilegible"; readonly motivo: string }
  | { readonly resultado: "ajena" };

/**
 * Lee una ficha en HTML como la lee el extractor: una página que no es una ficha del geoportal es
 * ajena, una con el aviso de código no válido es una estación base sin ficha en el registro, y el
 * resto pasa por `leerFicha`. La usan también las relecturas del archivo (ADR 0027).
 */
export const lecturaDeFicha = (html: string): LecturaDeFicha => {
  if (!esFichaDelGeoportal(html)) return { resultado: "ajena" };
  if (esFichaSinEmplazamiento(html)) return { resultado: "sin-ficha" };
  const leida = leerFicha(html);
  return Result.isSuccess(leida)
    ? { resultado: "leida", ficha: leida.success }
    : { resultado: "ilegible", motivo: leida.failure };
};

/**
 * Filas de las dos tablas de la ficha en HTML: «Características técnicas» y «Niveles medidos en el
 * entorno». Una ficha sin la primera, o con el aviso de código no válido
 * (`esFichaSinEmplazamiento`), no es una estación sin bandas. Una sin la segunda, o con la
 * segunda vacía, es una estación de la que el registro no publica medidas.
 */
export const filasDeFicha = (
  html: string,
): Result.Result<
  {
    readonly caracteristicas: ReadonlyArray<FilaFicha>;
    readonly niveles: ReadonlyArray<FilaDeNiveles>;
  },
  string
> => {
  if (esFichaSinEmplazamiento(html)) {
    return Result.fail(AVISO_SIN_FICHA);
  }
  const inicio = html.indexOf("CARACTERISTICAS");
  if (inicio < 0) {
    return Result.fail("La ficha no tiene la tabla de características técnicas");
  }
  const niveles = html.indexOf("NIVELES MEDIDOS", inicio);
  const tablaDeNiveles = niveles < 0 ? "" : html.slice(niveles, html.indexOf("</table>", niveles));
  return Result.succeed({
    caracteristicas: filasDeTabla(
      html.slice(inicio, niveles < 0 ? undefined : niveles),
      "Operador",
    ).map(([operador, referencia, bandaMhz]) => ({ operador, referencia, bandaMhz })),
    niveles: filasDeTabla(tablaDeNiveles, "Distancia").map(([distancia, acimut, valor]) => ({
      distancia,
      acimut,
      valor,
    })),
  });
};

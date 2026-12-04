import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * Lo justo para leer los polígonos de un Shapefile de ESRI, como el de la base municipal del
 * ICGC: las geometrías del `.shp` y la tabla del `.dbf`, que van en el mismo orden. No lee
 * puntos, líneas ni el índice `.shx`.
 */

/** El Shapefile no es lo que se esperaba. */
export class ShapefileIlegible extends Schema.TaggedError<ShapefileIlegible>()(
  "ShapefileIlegible",
  { motivo: Schema.String },
) {}

/** Los anillos de un polígono, cada uno con sus vértices seguidos: `[x0, y0, x1, y1, …]`. */
export type AnillosDeForma = ReadonlyArray<Float64Array>;

const CODIGO_DE_SHAPEFILE = 9994;
const CABECERA = 100;
const NULA = 0;
/** Polígono, polígono con medida y polígono con altura: los tres empiezan igual. */
const POLIGONOS: ReadonlySet<number> = new Set([5, 15, 25]);

const leerFormas = (shp: Uint8Array): ReadonlyArray<AnillosDeForma> => {
  const datos = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  if (shp.length < CABECERA || datos.getInt32(0, false) !== CODIGO_DE_SHAPEFILE) {
    throw new Error("no empieza como un .shp");
  }
  const formas: Array<AnillosDeForma> = [];
  let k = CABECERA;
  while (k + 8 <= shp.length) {
    const registro = k + 8;
    const largoPalabras = datos.getInt32(k + 4, false);
    const fin = registro + largoPalabras * 2;
    if (largoPalabras < 2 || fin > shp.length) {
      throw new Error(`la forma ${formas.length + 1} está cortada`);
    }
    const tipo = datos.getInt32(registro, true);
    if (tipo === NULA) {
      formas.push([]);
    } else if (POLIGONOS.has(tipo)) {
      const partes = datos.getInt32(registro + 36, true);
      const puntos = datos.getInt32(registro + 40, true);
      const dondePuntos = registro + 44 + 4 * partes;
      if (partes < 1 || puntos < 4 || dondePuntos + 16 * puntos > fin) {
        throw new Error(`la forma ${formas.length + 1} no cuadra con su tamaño`);
      }
      const anillos: Array<Float64Array> = [];
      for (let parte = 0; parte < partes; parte++) {
        const desde = datos.getInt32(registro + 44 + 4 * parte, true);
        const hasta = parte + 1 < partes ? datos.getInt32(registro + 48 + 4 * parte, true) : puntos;
        if (desde < 0 || hasta > puntos || hasta - desde < 4) {
          throw new Error(`la forma ${formas.length + 1} tiene un anillo de menos de 4 vértices`);
        }
        const anillo = new Float64Array((hasta - desde) * 2);
        for (let n = 0; n < anillo.length; n++) {
          anillo[n] = datos.getFloat64(dondePuntos + 16 * desde + 8 * n, true);
        }
        if (anillo[0] !== anillo[anillo.length - 2] || anillo[1] !== anillo[anillo.length - 1]) {
          throw new Error(`la forma ${formas.length + 1} tiene un anillo sin cerrar`);
        }
        anillos.push(anillo);
      }
      formas.push(anillos);
    } else {
      throw new Error(`la forma ${formas.length + 1} es de tipo ${tipo}, no un polígono`);
    }
    k = fin;
  }
  return formas;
};

/**
 * Los polígonos de un `.shp`, en su orden y con las coordenadas tal cual, sin redondear. Cada
 * polígono es la lista de sus anillos: en un Shapefile los exteriores van en el sentido de las
 * agujas del reloj y los agujeros al revés, sin decir de qué exterior es cada agujero. Una forma
 * nula es una lista vacía.
 */
export const formasDelShp = (
  shp: Uint8Array,
): Result.Result<ReadonlyArray<AnillosDeForma>, ShapefileIlegible> =>
  Result.try({
    try: () => leerFormas(shp),
    catch: (causa) =>
      new ShapefileIlegible({ motivo: causa instanceof Error ? causa.message : String(causa) }),
  });

const FIN_DE_CAMPOS = 0x0d;
const BORRADA = 0x2a;

const leerFilas = (
  dbf: Uint8Array,
  codificacion: string,
): ReadonlyArray<Readonly<Record<string, string>>> => {
  const datos = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength);
  if (dbf.length < 33) throw new Error("no empieza como un .dbf");
  const cuantas = datos.getUint32(4, true);
  const cabecera = datos.getUint16(8, true);
  const largo = datos.getUint16(10, true);
  const texto = new TextDecoder(codificacion, { fatal: true });
  const nombres = new TextDecoder("latin1");
  const campos: Array<{ readonly nombre: string; readonly largo: number }> = [];
  for (let k = 32; k < cabecera - 1 && dbf[k] !== FIN_DE_CAMPOS; k += 32) {
    const nombre = nombres.decode(dbf.subarray(k, k + 11));
    campos.push({ nombre: nombre.slice(0, nombre.indexOf("\0")), largo: dbf[k + 16] ?? 0 });
  }
  if (campos.length === 0 || 1 + campos.reduce((suma, c) => suma + c.largo, 0) !== largo) {
    throw new Error("los campos del .dbf no cuadran con el largo de sus filas");
  }
  if (cabecera + cuantas * largo > dbf.length) throw new Error("el .dbf está cortado");
  const filas: Array<Readonly<Record<string, string>>> = [];
  for (let n = 0; n < cuantas; n++) {
    let k = cabecera + n * largo;
    if (dbf[k] === BORRADA) throw new Error(`la fila ${n + 1} del .dbf está borrada`);
    k += 1;
    const fila: Record<string, string> = {};
    for (const campo of campos) {
      fila[campo.nombre] = texto.decode(dbf.subarray(k, k + campo.largo)).trim();
      k += campo.largo;
    }
    filas.push(fila);
  }
  return filas;
};

/**
 * Las filas de un `.dbf`, en su orden, con cada campo como el texto que trae, sin los espacios
 * de relleno. `codificacion` es la del fichero `.cpg` que lo acompaña, como «UTF-8». Falla si
 * hay filas borradas: dejarían de corresponder, una a una, con las formas del `.shp`.
 */
export const filasDelDbf = (
  dbf: Uint8Array,
  codificacion: string,
): Result.Result<ReadonlyArray<Readonly<Record<string, string>>>, ShapefileIlegible> =>
  Result.try({
    try: () => leerFilas(dbf, codificacion),
    catch: (causa) =>
      new ShapefileIlegible({ motivo: causa instanceof Error ? causa.message : String(causa) }),
  });

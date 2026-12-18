import { AJUSTES_INICIALES, Ajustes } from "@celda/dominio/ajustes";
import {
  Aportacion,
  type ContenidoAportacion,
  type TipoAportacion,
} from "@celda/dominio/aportacion";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** El dispositivo no deja guardar ni leer aportaciones: sin IndexedDB, sin espacio o bloqueado. */
export class AlmacenNoDisponible extends Schema.TaggedError<AlmacenNoDisponible>()(
  "AlmacenNoDisponible",
  { motivo: Schema.String },
) {}

/**
 * Las aportaciones guardadas en el dispositivo, sin cuenta (ADR 0007), con su formato definitivo
 * (`nuevaAportacion` les pone el identificador y la fecha), y los ajustes del dispositivo. Borrar
 * es borrar de verdad: no queda copia en ninguna parte.
 */
export class AlmacenLocal extends Context.Service<
  AlmacenLocal,
  {
    /** Las aportaciones de un tipo, de la más antigua a la más reciente. */
    readonly leer: (
      tipo: TipoAportacion,
    ) => Effect.Effect<ReadonlyArray<Aportacion>, AlmacenNoDisponible>;
    /** Guarda una aportación en lugar de las que hubiera de su tipo, todo de una vez. */
    readonly sustituir: (aportacion: Aportacion) => Effect.Effect<void, AlmacenNoDisponible>;
    /**
     * Guarda una aportación junto a las demás de su tipo. Si ya hay una con su identificador, la
     * sustituye.
     */
    readonly guardar: (aportacion: Aportacion) => Effect.Effect<void, AlmacenNoDisponible>;
    /** Borra todas las aportaciones de un tipo. */
    readonly borrar: (tipo: TipoAportacion) => Effect.Effect<void, AlmacenNoDisponible>;
    /** Los ajustes guardados, o los iniciales si nunca se ha guardado ninguno. */
    readonly leerAjustes: Effect.Effect<Ajustes, AlmacenNoDisponible>;
    /**
     * Cambia los ajustes leyendo y escribiendo en una sola transacción: dos pestañas que tocan
     * ajustes distintos no se pisan. Devuelve lo guardado.
     */
    readonly actualizarAjustes: (
      actualizar: (actuales: Ajustes) => Ajustes,
    ) => Effect.Effect<Ajustes, AlmacenNoDisponible>;
    /**
     * Cuándo se compartió cada aportación, por su identificador (ADR 0007): lo apunta
     * `Sincronizacion` cuando el buzón la recibe.
     */
    readonly leerCompartidas: Effect.Effect<ReadonlyMap<string, number>, AlmacenNoDisponible>;
    readonly apuntarCompartida: (
      id: string,
      compartidaEl: number,
    ) => Effect.Effect<void, AlmacenNoDisponible>;
    /** El token de la identidad anónima que el buzón dio a este dispositivo, si ya tiene. */
    readonly leerIdentidad: Effect.Effect<Option.Option<string>, AlmacenNoDisponible>;
    /** Guarda el token de la identidad, o lo olvida con `None` (el buzón ya no lo reconoce). */
    readonly guardarIdentidad: (
      identidad: Option.Option<string>,
    ) => Effect.Effect<void, AlmacenNoDisponible>;
    /**
     * Devuelve la identidad guardada o pide una nueva con `pedir` si no hay ninguna (o si es igual
     * a `caducada`), serializando el alta y la renovación entre pestañas del mismo origen.
     */
    readonly asegurarIdentidad: <E>(
      pedir: Effect.Effect<string, E>,
      caducada?: string,
    ) => Effect.Effect<string, E | AlmacenNoDisponible>;
  }
>()("@celda/web/ubicacion/almacen/AlmacenLocal") {}

const BASE = "celda";
/**
 * La 2 añade el almacén de ajustes y la 3 el del buzón; las aportaciones de la 1 siguen donde
 * estaban.
 */
const VERSION_BASE = 3;
const APORTACIONES = "aportaciones";
const POR_TIPO = "tipo";
const AJUSTES = "ajustes";
/** Clave de la única fila de ajustes: son del dispositivo, no de una persona. */
const DEL_DISPOSITIVO = "dispositivo";
/**
 * Lo que el dispositivo sabe del buzón: el token de su identidad (clave `identidad`) y cuándo se
 * compartió cada aportación (clave `compartida:<id>`, con la fecha).
 */
const BUZON = "buzon";
const IDENTIDAD = "identidad";
const COMPARTIDA = "compartida:";
const BLOQUEO_IDENTIDAD = "celda:identidad";

/**
 * Un turno por fábrica de IndexedDB cuando no hay Web Locks (pruebas en memoria o entornos
 * restringidos): dos servicios sobre la misma fábrica comparten el mismo turno sin retenerla.
 */
const turnosDeIdentidad = new WeakMap<IDBFactory, Semaphore.Semaphore>();

const turnoDeIdentidad = (fabrica: IDBFactory): Semaphore.Semaphore => {
  const existente = turnosDeIdentidad.get(fabrica);
  if (existente !== undefined) return existente;
  const nuevo = Semaphore.makeUnsafe(1);
  turnosDeIdentidad.set(fabrica, nuevo);
  return nuevo;
};

/** Lo que hace falta de `navigator.locks` para serializar el alta de identidad entre pestañas. */
export interface BloqueoEntrePestanas {
  request<T>(name: string, options: LockOptions, callback: () => Promise<T>): Promise<T>;
}

/**
 * Ejecuta `efecto` bajo un bloqueo exclusivo de Web Locks (`navigator.locks`), compartiéndolo
 * entre pestañas del mismo origen. Si la fibra se interrumpe antes de obtenerlo, se cancela la
 * espera; una vez obtenido, se suelta siempre al terminar el efecto. Si el navegador rechaza Web
 * Locks, cae al turno en memoria `respaldo` (el guardado condicional en IndexedDB sigue protegiendo).
 */
const conBloqueoWeb = <A, E>(
  bloqueos: BloqueoEntrePestanas,
  nombre: string,
  respaldo: Semaphore.Semaphore,
  efecto: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.callback<A, E>((reanudar) => {
    const parar = new AbortController();
    let soltar: (() => void) | undefined;
    let interrumpido = false;
    void bloqueos
      .request(nombre, { signal: parar.signal }, () => {
        if (interrumpido) return Promise.resolve();
        return new Promise<void>((resolver) => {
          soltar = resolver;
          reanudar(
            Effect.ensuring(
              efecto,
              Effect.sync(() => {
                resolver();
              }),
            ),
          );
        });
      })
      .catch(() => {
        if (interrumpido) return;
        reanudar(respaldo.withPermits(1)(efecto));
      });
    return Effect.sync(() => {
      interrumpido = true;
      parar.abort();
      soltar?.();
    });
  });

const leerAportacion = Schema.decodeUnknownOption(Aportacion);
const leerAjustesGuardados = Schema.decodeUnknownOption(Ajustes);
const leerToken = Schema.decodeUnknownOption(Schema.String);
const leerFecha = Schema.decodeUnknownOption(Schema.Finite);

/**
 * Una aportación nueva con su identificador y su fecha de creación. Sin números aleatorios
 * seguros no se crea nada: es un defecto del navegador, no algo que se pueda arreglar aquí.
 */
export const nuevaAportacion = Effect.fn("AlmacenLocal.nuevaAportacion")(function* <
  Contenido extends ContenidoAportacion,
>(contenido: Contenido) {
  const crypto = yield* Crypto.Crypto;
  const id = yield* Effect.orDie(crypto.randomUUIDv4);
  const creada = yield* Clock.currentTimeMillis;
  return { ...contenido, id, creada };
});

/** Las aportaciones leídas que este código entiende. Las demás (de otra versión) se dejan estar. */
const entendidas = Effect.fn("AlmacenLocal.entendidas")(function* (filas: ReadonlyArray<unknown>) {
  const leidas = filas.flatMap((fila) => Option.toArray(leerAportacion(fila)));
  if (leidas.length < filas.length) {
    yield* Effect.logWarning(
      `${filas.length - leidas.length} aportaciones guardadas no tienen un formato conocido`,
    );
  }
  return leidas.sort((a, b) => a.creada - b.creada);
});

const fallo = (error: DOMException | null, porDefecto: string) =>
  new AlmacenNoDisponible({ motivo: error?.message ?? porDefecto });

/** Abre la base de datos, y la crea o la sube de versión si hace falta. */
const abrir = (fabrica: IDBFactory): Effect.Effect<IDBDatabase, AlmacenNoDisponible> =>
  Effect.callback<IDBDatabase, AlmacenNoDisponible>((reanudar) => {
    let resuelto = false;
    const peticion = fabrica.open(BASE, VERSION_BASE);
    peticion.addEventListener("upgradeneeded", () => {
      const base = peticion.result;
      if (!base.objectStoreNames.contains(APORTACIONES)) {
        base.createObjectStore(APORTACIONES, { keyPath: "id" }).createIndex(POR_TIPO, "tipo");
      }
      if (!base.objectStoreNames.contains(AJUSTES)) base.createObjectStore(AJUSTES);
      if (!base.objectStoreNames.contains(BUZON)) base.createObjectStore(BUZON);
    });
    peticion.addEventListener("success", () => {
      // Si ya se rechazó por bloqueo o interrupción, cerramos la conexión tardía para no retenerla.
      if (resuelto) {
        peticion.result.close();
        return;
      }
      resuelto = true;
      reanudar(Effect.succeed(peticion.result));
    });
    peticion.addEventListener("error", () => {
      if (resuelto) return;
      resuelto = true;
      reanudar(Effect.fail(fallo(peticion.error, "No se ha podido abrir IndexedDB")));
    });
    peticion.addEventListener("blocked", () => {
      if (resuelto) return;
      resuelto = true;
      reanudar(
        Effect.fail(fallo(null, "Otra pestaña de Celda tiene abierta una versión anterior")),
      );
    });
    return Effect.sync(() => {
      resuelto = true;
    });
  });

/**
 * Una transacción sobre las aportaciones o los ajustes. `hacer` pone las peticiones y devuelve
 * cómo leer su resultado cuando la transacción termina bien.
 */
const transaccion = <A>(
  base: IDBDatabase,
  modo: IDBTransactionMode,
  hacer: (almacen: IDBObjectStore) => () => A,
  almacen: typeof APORTACIONES | typeof AJUSTES | typeof BUZON = APORTACIONES,
): Effect.Effect<A, AlmacenNoDisponible> =>
  Effect.callback<A, AlmacenNoDisponible>((reanudar) => {
    let tx: IDBTransaction;
    try {
      tx = base.transaction(almacen, modo);
    } catch (error) {
      reanudar(
        Effect.fail(
          fallo(
            error instanceof DOMException ? error : null,
            "IndexedDB no permite abrir la transacción",
          ),
        ),
      );
      return;
    }
    const resultado = hacer(tx.objectStore(almacen));
    tx.addEventListener("complete", () => reanudar(Effect.sync(resultado)));
    tx.addEventListener("error", () =>
      reanudar(Effect.fail(fallo(tx.error, "IndexedDB ha rechazado la operación"))),
    );
    tx.addEventListener("abort", () =>
      reanudar(Effect.fail(fallo(tx.error, "IndexedDB ha cancelado la operación"))),
    );
  });

/** Borra las del tipo y, si hay una nueva, la pone, dentro de la transacción ya abierta. */
const reemplazar = (almacen: IDBObjectStore, tipo: TipoAportacion, nueva?: Aportacion) => {
  const claves = almacen.index(POR_TIPO).getAllKeys(tipo);
  claves.addEventListener("success", () => {
    for (const clave of claves.result) almacen.delete(clave);
    if (nueva !== undefined) almacen.put(nueva);
  });
};

/**
 * El almacén en IndexedDB, en la base `celda`. Recibe la fábrica para poder probarlo con una en
 * memoria; sin ella (un navegador sin IndexedDB) cada operación lo dice. Conserva solo la apertura
 * que sale bien: un bloqueo por otra pestaña se reintenta limpiamente en la siguiente operación.
 */
export const almacenEnIndexedDb = (
  fabrica: IDBFactory | undefined,
  bloqueos: BloqueoEntrePestanas | undefined = fabrica !== undefined &&
  fabrica === globalThis.indexedDB
    ? globalThis.navigator?.locks
    : undefined,
): Layer.Layer<AlmacenLocal> =>
  Layer.effect(
    AlmacenLocal,
    Effect.gen(function* () {
      const turnoApertura = yield* Semaphore.make(1);
      const turnoIdentidad =
        fabrica === undefined ? yield* Semaphore.make(1) : turnoDeIdentidad(fabrica);
      let conexion = Option.none<IDBDatabase>();

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (Option.isNone(conexion)) return;
          const db = conexion.value;
          conexion = Option.none();
          db.close();
        }),
      );

      const base: Effect.Effect<IDBDatabase, AlmacenNoDisponible> =
        fabrica === undefined
          ? Effect.fail(new AlmacenNoDisponible({ motivo: "Este navegador no tiene IndexedDB" }))
          : turnoApertura.withPermits(1)(
              Effect.suspend(() => {
                if (Option.isSome(conexion)) return Effect.succeed(conexion.value);
                return Effect.tap(abrir(fabrica), (db) =>
                  Effect.sync(() => {
                    const soltar = () => {
                      if (Option.isSome(conexion) && conexion.value === db) {
                        conexion = Option.none();
                      }
                    };
                    db.addEventListener("versionchange", () => {
                      soltar();
                      db.close();
                    });
                    db.addEventListener("close", soltar);
                    conexion = Option.some(db);
                  }),
                );
              }),
            );

      const leer = Effect.fn("AlmacenLocal.leer")(function* (tipo: TipoAportacion) {
        const abierta = yield* base;
        const filas = yield* transaccion(abierta, "readonly", (almacen) => {
          const peticion = almacen.index(POR_TIPO).getAll(tipo);
          return (): ReadonlyArray<unknown> => peticion.result;
        });
        return yield* entendidas(filas);
      });

      const sustituir = Effect.fn("AlmacenLocal.sustituir")(function* (nueva: Aportacion) {
        const abierta = yield* base;
        yield* transaccion(abierta, "readwrite", (almacen) => {
          reemplazar(almacen, nueva.tipo, nueva);
          return () => undefined;
        });
      });

      const borrar = Effect.fn("AlmacenLocal.borrar")(function* (tipo: TipoAportacion) {
        const abierta = yield* base;
        yield* transaccion(abierta, "readwrite", (almacen) => {
          reemplazar(almacen, tipo);
          return () => undefined;
        });
      });

      const leerAjustes = Effect.gen(function* () {
        const abierta = yield* base;
        const fila = yield* transaccion(
          abierta,
          "readonly",
          (almacen) => {
            const peticion = almacen.get(DEL_DISPOSITIVO);
            return () => leerAjustesGuardados(peticion.result);
          },
          AJUSTES,
        );
        // Unos ajustes de otra versión, o ninguno, valen como los iniciales.
        return Option.getOrElse(fila, () => AJUSTES_INICIALES);
      }).pipe(Effect.withSpan("AlmacenLocal.leerAjustes"));

      const actualizarAjustes = Effect.fn("AlmacenLocal.actualizarAjustes")(function* (
        actualizar: (actuales: Ajustes) => Ajustes,
      ) {
        const abierta = yield* base;
        return yield* transaccion(
          abierta,
          "readwrite",
          (almacen) => {
            let siguientes = AJUSTES_INICIALES;
            const peticion = almacen.get(DEL_DISPOSITIVO);
            peticion.addEventListener("success", () => {
              const actuales = Option.getOrElse(
                leerAjustesGuardados(peticion.result),
                () => AJUSTES_INICIALES,
              );
              siguientes = actualizar(actuales);
              almacen.put(siguientes, DEL_DISPOSITIVO);
            });
            return () => siguientes;
          },
          AJUSTES,
        );
      });

      const guardar = Effect.fn("AlmacenLocal.guardar")(function* (nueva: Aportacion) {
        const abierta = yield* base;
        yield* transaccion(abierta, "readwrite", (almacen) => {
          almacen.put(nueva);
          return () => undefined;
        });
      });

      const leerCompartidas = Effect.gen(function* () {
        const abierta = yield* base;
        return yield* transaccion(
          abierta,
          "readonly",
          (almacen) => {
            // El almacén es pequeño (una fila por aportación compartida y la identidad): se lee
            // entero y se quedan las compartidas.
            const claves = almacen.getAllKeys();
            const valores = almacen.getAll();
            return (): ReadonlyMap<string, number> =>
              new Map(
                claves.result.flatMap((clave, i) => {
                  const texto = String(clave);
                  if (!texto.startsWith(COMPARTIDA)) return [];
                  return Option.match(leerFecha(valores.result[i]), {
                    onNone: () => [],
                    onSome: (fecha) => [[texto.slice(COMPARTIDA.length), fecha] as const],
                  });
                }),
              );
          },
          BUZON,
        );
      }).pipe(Effect.withSpan("AlmacenLocal.leerCompartidas"));

      const apuntarCompartida = Effect.fn("AlmacenLocal.apuntarCompartida")(function* (
        id: string,
        compartidaEl: number,
      ) {
        const abierta = yield* base;
        yield* transaccion(
          abierta,
          "readwrite",
          (almacen) => {
            almacen.put(compartidaEl, `${COMPARTIDA}${id}`);
            return () => undefined;
          },
          BUZON,
        );
      });

      const leerIdentidad = Effect.gen(function* () {
        const abierta = yield* base;
        return yield* transaccion(
          abierta,
          "readonly",
          (almacen) => {
            const peticion = almacen.get(IDENTIDAD);
            return () => leerToken(peticion.result);
          },
          BUZON,
        );
      }).pipe(Effect.withSpan("AlmacenLocal.leerIdentidad"));

      const guardarIdentidad = Effect.fn("AlmacenLocal.guardarIdentidad")(function* (
        identidad: Option.Option<string>,
      ) {
        const abierta = yield* base;
        yield* transaccion(
          abierta,
          "readwrite",
          (almacen) => {
            if (Option.isSome(identidad)) almacen.put(identidad.value, IDENTIDAD);
            else almacen.delete(IDENTIDAD);
            return () => undefined;
          },
          BUZON,
        );
      });

      const guardarIdentidadSi = Effect.fn("AlmacenLocal.guardarIdentidadSi")(function* (
        esperada: Option.Option<string>,
        nueva: Option.Option<string>,
      ) {
        const abierta = yield* base;
        return yield* transaccion(
          abierta,
          "readwrite",
          (almacen) => {
            let resultado = nueva;
            const peticion = almacen.get(IDENTIDAD);
            peticion.addEventListener("success", () => {
              const actual = leerToken(peticion.result);
              const coincide =
                Option.isNone(actual) ||
                (Option.isSome(esperada) && actual.value === esperada.value);
              if (coincide) {
                if (Option.isSome(nueva)) almacen.put(nueva.value, IDENTIDAD);
                else almacen.delete(IDENTIDAD);
                resultado = nueva;
              } else {
                resultado = actual;
              }
            });
            return () => resultado;
          },
          BUZON,
        );
      });

      const conTurnoIdentidad = <A, E>(efecto: Effect.Effect<A, E>): Effect.Effect<A, E> =>
        bloqueos !== undefined
          ? conBloqueoWeb(bloqueos, BLOQUEO_IDENTIDAD, turnoIdentidad, efecto)
          : turnoIdentidad.withPermits(1)(efecto);

      const asegurarIdentidad = <E>(
        pedir: Effect.Effect<string, E>,
        caducada?: string,
      ): Effect.Effect<string, E | AlmacenNoDisponible> =>
        conTurnoIdentidad(
          Effect.gen(function* () {
            const actual = yield* leerIdentidad;
            if (Option.isSome(actual) && actual.value !== caducada) return actual.value;
            const esperada = Option.fromNullishOr(caducada);
            if (Option.isSome(actual)) {
              const trasBorrar = yield* guardarIdentidadSi(esperada, Option.none());
              if (Option.isSome(trasBorrar)) return trasBorrar.value;
            }
            const nueva = yield* pedir;
            const guardada = yield* guardarIdentidadSi(esperada, Option.some(nueva));
            return Option.getOrElse(guardada, () => nueva);
          }),
        ).pipe(Effect.withSpan("AlmacenLocal.asegurarIdentidad"));

      return AlmacenLocal.of({
        leer,
        sustituir,
        guardar,
        borrar,
        leerAjustes,
        actualizarAjustes,
        leerCompartidas,
        apuntarCompartida,
        leerIdentidad,
        guardarIdentidad,
        asegurarIdentidad,
      });
    }),
  );

// Cada prueba monta su almacén sobre una IndexedDB en memoria nueva.
// @effect-diagnostics strictEffectProvide:off
import type { Aportacion, ContenidoAportacion } from "@celda/dominio/aportacion";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import { IDBFactory } from "fake-indexeddb";

import { criptoDePrueba } from "../lib/cripto.ts";
import { AlmacenLocal, almacenEnIndexedDb, nuevaAportacion } from "./almacen.ts";

const EN_EL_MAPA: ContenidoAportacion = {
  tipo: "punto-elegido",
  esquema: 1,
  origen: "mapa",
  posicion: { longitud: 2.1128, latitud: 41.3903 },
};
const BUSCADO: ContenidoAportacion = {
  ...EN_EL_MAPA,
  origen: "busqueda",
  posicion: { longitud: 2.1744, latitud: 41.4036 },
};

const MEDIODIA = Date.UTC(2026, 8, 26, 12);

/** El almacén real sobre la fábrica dada, que hace de IndexedDB del navegador. */
const almacen = (fabrica: IDBFactory | undefined) =>
  Layer.merge(almacenEnIndexedDb(fabrica), criptoDePrueba);

/** Crea una aportación con su identificador y fecha, y la guarda en lugar de las de su tipo. */
const guardar = (contenido: ContenidoAportacion) =>
  Effect.gen(function* () {
    const nueva = yield* nuevaAportacion(contenido);
    yield* Effect.flatMap(AlmacenLocal, (a) => a.sustituir(nueva));
    return nueva;
  });

/** Una aportación con un número de esquema cualquiera. */
type FilaDeOtraVersion = Omit<Aportacion, "esquema"> & { readonly esquema: number };

/** Escribe una fila tal cual, sin pasar por el almacén: como la dejaría otra versión de Celda. */
const escribirFila = (fabrica: IDBFactory, fila: FilaDeOtraVersion) =>
  Effect.callback<void>((reanudar) => {
    const apertura = fabrica.open("celda");
    apertura.addEventListener("success", () => {
      const tx = apertura.result.transaction("aportaciones", "readwrite");
      tx.objectStore("aportaciones").put(fila);
      tx.addEventListener("complete", () => {
        apertura.result.close();
        reanudar(Effect.void);
      });
    });
  });

describe("AlmacenLocal en IndexedDB", () => {
  it.effect("guarda el punto elegido con identificador, fecha, versión del esquema y origen", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(MEDIODIA);
      const aportaciones = yield* AlmacenLocal;
      const guardada = yield* guardar(BUSCADO);
      assert.deepStrictEqual(guardada, {
        ...BUSCADO,
        id: "00000001-0000-4000-8000-000000000000",
        creada: MEDIODIA,
      });
      assert.deepStrictEqual(yield* aportaciones.leer("punto-elegido"), [guardada]);
    }).pipe(Effect.provide(almacen(new IDBFactory()))),
  );

  it.effect("elegir otro punto sustituye al anterior", () =>
    Effect.gen(function* () {
      const aportaciones = yield* AlmacenLocal;
      yield* guardar(EN_EL_MAPA);
      const segundo = yield* guardar(BUSCADO);
      assert.deepStrictEqual(yield* aportaciones.leer("punto-elegido"), [segundo]);
    }).pipe(Effect.provide(almacen(new IDBFactory()))),
  );

  it.effect("quitar el punto lo borra del dispositivo", () =>
    Effect.gen(function* () {
      const aportaciones = yield* AlmacenLocal;
      yield* guardar(EN_EL_MAPA);
      yield* aportaciones.borrar("punto-elegido");
      assert.deepStrictEqual(yield* aportaciones.leer("punto-elegido"), []);
    }).pipe(Effect.provide(almacen(new IDBFactory()))),
  );

  it.effect("lo guardado sigue ahí al volver a abrir Celda", () =>
    Effect.gen(function* () {
      const fabrica = new IDBFactory();
      const guardada = yield* guardar(EN_EL_MAPA).pipe(Effect.provide(almacen(fabrica)));
      const leidas = yield* Effect.flatMap(AlmacenLocal, (a) => a.leer("punto-elegido")).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.deepStrictEqual(leidas, [guardada]);
    }),
  );

  it.effect("una fila con un formato que no conoce se deja estar, sin romper la lectura", () =>
    Effect.gen(function* () {
      const fabrica = new IDBFactory();
      const buena = yield* guardar(EN_EL_MAPA).pipe(Effect.provide(almacen(fabrica)));
      yield* escribirFila(fabrica, {
        ...EN_EL_MAPA,
        id: "0f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f",
        creada: MEDIODIA,
        esquema: 2,
      });
      const leidas = yield* Effect.flatMap(AlmacenLocal, (a) => a.leer("punto-elegido")).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.deepStrictEqual(leidas, [buena]);
    }),
  );

  it.effect("los ajustes empiezan con el modo estudiante apagado y se recuerdan al volver", () =>
    Effect.gen(function* () {
      const fabrica = new IDBFactory();
      const primera = yield* Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.isFalse(primera.modoEstudiante);
      yield* Effect.flatMap(AlmacenLocal, (a) =>
        a.actualizarAjustes((actuales) => ({ ...actuales, modoEstudiante: true })),
      ).pipe(Effect.provide(almacen(fabrica)));
      const despues = yield* Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.isTrue(despues.modoEstudiante);
    }),
  );

  it.effect(
    "un ajuste guardado de una función que ya no existe se ignora al leer y al guardar",
    () =>
      Effect.gen(function* () {
        const fabrica = new IDBFactory();
        // El almacén crea la base; después se escribe la fila como la dejó una versión anterior, con
        // el ajuste de una función retirada.
        yield* Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes).pipe(
          Effect.provide(almacen(fabrica)),
        );
        yield* Effect.callback<void>((reanudar) => {
          const apertura = fabrica.open("celda");
          apertura.addEventListener("success", () => {
            const tx = apertura.result.transaction("ajustes", "readwrite");
            tx.objectStore("ajustes").put(
              {
                esquema: 1,
                modoEstudiante: true,
                vistaAgrupada: true,
                funcionRetirada: true,
              },
              "dispositivo",
            );
            tx.addEventListener("complete", () => {
              apertura.result.close();
              reanudar(Effect.void);
            });
          });
        });
        const leidos = yield* Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes).pipe(
          Effect.provide(almacen(fabrica)),
        );
        // Lo demás se lee como estaba.
        assert.deepStrictEqual(leidos, { esquema: 1, modoEstudiante: true, vistaAgrupada: true });
        yield* Effect.flatMap(AlmacenLocal, (a) =>
          a.actualizarAjustes((actuales) => ({ ...actuales, modoEstudiante: false })),
        ).pipe(Effect.provide(almacen(fabrica)));
        const guardados = yield* Effect.callback<unknown>((reanudar) => {
          const apertura = fabrica.open("celda");
          apertura.addEventListener("success", () => {
            const peticion = apertura.result
              .transaction("ajustes", "readonly")
              .objectStore("ajustes")
              .get("dispositivo");
            peticion.addEventListener("success", () => {
              apertura.result.close();
              reanudar(Effect.succeed(peticion.result));
            });
          });
        });
        assert.deepStrictEqual(guardados, {
          esquema: 1,
          modoEstudiante: false,
          vistaAgrupada: true,
        });
      }),
  );

  it.effect("al pasar a la base con ajustes, el punto guardado por la versión anterior sigue", () =>
    Effect.gen(function* () {
      const fabrica = new IDBFactory();
      const fila = {
        ...EN_EL_MAPA,
        id: "0f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f",
        creada: MEDIODIA,
      };
      yield* Effect.callback<void>((reanudar) => {
        const apertura = fabrica.open("celda", 1);
        apertura.addEventListener("upgradeneeded", () => {
          apertura.result
            .createObjectStore("aportaciones", { keyPath: "id" })
            .createIndex("tipo", "tipo");
        });
        apertura.addEventListener("success", () => {
          const tx = apertura.result.transaction("aportaciones", "readwrite");
          tx.objectStore("aportaciones").put(fila);
          tx.addEventListener("complete", () => {
            apertura.result.close();
            reanudar(Effect.void);
          });
        });
      });
      const aportaciones = yield* Effect.flatMap(AlmacenLocal, (a) => a.leer("punto-elegido")).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.deepStrictEqual(aportaciones, [fila]);
      const ajustes = yield* Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes).pipe(
        Effect.provide(almacen(fabrica)),
      );
      assert.isFalse(ajustes.modoEstudiante);
    }),
  );

  it.effect("sin IndexedDB, cada operación dice que el dispositivo no deja guardar", () =>
    Effect.gen(function* () {
      const aportaciones = yield* AlmacenLocal;
      const error = yield* Effect.flip(guardar(EN_EL_MAPA));
      assert.strictEqual(error._tag, "AlmacenNoDisponible");
      assert.match(error.motivo, /IndexedDB/u);
      yield* Effect.flip(aportaciones.leer("punto-elegido"));
      yield* Effect.flip(aportaciones.leerAjustes);
    }).pipe(Effect.provide(almacen(undefined))),
  );

  it.effect(
    "tras quedar bloqueada la subida de versión por otra pestaña, se recupera al cerrarse",
    () => {
      const fabrica = new IDBFactory();
      return Effect.gen(function* () {
        // Otra pestaña mantiene abierta la versión 2 de la base.
        const antigua = yield* Effect.callback<IDBDatabase>((reanudar) => {
          const apertura = fabrica.open("celda", 2);
          apertura.addEventListener("upgradeneeded", () => {
            apertura.result
              .createObjectStore("aportaciones", { keyPath: "id" })
              .createIndex("tipo", "tipo");
            apertura.result.createObjectStore("ajustes");
          });
          apertura.addEventListener("success", () => reanudar(Effect.succeed(apertura.result)));
        });

        const aportaciones = yield* AlmacenLocal;
        const bloqueado = yield* Effect.flip(aportaciones.leer("punto-elegido"));
        assert.strictEqual(bloqueado._tag, "AlmacenNoDisponible");
        assert.match(bloqueado.motivo, /versión anterior/u);

        // Al cerrarse la pestaña vieja, el mismo servicio reintenta la apertura y guarda bien.
        antigua.close();
        const guardada = yield* guardar(EN_EL_MAPA);
        assert.deepStrictEqual(yield* aportaciones.leer("punto-elegido"), [guardada]);
      }).pipe(Effect.provide(almacen(fabrica)));
    },
  );

  it.effect("suelta la conexión ante versionchange para no bloquear una pestaña más nueva", () => {
    const fabrica = new IDBFactory();
    return Effect.gen(function* () {
      const aportaciones = yield* AlmacenLocal;
      yield* aportaciones.leerAjustes;
      // Otra pestaña pide la versión 4: la conexión abierta debe cerrarse y dejarla pasar.
      const nueva = yield* Effect.callback<IDBDatabase, string>((reanudar) => {
        const apertura = fabrica.open("celda", 4);
        apertura.addEventListener("blocked", () => reanudar(Effect.fail("bloqueada")));
        apertura.addEventListener("success", () => reanudar(Effect.succeed(apertura.result)));
      });
      assert.strictEqual(nueva.version, 4);
      nueva.close();
    }).pipe(Effect.provide(almacen(fabrica)));
  });

  it.effect("dos pestañas que cambian ajustes distintos no se pisan entre sí", () =>
    Effect.gen(function* () {
      const fabrica = new IDBFactory();
      const pestanaA = yield* Effect.service(AlmacenLocal).pipe(Effect.provide(almacen(fabrica)));
      const pestanaB = yield* Effect.service(AlmacenLocal).pipe(Effect.provide(almacen(fabrica)));
      yield* pestanaA.leerAjustes;
      yield* pestanaB.leerAjustes;
      yield* pestanaA.actualizarAjustes((actuales) => ({ ...actuales, modoEstudiante: true }));
      const trasB = yield* pestanaB.actualizarAjustes((actuales) => ({
        ...actuales,
        vistaAgrupada: true,
      }));
      assert.isTrue(trasB.modoEstudiante);
      assert.isTrue(trasB.vistaAgrupada);
      const finales = yield* pestanaA.leerAjustes;
      assert.deepStrictEqual(finales, {
        esquema: 1,
        modoEstudiante: true,
        vistaAgrupada: true,
      });
    }),
  );
});

describe("AlmacenLocal: lo que el dispositivo sabe del buzón", () => {
  it.effect(
    "guarda varias aportaciones del mismo tipo y sustituye la del mismo identificador",
    () =>
      Effect.gen(function* () {
        const aportaciones = yield* AlmacenLocal;
        const primera = yield* nuevaAportacion(EN_EL_MAPA);
        const segunda = yield* nuevaAportacion(BUSCADO);
        yield* aportaciones.guardar(primera);
        yield* aportaciones.guardar(segunda);
        yield* aportaciones.guardar({ ...primera, origen: "busqueda" });
        const leidas = yield* aportaciones.leer("punto-elegido");
        assert.deepStrictEqual(
          leidas.map((a) => [a.id, a.origen]),
          [
            [primera.id, "busqueda"],
            [segunda.id, "busqueda"],
          ],
        );
      }).pipe(Effect.provide(almacen(new IDBFactory()))),
  );

  it.effect("apunta qué se ha compartido y guarda y olvida la identidad", () =>
    Effect.gen(function* () {
      const aportaciones = yield* AlmacenLocal;
      assert.deepStrictEqual(yield* aportaciones.leerCompartidas, new Map());
      assert.isTrue(Option.isNone(yield* aportaciones.leerIdentidad));
      yield* aportaciones.guardarIdentidad(Option.some("id.firma"));
      yield* aportaciones.apuntarCompartida("a", MEDIODIA);
      yield* aportaciones.apuntarCompartida("b", MEDIODIA + 1);
      assert.deepStrictEqual(
        yield* aportaciones.leerCompartidas,
        new Map([
          ["a", MEDIODIA],
          ["b", MEDIODIA + 1],
        ]),
      );
      assert.deepStrictEqual(yield* aportaciones.leerIdentidad, Option.some("id.firma"));
      yield* aportaciones.guardarIdentidad(Option.none());
      assert.isTrue(Option.isNone(yield* aportaciones.leerIdentidad));
      assert.strictEqual((yield* aportaciones.leerCompartidas).size, 2);
    }).pipe(Effect.provide(almacen(new IDBFactory()))),
  );
});

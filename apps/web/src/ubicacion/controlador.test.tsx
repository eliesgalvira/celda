import type { Aportacion } from "@celda/dominio/aportacion";
import { assert, describe, it } from "@effect/vitest";
import { render, waitFor } from "@solidjs/testing-library";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { flush } from "solid-js";

import { capaDePrueba } from "../capa/pruebas.ts";
import { ProveedorDeDatos, usarDatos } from "../datos.tsx";
import { fichasDePrueba } from "../ficha/pruebas.ts";
import { AlmacenLocal } from "./almacen.ts";
import { type ControlUbicacion, crearUbicacion } from "./controlador.ts";
import { almacenDePrueba, ubicacionDePrueba } from "./pruebas.ts";

const esperar = async (condicion: () => void) => {
  flush();
  await waitFor(() => {
    flush();
    condicion();
  });
};

const PUNTO_A = { longitud: 2.1128, latitud: 41.3903 } as const;
const PUNTO_B = { longitud: 2.1744, latitud: 41.4036 } as const;

function Sonda(props: { readonly alMontar: (control: ControlUbicacion) => void }) {
  const control = crearUbicacion(usarDatos());
  props.alMontar(control);
  return null;
}

/** Almacén de prueba cuyas escrituras `sustituir` se retienen hasta que la prueba las suelta. */
const almacenPausable = () => {
  const base = almacenDePrueba();
  const pausas: Array<() => void> = [];
  const operaciones: Array<string> = [];
  const capa = Layer.effect(
    AlmacenLocal,
    Effect.gen(function* () {
      const servicio = yield* AlmacenLocal;
      return AlmacenLocal.of({
        ...servicio,
        sustituir: (aportacion: Aportacion) =>
          Effect.gen(function* () {
            operaciones.push(`sustituir:${aportacion.id}`);
            yield* Effect.callback<void>((reanudar) => {
              pausas.push(() => reanudar(Effect.void));
            });
            yield* servicio.sustituir(aportacion);
          }),
        borrar: (tipo) =>
          Effect.gen(function* () {
            operaciones.push(`borrar:${tipo}`);
            yield* servicio.borrar(tipo);
          }),
      });
    }),
  ).pipe(Layer.provide(base.capa));
  return {
    capa,
    guardadas: base.guardadas,
    operaciones: () => operaciones,
    pausadas: () => pausas.length,
    soltarPrimera: () => {
      const siguiente = pausas.shift();
      siguiente?.();
    },
  };
};

const montar = () => {
  const almacen = almacenPausable();
  const entorno = ubicacionDePrueba();
  let control: ControlUbicacion | undefined;
  const { unmount } = render(() => (
    <ProveedorDeDatos
      servicios={Layer.mergeAll(
        entorno.capa,
        capaDePrueba([]),
        fichasDePrueba().capa,
        almacen.capa,
      )}
    >
      <Sonda
        alMontar={(c) => {
          control = c;
        }}
      />
    </ProveedorDeDatos>
  ));
  assert.isDefined(control);
  return { almacen, control, unmount };
};

describe("crearUbicacion: serialización con IndexedDB", () => {
  it("un elegir(A) lento no resucita el punto en IndexedDB después de quitar()", async () => {
    const { almacen, control, unmount } = montar();

    await esperar(() => assert.isTrue(control.puntoGuardadoLeido()));

    control.elegirEnMapa();
    flush();
    control.elegir(PUNTO_A, "mapa");
    await esperar(() => {
      assert.strictEqual(control.ubicacion().estado.tipo, "elegida");
      assert.strictEqual(almacen.pausadas(), 1);
    });

    // Mientras `sustituir(A)` sigue en vuelo, la persona quita el punto.
    control.quitar();
    flush();
    assert.strictEqual(control.ubicacion().estado.tipo, "ninguna");

    // Al terminar `sustituir(A)`, `borrar` corre detrás y el almacén queda vacío.
    almacen.soltarPrimera();
    await esperar(() => {
      assert.deepStrictEqual(almacen.operaciones().slice(-1), ["borrar:punto-elegido"]);
      assert.deepStrictEqual(almacen.guardadas(), []);
      assert.strictEqual(control.ubicacion().estado.tipo, "ninguna");
    });

    unmount();
  });

  it("elegir(B) mientras elegir(A) sigue escribiendo deja B persistido, no A", async () => {
    const { almacen, control, unmount } = montar();

    await esperar(() => assert.isTrue(control.puntoGuardadoLeido()));

    control.elegirEnMapa();
    flush();
    control.elegir(PUNTO_A, "mapa");
    await esperar(() => assert.strictEqual(almacen.pausadas(), 1));

    control.elegir(PUNTO_B, "mapa");
    await esperar(() => {
      const estado = control.ubicacion().estado;
      assert.strictEqual(estado.tipo, "elegida");
      if (estado.tipo === "elegida") {
        assert.deepStrictEqual(estado.punto.posicion, PUNTO_B);
      }
    });

    // Suelta A, luego suelta B.
    almacen.soltarPrimera();
    await esperar(() => assert.strictEqual(almacen.pausadas(), 1));
    almacen.soltarPrimera();
    await esperar(() => {
      const guardadas = almacen.guardadas();
      assert.lengthOf(guardadas, 1);
      const [unica] = guardadas;
      assert.isDefined(unica);
      assert.strictEqual(unica.tipo, "punto-elegido");
      if (unica.tipo === "punto-elegido") {
        assert.deepStrictEqual(unica.posicion, PUNTO_B);
      }
    });

    unmount();
  });
});

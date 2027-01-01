import { assert, describe, it } from "@effect/vitest";
import { render, waitFor } from "@solidjs/testing-library";
import * as Layer from "effect/Layer";
import { flush } from "solid-js";
import { IDBFactory } from "fake-indexeddb";

import { capaDePrueba } from "../capa/pruebas.ts";
import { ProveedorDeDatos, usarDatos } from "../datos.tsx";
import { fichasDePrueba } from "../ficha/pruebas.ts";
import { almacenEnIndexedDb } from "../ubicacion/almacen.ts";
import { ubicacionDePrueba } from "../ubicacion/pruebas.ts";
import { type ControlAjustes, crearAjustes } from "./ajustes.ts";

const esperar = async (condicion: () => void) => {
  flush();
  await waitFor(() => {
    flush();
    condicion();
  });
};

function Sonda(props: { readonly alMontar: (control: ControlAjustes) => void }) {
  const control = crearAjustes(usarDatos());
  props.alMontar(control);
  return null;
}

const montarPestana = (fabrica: IDBFactory) => {
  const almacen = almacenEnIndexedDb(fabrica);
  const base = ubicacionDePrueba();
  let control: ControlAjustes | undefined;
  const { unmount } = render(() => (
    <ProveedorDeDatos
      servicios={Layer.mergeAll(base.capa, capaDePrueba([]), fichasDePrueba().capa, almacen)}
    >
      <Sonda
        alMontar={(c) => {
          control = c;
        }}
      />
    </ProveedorDeDatos>
  ));
  assert.isDefined(control);
  return { control, unmount };
};

describe("crearAjustes entre pestañas", () => {
  it("cambiar el modo estudiante en una pestaña y la vista agrupada en otra conserva ambos", async () => {
    const fabrica = new IDBFactory();
    const pestanaA = montarPestana(fabrica);
    const pestanaB = montarPestana(fabrica);

    await esperar(() => {
      assert.isTrue(pestanaA.control.leidos());
      assert.isTrue(pestanaB.control.leidos());
    });

    pestanaA.control.cambiarModoEstudiante(true);
    await esperar(() => {
      assert.isTrue(pestanaA.control.ajustes().modoEstudiante);
      assert.isFalse(pestanaA.control.sinGuardar());
    });

    pestanaB.control.cambiarVistaAgrupada(true);
    await esperar(() => {
      assert.isTrue(pestanaB.control.ajustes().vistaAgrupada);
      assert.isTrue(pestanaB.control.ajustes().modoEstudiante);
      assert.isFalse(pestanaB.control.sinGuardar());
    });

    // Una tercera pestaña que abre ahora lee ambos ajustes intactos.
    const pestanaC = montarPestana(fabrica);
    await esperar(() => {
      assert.isTrue(pestanaC.control.leidos());
      assert.isTrue(pestanaC.control.ajustes().modoEstudiante);
      assert.isTrue(pestanaC.control.ajustes().vistaAgrupada);
    });

    pestanaA.unmount();
    pestanaB.unmount();
    pestanaC.unmount();
  });
});

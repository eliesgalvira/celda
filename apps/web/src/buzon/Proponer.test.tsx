import type { AportacionCompartible } from "@celda/dominio/aportacion";
import { assert, describe, it } from "@effect/vitest";
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { flush } from "solid-js";

import { capaDePrueba } from "../capa/pruebas.ts";
import { ProveedorDeDatos, usarDatos } from "../datos.tsx";
import { fichasDePrueba } from "../ficha/pruebas.ts";
import { crearUbicacion, UbicacionContexto } from "../ubicacion/controlador.ts";
import { ubicacionDePrueba } from "../ubicacion/pruebas.ts";
import { Proponer } from "./Proponer.tsx";
import { type BuzonRemoto, BuzonSinRespuesta, sincronizacionCon } from "./sincronizacion.ts";

const esperar = async (condicion: () => void) => {
  flush();
  await waitFor(() => {
    flush();
    condicion();
  });
};

const EMPLAZAMIENTO = {
  clave: "movistar-0802532",
  posicion: { longitud: 2.113628, latitud: 41.388344 },
  companias: ["movistar"] as const,
};

function ConUbicacion(props: { readonly alSalir: () => void }) {
  const ubicacion = crearUbicacion(usarDatos());
  return (
    <UbicacionContexto value={ubicacion}>
      <Proponer
        emplazamiento={EMPLAZAMIENTO}
        textoSalir="Cancelar"
        alSalir={props.alSalir}
        alElegirPunto={() => undefined}
      />
    </UbicacionContexto>
  );
}

describe("Proponer y PasoCompartir: protección durante el envío", () => {
  it("deshabilita Volver mientras se envía y conserva el mismo id al volver tras un fallo", async () => {
    const idsEnviados: Array<string> = [];
    let resolverEnvio:
      | ((resultado: Effect.Effect<{ readonly nueva: boolean }, BuzonSinRespuesta>) => void)
      | undefined;
    const remoto: BuzonRemoto = {
      pedirIdentidad: Effect.succeed("identidad-1.firma"),
      enviar: (_identidad, aportacion: AportacionCompartible) =>
        Effect.callback<{ readonly nueva: boolean }, BuzonSinRespuesta>((reanudar) => {
          idsEnviados.push(aportacion.id);
          resolverEnvio = reanudar;
        }),
    };

    const entorno = ubicacionDePrueba();
    const servicios = Layer.mergeAll(
      entorno.capa,
      capaDePrueba([]),
      fichasDePrueba().capa,
      sincronizacionCon(Effect.succeed(remoto)).pipe(Layer.provide(entorno.almacen.capa)),
    );

    const { getByRole, queryByRole, unmount } = render(() => (
      <ProveedorDeDatos servicios={servicios}>
        <ConUbicacion alSalir={() => undefined} />
      </ProveedorDeDatos>
    ));

    // Selecciona «Ya no existe» y pasa a la pantalla de confirmación.
    fireEvent.click(getByRole("radio", { name: "Ya no existe" }));
    flush();
    fireEvent.click(getByRole("button", { name: "Revisar y enviar" }));

    await esperar(() => {
      assert.isDefined(queryByRole("button", { name: "Enviar al dominio público" }));
    });

    // Inicia el envío: el botón «Volver» queda deshabilitado mientras dura.
    fireEvent.click(getByRole("button", { name: "Enviar al dominio público" }));
    await esperar(() => {
      assert.lengthOf(idsEnviados, 1);
      const volver = getByRole("button", { name: "Volver" });
      assert.isTrue(volver.hasAttribute("disabled"));
    });

    // Pulsar Volver mientras se envía no desmonta PasoCompartir.
    fireEvent.click(getByRole("button", { name: "Volver" }));
    flush();
    assert.isDefined(queryByRole("button", { name: "Volver" }));
    assert.isNull(queryByRole("button", { name: "Revisar y enviar" }));

    // Falla la red (caso ambiguo donde el buzón podría haber recibido el UUID): Volver se reactiva.
    resolverEnvio?.(Effect.fail(new BuzonSinRespuesta({ motivo: "sin conexión" })));
    await esperar(() => {
      const volver = getByRole("button", { name: "Volver" });
      assert.isFalse(volver.hasAttribute("disabled"));
    });

    // Al volver al formulario y pasar otra vez a revisar, conserva el mismo UUID.
    fireEvent.click(getByRole("button", { name: "Volver" }));
    await esperar(() => {
      assert.isDefined(queryByRole("button", { name: "Revisar y enviar" }));
    });
    fireEvent.click(getByRole("button", { name: "Revisar y enviar" }));
    await esperar(() => {
      assert.isDefined(queryByRole("button", { name: "Enviar al dominio público" }));
    });
    fireEvent.click(getByRole("button", { name: "Enviar al dominio público" }));
    await esperar(() => {
      assert.lengthOf(idsEnviados, 2);
    });
    resolverEnvio?.(Effect.succeed({ nueva: false }));
    await esperar(() => {
      assert.isDefined(queryByRole("button", { name: "Hecho" }));
    });

    assert.strictEqual(idsEnviados[0], idsEnviados[1]);
    unmount();
  });
});

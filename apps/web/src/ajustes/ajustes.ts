import { AJUSTES_INICIALES, type Ajustes, filtroDeAjustes } from "@celda/dominio/ajustes";
import { type FiltroDeCompanias, mismoFiltro } from "@celda/dominio/filtro";
import { recursoFijo } from "@celda/ui/recurso.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as ManagedRuntime from "effect/ManagedRuntime";
import * as Semaphore from "effect/Semaphore";
import { createContext, createMemo, createSignal } from "solid-js";

import type { ServiciosDeDatos } from "../datos.tsx";
import { AlmacenLocal } from "../ubicacion/almacen.ts";

/** Los ajustes del dispositivo para toda la pantalla, y cómo cambiarlos. */
export interface ControlAjustes {
  readonly ajustes: () => Ajustes;
  /** Enciende o apaga el modo estudiante y lo guarda en el dispositivo. */
  readonly cambiarModoEstudiante: (encendido: boolean) => void;
  /** Las compañías que enseña el mapa: vacío, todas (ADR 0026). */
  readonly filtro: () => FiltroDeCompanias;
  /** Cambia las compañías que enseña el mapa y lo guarda en el dispositivo. */
  readonly cambiarFiltro: (filtro: FiltroDeCompanias) => void;
  /** El último cambio no se ha podido guardar: vale hasta cerrar la página. */
  readonly sinGuardar: () => boolean;
  /** Si ya se ha intentado leer lo guardado, haya llegado o no. */
  readonly leidos: () => boolean;
  /** Pasa a la vista agrupada, o vuelve a la de puntos, y lo guarda en el dispositivo (ADR 0028). */
  readonly cambiarVistaAgrupada: (agrupada: boolean) => void;
}

export const AjustesContexto = createContext<ControlAjustes>();

/**
 * Los ajustes guardados en el dispositivo. Empiezan con los iniciales (el modo estudiante
 * apagado) y, en cuanto se leen, pasan a los guardados. Si no se pueden leer, se quedan los
 * iniciales: nadie ve el modo estudiante sin haberlo encendido.
 */
export const crearAjustes = (
  runtime: ManagedRuntime.ManagedRuntime<ServiciosDeDatos, never>,
): ControlAjustes => {
  const [ajustes, setAjustes] = createSignal<Ajustes>(AJUSTES_INICIALES);
  const [sinGuardar, setSinGuardar] = createSignal(false);
  const [leidos, setLeidos] = createSignal(false);
  // Un cambio hecho antes de que llegue la lectura manda sobre ella.
  let cambiados = false;
  let revision = 0;
  let vivo = true;
  const turno = Semaphore.makeUnsafe(1);

  recursoFijo("almacen:ajustes", () => {
    const parar = new AbortController();
    void runtime
      .runPromiseExit(
        Effect.flatMap(AlmacenLocal, (a) => a.leerAjustes),
        { signal: parar.signal },
      )
      .then((salida) => {
        if (!vivo) return;
        if (Exit.isSuccess(salida) && !cambiados) setAjustes(salida.value);
        setLeidos(true);
      });
    return () => {
      vivo = false;
      parar.abort();
    };
  });

  /**
   * Aplica un cambio parcial a los ajustes, serializado en esta pestaña y en una sola transacción
   * de IndexedDB para no pisar lo que otra pestaña haya cambiado. Si no se guarda, vale hasta
   * cerrar la página.
   */
  const cambiar = (aplicar: (actuales: Ajustes) => Ajustes) => {
    cambiados = true;
    const propia = (revision += 1);
    setAjustes(aplicar);
    void runtime
      .runPromiseExit(
        turno.withPermits(1)(Effect.flatMap(AlmacenLocal, (a) => a.actualizarAjustes(aplicar))),
      )
      .then((salida) => {
        if (!vivo || propia !== revision) return;
        if (Exit.isSuccess(salida)) {
          setAjustes(salida.value);
          setSinGuardar(false);
        } else {
          setSinGuardar(true);
        }
      });
  };
  const filtro = createMemo(() => filtroDeAjustes(ajustes()), { equals: mismoFiltro });

  return {
    ajustes,
    cambiarModoEstudiante: (encendido) =>
      cambiar((actuales) => ({ ...actuales, modoEstudiante: encendido })),
    filtro,
    cambiarFiltro: (nuevo) => {
      if (mismoFiltro(nuevo, filtro())) return;
      const companias = [...nuevo];
      cambiar((actuales) => ({ ...actuales, companias }));
    },
    sinGuardar,
    leidos,
    cambiarVistaAgrupada: (agrupada) => {
      if ((ajustes().vistaAgrupada === true) === agrupada) return;
      cambiar((actuales) => ({ ...actuales, vistaAgrupada: agrupada }));
    },
  };
};

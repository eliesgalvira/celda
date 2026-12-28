import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";

import { BotonCerrar } from "../Boton.tsx";
import { recursoFijo } from "../recurso.ts";
import {
  type AlturaHoja,
  alturaConTecla,
  alturaTrasToque,
  altoDuranteArrastre,
  CONSULTA_DE_LA_HOJA,
  type Dueno,
  duenoDelGesto,
  esArrastre,
  type Muestra,
  paradaTrasArrastre,
  pixelesDeAltura,
  velocidadAlSoltar,
} from "./hoja.ts";

interface Gesto {
  readonly puntero: number;
  readonly inicioX: number;
  readonly inicioY: number;
  readonly inicioAlto: number;
  readonly enElTirador: boolean;
  readonly desplazado: boolean;
  /** De quién es, por hacia dónde va. Puede cambiar hasta que se mueve bastante para arrastrar. */
  dueno: Dueno | undefined;
  /** Ya no es un toque: arrastra la hoja. */
  arrastrando: boolean;
  alto: number;
  readonly muestras: Array<Muestra>;
}

export interface PanelEmplazamientoProps {
  /** Nombre accesible del panel. */
  readonly nombre: string;
  /** Altura de la hoja en el móvil. En escritorio el panel ocupa todo el alto. */
  readonly altura: AlturaHoja;
  readonly alCambiarAltura: (altura: AlturaHoja) => void;
  readonly alCerrar: () => void;
  /**
   * En escritorio, la columna de la ficha (27rem) o la del ejercicio, más ancha para que quepa su
   * tabla. Si es `ancho`, `DisposicionMapa` también lleva `panelAncho`.
   */
  readonly ancho?: "normal" | "ancho";
  readonly children: JSX.Element;
}

/**
 * El panel del emplazamiento: una columna a la izquierda en escritorio y una hoja inferior con
 * tres alturas en el móvil (historia 21). La hoja se cambia arrastrándola, tocando el tirador o
 * con las flechas del teclado. La cierran arrastrarla hasta abajo, la ✕ y Escape. Al abrirse se
 * lleva el foco y al cerrarse lo devuelve a donde estaba, normalmente el marcador.
 *
 * Arriba va una franja que no se desplaza, con la ✕ a la derecha y, en el móvil, el tirador debajo
 * de ella. Así la ✕ nunca tapa la ficha al desplazarla.
 *
 * El arrastre es de la hoja entera, no del tirador: el dedo puede empezar en cualquier parte, y
 * `duenoDelGesto` decide con el primer movimiento si arrastra la hoja o desplaza el contenido. Si es
 * de la hoja, el panel captura el puntero y cancela el `touchmove`. Hacen falta las dos cosas: con
 * la captura, el `click` de después de un arrastre con ratón no es del tirador; y sin cancelar,
 * Chromium toma el final del gesto por un lanzamiento, aunque haya `touch-action: none`, y se come
 * el toque siguiente, que solía ser el de la ✕.
 *
 * La sombra es `box-shadow` y no un filtro. Con `filter` en un antepasado, Chromium no recorta por el
 * desplazamiento las secciones con `content-visibility` al decidir qué se ha tocado: con la ficha
 * desplazada, lo que ya no se veía tapaba la ✕ y el mapa de encima de la hoja.
 */
export function PanelEmplazamiento(props: PanelEmplazamientoProps) {
  const [altoVentana, setAltoVentana] = createSignal(window.innerHeight);
  /** Alto mientras el dedo arrastra; sin arrastre, el de la altura elegida. */
  const [arrastre, setArrastre] = createSignal<number>();
  let panel: HTMLElement | undefined;
  let tirador: HTMLElement | undefined;
  let cuerpo: HTMLElement | undefined;
  let gesto: Gesto | undefined;

  recursoFijo("panel:ventana", () => {
    const medir = () => setAltoVentana(window.innerHeight);
    window.addEventListener("resize", medir);
    const previo = document.activeElement;
    panel?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("resize", medir);
      const perdido =
        document.activeElement === document.body || panel?.contains(document.activeElement);
      if (perdido === true && previo instanceof HTMLElement && previo.isConnected) {
        previo.focus({ preventScroll: true });
      }
    };
  });

  const cambiarAltura = (altura: AlturaHoja) => {
    // El resumen no se desplaza: al bajar a él con la ficha desplazada se quedaría a medias.
    if (altura === "resumen" && cuerpo !== undefined) cuerpo.scrollTop = 0;
    props.alCambiarAltura(altura);
  };

  /** Si lo que hay bajo el dedo, hasta el panel, está desplazado hacia abajo. */
  const estaDesplazado = (desde: Element): boolean => {
    for (let e: Element | null = desde; e !== null && e !== panel; e = e.parentElement) {
      if (e.scrollTop > 0) return true;
    }
    return false;
  };

  const empezar = (evento: PointerEvent) => {
    const { target } = evento;
    if (!evento.isPrimary || evento.button !== 0 || !(target instanceof Element)) return;
    if (!window.matchMedia(CONSULTA_DE_LA_HOJA).matches) return;
    // Un diálogo abierto desde la ficha es hijo del panel en el DOM, pero va por encima de él.
    if (target.closest("dialog") !== null) return;
    const enElTirador = tirador?.contains(target) === true;
    if (evento.pointerType === "mouse") {
      // Con el ratón, arrastrar sobre el contenido selecciona texto.
      if (!enElTirador) return;
      // El dedo ya captura lo que toca; el ratón, no, y sale del tirador en el primer movimiento.
      tirador?.setPointerCapture(evento.pointerId);
    }
    const alto = panel?.getBoundingClientRect().height ?? 0;
    gesto = {
      puntero: evento.pointerId,
      inicioX: evento.clientX,
      inicioY: evento.clientY,
      inicioAlto: alto,
      enElTirador,
      desplazado: estaDesplazado(target),
      dueno: undefined,
      arrastrando: false,
      alto,
      muestras: [{ y: evento.clientY, t: evento.timeStamp }],
    };
  };

  const mover = (evento: PointerEvent) => {
    const actual = gesto;
    if (actual?.puntero !== evento.pointerId) return;
    const dx = evento.clientX - actual.inicioX;
    const dy = evento.clientY - actual.inicioY;
    if (!actual.arrastrando) {
      actual.dueno = duenoDelGesto({
        dx,
        dy,
        enElTirador: actual.enElTirador,
        desplazado: actual.desplazado,
        altura: props.altura,
      });
      if (!esArrastre({ dx, dy })) return;
      if (actual.dueno === "contenido") {
        gesto = undefined;
        return;
      }
      actual.arrastrando = true;
      panel?.setPointerCapture(evento.pointerId);
    }
    actual.muestras.push({ y: evento.clientY, t: evento.timeStamp });
    actual.alto = altoDuranteArrastre(actual.inicioAlto, -dy, altoVentana());
    setArrastre(actual.alto);
  };

  /**
   * El `pointermove` llega antes que su `touchmove`, así que ya se sabe de quién es el gesto. Se
   * cancela desde el primero, sin esperar a que sea un arrastre: si el navegador empieza a desplazar,
   * ya no lo suelta.
   */
  const reclamar = (evento: TouchEvent) => {
    if (gesto?.dueno === "hoja") evento.preventDefault();
  };

  const soltar = (evento: PointerEvent) => {
    if (gesto?.puntero !== evento.pointerId) return;
    const acabado = gesto;
    gesto = undefined;
    if (!acabado.arrastrando) return;
    setArrastre(undefined);
    const parada = paradaTrasArrastre({
      pixeles: acabado.alto,
      velocidad: velocidadAlSoltar(acabado.muestras, evento.timeStamp),
      altoVentana: altoVentana(),
    });
    if (parada === "cerrada") props.alCerrar();
    else cambiarAltura(parada);
  };

  /** El sistema se queda con el gesto: la hoja vuelve a donde estaba. */
  const cancelar = (evento: PointerEvent) => {
    if (gesto?.puntero !== evento.pointerId) return;
    gesto = undefined;
    setArrastre(undefined);
  };

  /** Escape cierra el panel desde cualquier control de dentro. */
  const cerrarConEscape = (evento: KeyboardEvent) => {
    if (evento.key === "Escape") {
      evento.stopPropagation();
      props.alCerrar();
    }
  };

  return (
    <aside
      ref={(elemento) => {
        panel = elemento;
        // Con escuchadores y no con `onKeyDown`: el panel no es un control, solo recoge el Escape y
        // los gestos de lo que tiene dentro.
        elemento.addEventListener("keydown", cerrarConEscape);
        elemento.addEventListener("pointerdown", empezar);
        elemento.addEventListener("pointermove", mover);
        elemento.addEventListener("pointerup", soltar);
        elemento.addEventListener("pointercancel", cancelar);
        elemento.addEventListener("touchmove", reclamar, { passive: false });
      }}
      tabindex="-1"
      aria-label={props.nombre}
      data-altura={props.altura}
      data-ancho={props.ancho ?? "normal"}
      data-arrastrando={arrastre() === undefined ? undefined : ""}
      style={{ "--alto-hoja": `${arrastre() ?? pixelesDeAltura(props.altura, altoVentana())}px` }}
      class={
        "group/panel fixed z-30 flex flex-col bg-superficie font-texto text-tinta outline-none shadow-panel " +
        "max-md:inset-x-0 max-md:bottom-0 max-md:h-(--alto-hoja) max-md:transition-[height] max-md:duration-300 " +
        "max-md:ease-out max-md:data-arrastrando:transition-none motion-reduce:transition-none " +
        "md:inset-y-0 md:left-0 md:w-[27rem] md:data-[ancho=ancho]:w-[min(46rem,calc(100vw-8rem))]"
      }
    >
      <div class="relative flex min-h-11 shrink-0 justify-end bg-superficie-alta pr-1 md:pr-2">
        <button
          ref={(elemento) => {
            tirador = elemento;
          }}
          type="button"
          title="Arrastra o toca para cambiar la altura de la ficha"
          class={
            "absolute inset-0 flex cursor-grab flex-col items-center justify-center gap-1 touch-none select-none " +
            "active:cursor-grabbing md:hidden"
          }
          onClick={() => cambiarAltura(alturaTrasToque(props.altura))}
          onKeyDown={(evento) => {
            const nueva = alturaConTecla(props.altura, evento.key);
            if (nueva !== undefined) {
              evento.preventDefault();
              cambiarAltura(nueva);
            }
          }}
        >
          <span aria-hidden="true" class="h-1.5 w-11 rounded-full bg-linea-fuerte" />
          <span class="font-mono text-[11px] leading-none text-tinta-suave">
            {props.altura === "completa" ? "Ver menos" : "Ver más"}
          </span>
        </button>
        <div class="relative">
          <BotonCerrar alCerrar={() => props.alCerrar()} />
        </div>
      </div>

      <div
        ref={(elemento) => {
          cuerpo = elemento;
        }}
        class={
          "min-h-0 flex-1 overflow-y-auto overscroll-contain " +
          "max-md:group-data-[altura=resumen]/panel:touch-pan-x max-md:group-data-[altura=resumen]/panel:overflow-hidden"
        }
      >
        {props.children}
      </div>
    </aside>
  );
}

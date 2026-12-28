// La prueba no usa Effect: Playwright es de promesas y el script corre con Node tal cual.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { type Browser, type CDPSession, chromium, devices, type Page } from "playwright-core";

import { type CapaSintetica, escribirCapaSintetica } from "./capaSintetica.ts";
import { esperarVistaInicial } from "./mapa.ts";
import { contestarEnLocal, SIN_RED } from "./red.ts";
import { servirSitio, type Sitio } from "./sitio.ts";

/**
 * Prueba de la hoja de la ficha en un móvil: cada forma de cerrarla y de moverla, con eventos
 * táctiles de verdad (`Input.dispatchTouchEvent`). Va en Chromium y no en happy-dom porque lo que
 * falla está en el navegador: quién se queda el gesto, si el panel se desplaza y si, tras lanzar la
 * hoja, el toque siguiente sigue siendo un `click`. Ver «Panel del emplazamiento» en
 * docs/patterns/ui.md.
 *
 *   pnpm run hoja [--web ../../apps/web/dist] [--chromium <ruta>]
 */

const { values: opciones } = NodeUtil.parseArgs({
  // pnpm pasa el `--` de `pnpm run hoja -- --web …`.
  args: process.argv.slice(2).filter((argumento) => argumento !== "--"),
  options: {
    web: { type: "string", default: "../../apps/web/dist" },
    chromium: { type: "string", default: process.env.CELDA_CHROMIUM ?? "/usr/bin/chromium" },
  },
});

const VENTANA = { width: 390, height: 844 };
/** Lejos de la ✕ y de los botones de la cabecera. */
const X_DEL_DEDO = 150;
/** Más que la transición de la hoja (300 ms). */
const ASENTARSE_MS = 450;

const pausa = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/** Un móvil con la ficha del emplazamiento central abierta en el resumen. */
interface Movil {
  readonly pagina: Page;
  /** Un toque; con `temblor`, el dedo baja esos px antes de levantarse. */
  readonly tocar: (x: number, y: number, temblor?: number) => Promise<void>;
  /** Arrastra el dedo `dy` px desde `y`. Lo suelta en marcha o, con `parar`, tras pararse. */
  readonly arrastrar: (y: number, dy: number, parar?: boolean) => Promise<void>;
  /** Toca la ✕ del panel, sin esperar a que nada se asiente. */
  readonly tocarCerrar: () => Promise<void>;
  /** Dónde empieza la hoja, en px desde arriba, o `undefined` si está cerrada. */
  readonly arriba: () => Promise<number | undefined>;
  readonly altura: () => Promise<string | undefined>;
  /** Cuánto se ha desplazado el contenido del panel. */
  readonly desplazado: () => Promise<number>;
  /**
   * Desplaza el contenido de principio a fin y cuenta los sitios de fuera de él, en la franja de la
   * ✕ y en el mapa de encima, donde un toque caería en contenido que ya no se ve.
   */
  readonly toquesPerdidos: () => Promise<number>;
}

const manejar = (pagina: Page, cdp: CDPSession): Movil => {
  const panel = pagina.getByRole("complementary", { name: "Ficha del emplazamiento" });
  // Cada evento lleva la hora en que se movió el dedo, como los de una pantalla táctil. Sin GPU los
  // fotogramas tardan, y con la hora de llegada un lanzamiento parecería lento.
  const dedo = (
    type: "touchStart" | "touchMove" | "touchEnd",
    x: number,
    y: number,
    hora = Date.now(),
  ) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }],
      timestamp: hora / 1000,
    });
  const tocar = async (x: number, y: number, temblor = 0) => {
    await dedo("touchStart", x, y);
    await pausa(40);
    if (temblor > 0) await dedo("touchMove", x, y + temblor);
    await dedo("touchEnd", x, y + temblor);
  };
  return {
    pagina,
    tocar,
    arrastrar: async (y, dy, parar = false) => {
      const pasos = 6;
      const paso = 12;
      const desde = Date.now();
      await dedo("touchStart", X_DEL_DEDO, y, desde);
      // Como un dedo de verdad, el primer movimiento es de un par de píxeles.
      await dedo("touchMove", X_DEL_DEDO, y + 2 * Math.sign(dy), desde + paso / 2);
      for (let i = 1; i <= pasos; i += 1) {
        await dedo("touchMove", X_DEL_DEDO, y + (dy * i) / pasos, desde + i * paso);
      }
      const hasta = desde + (pasos + 1) * paso;
      await dedo("touchEnd", X_DEL_DEDO, y + dy, parar ? hasta + 300 : hasta);
    },
    tocarCerrar: async () => {
      const caja = await panel.getByRole("button", { name: "Cerrar" }).first().boundingBox();
      if (caja !== null) await tocar(caja.x + caja.width / 2, caja.y + caja.height / 2);
    },
    arriba: async () => ((await panel.count()) === 0 ? undefined : (await panel.boundingBox())?.y),
    altura: async () =>
      (await panel.count()) === 0
        ? undefined
        : ((await panel.getAttribute("data-altura")) ?? undefined),
    desplazado: () =>
      panel.evaluate((elemento) => (elemento.lastElementChild ?? elemento).scrollTop),
    toquesPerdidos: () =>
      panel.evaluate(async (elemento) => {
        const contenido = elemento.lastElementChild ?? elemento;
        const { top, right } = contenido.getBoundingClientRect();
        let perdidos = 0;
        for (let y = 0; y <= contenido.scrollHeight - contenido.clientHeight; y += 40) {
          contenido.scrollTop = y;
          await new Promise((pintado) =>
            requestAnimationFrame(() => requestAnimationFrame(pintado)),
          );
          for (let arriba = 22; arriba <= top; arriba += 44) {
            for (const x of [60, right - 26]) {
              if (contenido.contains(document.elementFromPoint(x, top - arriba))) perdidos += 1;
            }
          }
        }
        return perdidos;
      }),
  };
};

/** Lo que se hace con la ficha en el resumen y en qué altura acaba: `undefined` si se cierra. */
interface Caso {
  readonly nombre: string;
  readonly hacer: (movil: Movil) => Promise<void>;
  readonly acaba: "resumen" | "media" | "completa" | undefined;
}

const TIRADOR = 22;
/** Un sitio del contenido, bajo la franja de arriba. */
const CONTENIDO = 100;

const hastaCompleta = async ({ tocar, arriba }: Movil) => {
  for (let i = 0; i < 2; i += 1) {
    await tocar(X_DEL_DEDO, ((await arriba()) ?? 0) + TIRADOR);
    await pausa(ASENTARSE_MS);
  }
};

const CASOS: ReadonlyArray<Caso> = [
  { nombre: "tocar la ✕", hacer: (m) => m.tocarCerrar(), acaba: undefined },
  { nombre: "Escape", hacer: (m) => m.pagina.keyboard.press("Escape"), acaba: undefined },
  { nombre: "tocar el mapa vacío", hacer: (m) => m.tocar(195, 500), acaba: undefined },
  {
    nombre: "tocar la ✕ con un dedo que tiembla",
    hacer: async (m) => {
      const caja = await m.pagina
        .getByRole("complementary", { name: "Ficha del emplazamiento" })
        .getByRole("button", { name: "Cerrar" })
        .first()
        .boundingBox();
      if (caja === null) throw new Error("no hay ✕");
      await m.tocar(caja.x + caja.width / 2, caja.y + caja.height / 2, 7);
    },
    acaba: undefined,
  },
  {
    nombre: "lanzarla hacia abajo desde el tirador",
    hacer: async (m) => m.arrastrar(((await m.arriba()) ?? 0) + TIRADOR, 90),
    acaba: undefined,
  },
  {
    nombre: "lanzarla hacia abajo desde el contenido",
    hacer: async (m) => m.arrastrar(((await m.arriba()) ?? 0) + CONTENIDO, 70),
    acaba: undefined,
  },
  {
    nombre: "bajarla despacio hasta el borde",
    hacer: async (m) => m.arrastrar(((await m.arriba()) ?? 0) + TIRADOR, 140, true),
    acaba: undefined,
  },
  {
    nombre: "bajarla un poco y soltarla parada",
    hacer: async (m) => m.arrastrar(((await m.arriba()) ?? 0) + TIRADOR, 40, true),
    acaba: "resumen",
  },
  {
    nombre: "subirla desde el contenido del resumen",
    hacer: async (m) => m.arrastrar(((await m.arriba()) ?? 0) + CONTENIDO, -150),
    acaba: "media",
  },
  {
    nombre: "completa y al principio, tirar hacia abajo del contenido",
    hacer: async (m) => {
      await hastaCompleta(m);
      await m.arrastrar(((await m.arriba()) ?? 0) + CONTENIDO, 150);
    },
    acaba: "media",
  },
  {
    nombre: "completa, desplazar el contenido y volver atrás no mueve la hoja",
    hacer: async (m) => {
      await hastaCompleta(m);
      await m.arrastrar(700, -400, true);
      await pausa(ASENTARSE_MS);
      const antes = await m.desplazado();
      if (antes < 200) throw new Error("el contenido no se ha desplazado");
      await m.arrastrar(300, 100, true);
      await pausa(ASENTARSE_MS);
      const despues = await m.desplazado();
      if (despues >= antes) throw new Error("el contenido no ha vuelto atrás");
    },
    acaba: "completa",
  },
  {
    nombre: "completa y desplazada, «Ver menos» enseña el principio de la ficha",
    hacer: async (m) => {
      await hastaCompleta(m);
      await m.arrastrar(700, -400, true);
      await pausa(ASENTARSE_MS);
      await m.tocar(X_DEL_DEDO, ((await m.arriba()) ?? 0) + TIRADOR);
      await pausa(ASENTARSE_MS);
      const desplazado = await m.desplazado();
      if (desplazado !== 0) throw new Error(`el resumen quedó desplazado ${desplazado} px`);
    },
    acaba: "resumen",
  },
  {
    nombre: "a media altura y desplazada, los toques de fuera del contenido no caen en él",
    hacer: async (m) => {
      await m.tocar(X_DEL_DEDO, ((await m.arriba()) ?? 0) + TIRADOR);
      await pausa(ASENTARSE_MS);
      const perdidos = await m.toquesPerdidos();
      if (perdidos > 0) throw new Error(`${perdidos} toques caen en contenido que no se ve`);
      await m.tocarCerrar();
    },
    acaba: undefined,
  },
  // Chromium se comía el toque de después de un lanzamiento: la ✕ no hacía nada. Pasaba solo a
  // veces, así que se repite con esperas distintas, todas con la hoja ya quieta.
  ...[320, 450, 600].map((espera): Caso => ({
    nombre: `lanzarla hacia arriba y tocar la ✕ a los ${espera} ms`,
    hacer: async (m) => {
      await m.arrastrar(((await m.arriba()) ?? 0) + TIRADOR, -300);
      await pausa(espera);
      const altura = await m.altura();
      if (altura === "resumen") throw new Error("la hoja no ha subido");
      await m.tocarCerrar();
    },
    acaba: undefined,
  })),
];

/** Corre un caso en un contexto nuevo y devuelve qué ha fallado, o `undefined`. */
const correr = async (
  navegador: Browser,
  sitio: Sitio,
  capa: CapaSintetica,
  caso: Caso,
): Promise<string | undefined> => {
  const contexto = await navegador.newContext({
    ...devices["Pixel 7"],
    viewport: VENTANA,
    deviceScaleFactor: 1,
    locale: "es-ES",
  });
  try {
    await contestarEnLocal(contexto, sitio.origen, "principal");
    const pagina = await contexto.newPage();
    const errores: Array<string> = [];
    pagina.on("pageerror", (error) => errores.push(error.message));
    await pagina.goto(`${sitio.origen}/?emplazamiento=${encodeURIComponent(capa.central)}`);
    await pagina.getByRole("heading", { name: capa.titulo }).waitFor({ timeout: 20_000 });
    await esperarVistaInicial(pagina, 20_000);
    await pausa(ASENTARSE_MS);
    const movil = manejar(pagina, await contexto.newCDPSession(pagina));
    await caso.hacer(movil);
    await pausa(ASENTARSE_MS);
    const altura = await movil.altura();
    if (altura !== caso.acaba) {
      return `acaba en «${altura ?? "cerrada"}» y no en «${caso.acaba ?? "cerrada"}»`;
    }
    return errores.length > 0 ? `la página falló: ${errores.join("; ")}` : undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await contexto.close();
  }
};

const principal = async () => {
  const temporal = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "celda-hoja-"));
  const capa = await escribirCapaSintetica(temporal);
  const sitio = await servirSitio(NodePath.resolve(opciones.web), capa.carpeta);
  const navegador = await chromium.launch({
    executablePath: opciones.chromium,
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      SIN_RED,
    ],
  });
  let fallos = 0;
  try {
    const cola = [...CASOS];
    // Tres móviles a la vez: más, sin GPU, y los fotogramas llegan tarde.
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        for (let caso = cola.shift(); caso !== undefined; caso = cola.shift()) {
          const fallo = await correr(navegador, sitio, capa, caso);
          if (fallo !== undefined) fallos += 1;
          console.log(
            `${fallo === undefined ? " " : "✗"} ${caso.nombre}${fallo === undefined ? "" : `: ${fallo}`}`,
          );
        }
      }),
    );
  } finally {
    await navegador.close();
    await sitio.cerrar();
    await NodeFSP.rm(temporal, { recursive: true, force: true });
  }
  console.log(`\n${CASOS.length - fallos} de ${CASOS.length} casos bien.`);
  if (fallos > 0) process.exitCode = 1;
};

await principal();

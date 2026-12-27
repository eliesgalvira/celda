import {
  CapaIlegible,
  decodificarVigente,
  FICHERO_VIGENTE,
  VersionDistinta,
  type Vigente,
} from "@celda/dominio/capa";
import { claveDeFiltro, type FiltroDeCompanias, hayFiltro } from "@celda/dominio/filtro";
import {
  type ClaveSituada,
  leerParteDelIndice,
  type ParteLeida,
  situarEnLaParte,
  leerResumen,
  parteDeClave,
  resumenConNombresDeLugar,
  type ResumenLeido,
} from "@celda/dominio/provincias";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";

import type { VariableDeLaWeb } from "../variables.ts";
import { IndexadorDeProvincias, type IndiceFallido } from "./indexador.ts";
import type { PuntosDelMapa } from "./puntos.ts";
import {
  type AgrupacionConFiltro,
  agrupacionConFiltro,
  agrupacionSinFiltro,
  agrupadorDeProvincia,
  partesDelFiltro,
  type ProvinciaCargada,
} from "./nacional.ts";

/** El origen no tiene todavía ninguna capa publicada: no hay `vigente.json`. */
export class SinCapaPublicada extends Schema.TaggedError<SinCapaPublicada>()(
  "SinCapaPublicada",
  {},
) {}

/** El origen no ha dicho qué capa cargar: no responde o responde algo que no es `vigente.json`. */
export class OrigenNoResponde extends Schema.TaggedError<OrigenNoResponde>()("OrigenNoResponde", {
  motivo: Schema.String,
}) {}

/** El fichero de la capa no ha llegado. */
export class CapaNoDescargada extends Schema.TaggedError<CapaNoDescargada>()("CapaNoDescargada", {
  url: Schema.String,
  motivo: Schema.String,
}) {}

/** El origen ya no tiene un fichero de la versión del mapa. */
class FicheroRetirado extends Schema.TaggedError<FicheroRetirado>()("FicheroRetirado", {
  url: Schema.String,
}) {}

export type FalloCapa =
  | SinCapaPublicada
  | OrigenNoResponde
  | CapaNoDescargada
  | CapaIlegible
  | VersionDistinta
  | IndiceFallido;

/**
 * La capa de emplazamientos que dibuja el mapa, en el formato 8 (ADR 0016): el resumen nacional
 * de la versión vigente y, a demanda, los puntos de toda España (ADR 0028) y la capa de cada
 * provincia, indexada. Lo que llega se queda para toda la visita: el mapa y las fichas leen de lo
 * mismo.
 */
export class CapaEmplazamientos extends Context.Service<
  CapaEmplazamientos,
  {
    /** `vigente.json` y el resumen de esa versión. */
    readonly resumen: Effect.Effect<ResumenLeido, FalloCapa>;
    /**
     * La capa de una provincia del resumen, indexada. Si el origen ya no la tiene, porque la
     * pestaña lleva abierta desde antes de varias publicaciones, lee la de la versión vigente y la
     * marca con su versión.
     */
    readonly provincia: (codigo: string) => Effect.Effect<ProvinciaCargada, FalloCapa>;
    /**
     * La provincia en cuya capa va un emplazamiento, por su clave, sin descargar ninguna capa:
     * lee la parte del índice de claves que le toca. Si la clave es de un emplazamiento que se
     * juntó con otro, da la clave de ese otro (ADR 0027). `None` si ninguna provincia lo tiene.
     */
    readonly situarClave: (clave: string) => Effect.Effect<Option.Option<ClaveSituada>, FalloCapa>;
    /**
     * Cómo se agrupa una provincia con un filtro de compañías (ADR 0026). La primera vez el Worker
     * de capas indexa aparte lo que sale con el filtro; después se guarda: volver a un filtro no
     * pide nada. Sin filtro es el agrupador de la provincia. No descarga nada que no se haya
     * descargado ya: la capa es la que pide `provincia`.
     */
    readonly agrupacion: (
      codigo: string,
      filtro: FiltroDeCompanias,
    ) => Effect.Effect<AgrupacionConFiltro, FalloCapa>;
    /**
     * Los puntos de toda España de la versión del resumen, leídos en el Worker de capas, para la
     * vista de puntos (ADR 0028). Se piden una vez por visita, y solo con esa vista.
     */
    readonly puntos: Effect.Effect<PuntosDelMapa, FalloCapa>;
  }
>()("@celda/web/capa/servicio/CapaEmplazamientos") {}

/**
 * Deja pintar al navegador antes de seguir: con el planificador de Effect, `yieldNow` sigue en
 * otra tarea. Leer la respuesta del Worker, agrupar una provincia y dibujar sus marcadores iban en
 * una sola tarea, de 200 a 300 ms en un móvil, y el mapa se paraba al llegar la provincia.
 */
const dejarPintar = Effect.yieldNow;

/**
 * Cuántas agrupaciones con filtro se guardan por provincia, además de la de todas: las de los
 * últimos filtros. Cada una son los índices de lo que sale con su filtro.
 */
const AGRUPACIONES_GUARDADAS = 4;

/**
 * De dónde se leen las capas y las fichas publicadas: `/capas`, en el mismo origen que la web, sin
 * CORS ni peticiones previas (ADR 0018). En desarrollo, `VITE_CAPAS_ORIGEN` apunta al origen
 * estático local de `tools/capas`; el build de Vercel la quita. Siempre como URL absoluta y sin
 * barra final.
 */
export const origenDeCapas: Config.Config<string> = Config.String(
  "VITE_CAPAS_ORIGEN" satisfies VariableDeLaWeb,
).pipe(
  Config.withDefault("/capas"),
  Config.map((origen) => new URL(origen, globalThis.location.href).href.replace(/\/$/u, "")),
);

/**
 * Lee `vigente.json` del origen: qué versión hay que cargar. Es el único fichero que cambia, y el
 * origen lo sirve sin caché larga.
 */
export const leerVigente = (http: HttpClient.HttpClient, origen: string) =>
  Effect.gen(function* () {
    const respuesta = yield* http
      .get(`${origen}/${FICHERO_VIGENTE}`)
      .pipe(Effect.mapError((error) => new OrigenNoResponde({ motivo: error.message })));
    if (respuesta.status === 404) {
      return yield* new SinCapaPublicada();
    }
    const texto = yield* HttpClientResponse.filterStatusOk(respuesta).pipe(
      Effect.flatMap((ok) => ok.text),
      Effect.mapError((error) => new OrigenNoResponde({ motivo: error.message })),
    );
    return yield* Effect.fromResult(decodificarVigente(texto)).pipe(
      Effect.mapError((error) => new OrigenNoResponde({ motivo: error.message })),
    );
  });

/** Un fichero publicado, o `None` si el origen ya no lo tiene (404). */
export const descargarFichero = (http: HttpClient.HttpClient, origen: string, fichero: string) =>
  Effect.gen(function* () {
    const url = `${origen}/${fichero}`;
    const respuesta = yield* http
      .get(url)
      .pipe(Effect.mapError((error) => new CapaNoDescargada({ url, motivo: error.message })));
    if (respuesta.status === 404) return Option.none<string>();
    return Option.some(
      yield* HttpClientResponse.filterStatusOk(respuesta).pipe(
        Effect.flatMap((ok) => ok.text),
        Effect.mapError((error) => new CapaNoDescargada({ url, motivo: error.message })),
      ),
    );
  });

/**
 * Descarga el resumen de la versión vigente y comprueba que es esa. Cada provincia lleva su nombre
 * de lugar, el que se enseña (ADR 0025).
 */
export const descargarResumen = (http: HttpClient.HttpClient, origen: string, vigente: Vigente) =>
  Effect.gen(function* () {
    const url = `${origen}/${vigente.resumen}`;
    const contenido = yield* descargarFichero(http, origen, vigente.resumen);
    if (Option.isNone(contenido)) {
      return yield* new CapaNoDescargada({ url, motivo: "el origen no lo tiene" });
    }
    return resumenConNombresDeLugar(
      yield* Effect.fromResult(leerResumen(contenido.value, vigente.version)),
    );
  });

/** Lo que se guarda para la visita: una vez leído, no se vuelve a pedir. */
export const guardado = <A, E>(turno: Semaphore.Semaphore, cargar: Effect.Effect<A, E>) => {
  let leido = Option.none<A>();
  return turno.withPermits(1)(
    Effect.suspend(() =>
      Option.match(leido, {
        onSome: Effect.succeed,
        onNone: () =>
          Effect.tap(cargar, (valor) =>
            Effect.sync(() => {
              leido = Option.some(valor);
            }),
          ),
      }),
    ),
  );
};

/**
 * La capa del origen estático, sin pasar por ningún backend (ADR 0008): `vigente.json`, su resumen
 * y las provincias que se pidan, cada una indexada por el `IndexadorDeProvincias`. Una carga
 * fallida no se guarda: la siguiente lo vuelve a intentar.
 */
export const capaDelOrigen = Layer.effect(
  CapaEmplazamientos,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const indexador = yield* IndexadorDeProvincias;
    const origen = yield* Effect.orDie(origenDeCapas);

    const resumen = guardado(
      yield* Semaphore.make(1),
      Effect.flatMap(leerVigente(http, origen), (vigente) =>
        descargarResumen(http, origen, vigente),
      ),
    ).pipe(Effect.withSpan("CapaEmplazamientos.resumen"));

    /** El texto de un fichero, o `FicheroRetirado` si el origen no lo tiene. */
    const descargar = (fichero: string) =>
      Effect.flatMap(
        descargarFichero(http, origen, fichero),
        Option.match({
          onSome: Effect.succeed,
          onNone: () => Effect.fail(new FicheroRetirado({ url: `${origen}/${fichero}` })),
        }),
      );

    /**
     * Lee con el resumen del mapa y, si el origen ya ha retirado el fichero, con el de la versión
     * vigente: la pestaña puede llevar abierta desde antes de varias publicaciones.
     */
    const deLoPublicado = <A>(
      leer: (publicado: ResumenLeido) => Effect.Effect<A, FalloCapa | FicheroRetirado>,
    ) =>
      Effect.gen(function* () {
        const delMapa = yield* resumen;
        return yield* leer(delMapa).pipe(
          Effect.catchTag("FicheroRetirado", ({ url }) =>
            Effect.gen(function* () {
              const vigente = yield* leerVigente(http, origen);
              if (vigente.version === delMapa.version) {
                return yield* new CapaNoDescargada({ url, motivo: "el origen no lo tiene" });
              }
              return yield* leer(yield* descargarResumen(http, origen, vigente));
            }),
          ),
          Effect.catchTag("FicheroRetirado", ({ url }) =>
            Effect.fail(new CapaNoDescargada({ url, motivo: "tampoco lo tiene la vigente" })),
          ),
        );
      });

    /** El texto de la capa de una provincia, con el resumen que la lista. */
    const textoDe = (codigo: string) =>
      deLoPublicado((publicado) =>
        Effect.gen(function* () {
          const fichero = publicado.provincias.find((p) => p.codigo === codigo)?.fichero;
          if (fichero === undefined) {
            return yield* new CapaIlegible({ motivo: `la provincia ${codigo} no tiene capa` });
          }
          return { resumen: publicado, texto: yield* descargar(fichero) };
        }),
      );

    const cargas = new Map<string, Effect.Effect<ProvinciaCargada, FalloCapa>>();
    /** El resumen que listó cada provincia leída: con él se agrupa con cualquier filtro. */
    const suResumen = new Map<string, ResumenLeido>();
    const provincia = (codigo: string) => {
      let carga = cargas.get(codigo);
      if (carga === undefined) {
        carga = guardado(
          Semaphore.makeUnsafe(1),
          Effect.gen(function* () {
            // Su marca de agua y su cobertura son las del resumen que la listó.
            const { resumen: suyo, texto } = yield* textoDe(codigo);
            suResumen.set(codigo, suyo);
            const cubierta = suyo.provincias.find((p) => p.codigo === codigo)?.cubierta === true;
            const { capa, indices } = yield* indexador.indexar(codigo, texto, cubierta);
            yield* dejarPintar;
            const cargada: ProvinciaCargada = {
              codigo,
              version: suyo.version,
              fecha: suyo.fecha,
              capa,
              agrupador: agrupadorDeProvincia(capa, suyo, indices),
            };
            yield* dejarPintar;
            return cargada;
          }),
        );
        cargas.set(codigo, carga);
      }
      return carga.pipe(Effect.withSpan("CapaEmplazamientos.provincia"));
    };

    /** Cada parte del índice leída, por su fichero: una sola petición por parte y visita. */
    const partes = new Map<string, Effect.Effect<ParteLeida, FalloCapa | FicheroRetirado>>();
    const parte = (fichero: string) => {
      let carga = partes.get(fichero);
      if (carga === undefined) {
        carga = guardado(
          Semaphore.makeUnsafe(1),
          Effect.flatMap(descargar(fichero), (texto) =>
            Effect.fromResult(leerParteDelIndice(texto)),
          ),
        );
        partes.set(fichero, carga);
      }
      return carga;
    };

    const situarClave = Effect.fn("CapaEmplazamientos.situarClave")((clave: string) =>
      deLoPublicado(({ claves }) => {
        const fichero = claves[parteDeClave(clave, claves.length)];
        return fichero === undefined
          ? Effect.succeed(Option.none<ClaveSituada>())
          : Effect.map(parte(fichero), (leida) =>
              Option.fromNullishOr(situarEnLaParte(leida, clave)),
            );
      }),
    );

    /** Las agrupaciones con filtro de cada provincia, de la más vieja a la más reciente. */
    const agrupadas = new Map<string, Map<string, AgrupacionConFiltro>>();
    /** Una agrupación de cada provincia a la vez: la siguiente espera y ya no repite el Worker. */
    const turnos = new Map<string, Semaphore.Semaphore>();
    const guardada = (codigo: string, clave: string): AgrupacionConFiltro | undefined => {
      const suyas = agrupadas.get(codigo);
      const hecha = suyas?.get(clave);
      if (suyas !== undefined && hecha !== undefined) {
        // La usada pasa a ser la más reciente.
        suyas.delete(clave);
        suyas.set(clave, hecha);
      }
      return hecha;
    };
    const guardar = (codigo: string, hecha: AgrupacionConFiltro) => {
      const suyas = agrupadas.get(codigo) ?? new Map<string, AgrupacionConFiltro>();
      suyas.set(hecha.filtro, hecha);
      for (const clave of suyas.keys()) {
        if (suyas.size <= AGRUPACIONES_GUARDADAS) break;
        suyas.delete(clave);
      }
      agrupadas.set(codigo, suyas);
    };

    const agrupacion = Effect.fn("CapaEmplazamientos.agrupacion")(function* (
      codigo: string,
      filtro: FiltroDeCompanias,
    ) {
      const cargada = yield* provincia(codigo);
      const clave = claveDeFiltro(filtro);
      if (!hayFiltro(filtro)) return agrupacionSinFiltro(cargada);
      const yaHecha = guardada(codigo, clave);
      if (yaHecha !== undefined) return yaHecha;
      const suyo = suResumen.get(codigo) ?? (yield* resumen);
      const conFiltro = { companias: filtro, clave };
      let turno = turnos.get(codigo);
      if (turno === undefined) {
        turno = Semaphore.makeUnsafe(1);
        turnos.set(codigo, turno);
      }
      return yield* turno.withPermits(1)(
        Effect.suspend(() => {
          // Otro la ha hecho mientras se esperaba el turno.
          const hecha = guardada(codigo, clave);
          if (hecha !== undefined) return Effect.succeed(hecha);
          const partes = partesDelFiltro(cargada.capa, suyo, filtro);
          return indexador.indexarFiltro(codigo, partes.propios, partes.redUsada).pipe(
            Effect.map((indices) => agrupacionConFiltro(cargada.capa, suyo, conFiltro, indices)),
            // Si el Worker falla, se agrupa aquí: tarda más, pero el mapa no se queda sin ella.
            Effect.catch(() =>
              Effect.sync(() => agrupacionConFiltro(cargada.capa, suyo, conFiltro)),
            ),
            Effect.tap((hecha) => Effect.sync(() => guardar(codigo, hecha))),
            // Lo que ya se ha mandado al Worker se termina y se guarda aunque nadie lo espere: así
            // un cambio de lo que se ve no lo vuelve a mandar.
            Effect.uninterruptible,
          );
        }),
      );
    });

    const puntos = guardado(
      yield* Semaphore.make(1),
      Effect.gen(function* () {
        const texto = yield* deLoPublicado(({ puntos: fichero }) => descargar(fichero));
        const leidos = yield* indexador.leerPuntos(texto);
        yield* dejarPintar;
        return leidos;
      }),
    ).pipe(Effect.withSpan("CapaEmplazamientos.puntos"));

    return CapaEmplazamientos.of({ resumen, provincia, situarClave, agrupacion, puntos });
  }),
);

import { decodificarVigente, FICHERO_VIGENTE } from "@celda/dominio/capa";
import {
  decodificarManifiesto,
  LARGO_HUELLA,
  leerResumen,
  selloDeManifiesto,
  selloDeVersion,
} from "@celda/dominio/provincias";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientRequest from "effect/unstable/http/HttpClientRequest";

import { AlmacenDeFicheros } from "./almacen.ts";
import { sha256 } from "./almacenes/firma.ts";
import { PREFIJOS_PRIVADOS } from "./almacenes/r2.ts";
import { montarBaremos } from "./baremo.ts";

/**
 * Las capas, solo desde Vercel (ADR 0018). La web lee las capas y las fichas de `/capas`, en su
 * mismo origen. El build de Vercel las monta en `dist/capas` desde el cubo privado de R2
 * (`montarCapas`). El flujo de despliegue de GitHub lee lo que sirve producción (`leerDeVercel`)
 * para saber si hace falta otro build (`despliegue.ts`).
 */

// ── Las capas, en el build ───────────────────────────────────────────────────────────────────────

/** Las capas no se han podido montar enteras: el build no escribe `vigente.json`. */
export class CapasIncompletas extends Schema.TaggedError<CapasIncompletas>()("CapasIncompletas", {
  motivo: Schema.String,
}) {}

/**
 * Versiones anteriores a la vigente que monta el build. Una pestaña abierta con el `vigente.json`
 * de cualquiera de ellas sigue leyendo sus provincias y sus lotes sin 404. Una que lleva abierta
 * más publicaciones lee la vigente y lo dice (ADR 0004). De una versión publicada en dos formatos,
 * también la vigente, se montan los dos.
 */
export const ANTERIORES_EN_VERCEL = 2;

/** Ficheros que se leen y se escriben a la vez. */
const A_LA_VEZ = 8;

/** Reintentos de una lectura del almacén que falla por algo pasajero. */
const REINTENTOS = 3;

const bytesDe = (texto: string): number => new TextEncoder().encode(texto).length;

/**
 * La huella del nombre de un fichero nombrado por su contenido: `provincias/08/<huella>.json`,
 * `fichas/08/<huella>.json`, `claves/<huella>.json`, `puntos/<huella>.json`,
 * `resumen@<fecha>.<huella>.json` o `ficheros@<fecha>.<huella>.json`.
 */
const huellaDelNombre = (fichero: string): string | undefined =>
  new RegExp(`[/.]([0-9a-f]{${LARGO_HUELLA}})\\.json$`, "u").exec(fichero)?.[1];

type Origen = AlmacenDeFicheros["Service"];

/** Si un fichero del cubo es de un prefijo que nunca se publica, como `copias/` o `archivo/`. */
export const esPrivado = (fichero: string): boolean =>
  PREFIJOS_PRIVADOS.some((prefijo) => fichero.replace(/^\/+/u, "").startsWith(prefijo));

/**
 * Lee un fichero que tiene que estar, y comprueba su huella si la lleva en el nombre. Un fallo del
 * almacén se reintenta antes de dar el build por fallido.
 */
const leerEntero = (origen: Origen, fichero: string) =>
  Effect.gen(function* () {
    const contenido = yield* origen
      .leer(fichero)
      .pipe(Effect.retry({ schedule: Schedule.exponential("1 second"), times: REINTENTOS }));
    if (Option.isNone(contenido)) {
      return yield* new CapasIncompletas({ motivo: `falta ${fichero}` });
    }
    const esperada = huellaDelNombre(fichero);
    if (esperada !== undefined) {
      const huella = yield* Effect.orDie(sha256(contenido.value));
      if (!huella.startsWith(esperada)) {
        return yield* new CapasIncompletas({ motivo: `${fichero} no coincide con su huella` });
      }
    }
    return contenido.value;
  });

/** Lee un manifiesto y comprueba que es de la versión de su nombre. */
const leerManifiesto = (origen: Origen, fichero: string) =>
  Effect.gen(function* () {
    const sello = selloDeManifiesto(fichero) ?? "";
    const contenido = yield* leerEntero(origen, fichero);
    const listados = decodificarManifiesto(contenido);
    if (Result.isFailure(listados) || selloDeVersion(listados.success.version) !== sello) {
      return yield* new CapasIncompletas({ motivo: `${fichero} no es de ${sello}` });
    }
    const manifiesto: ManifiestoMontado = {
      sello,
      fichero,
      contenido,
      ficheros: listados.success.ficheros,
    };
    return manifiesto;
  });

/**
 * El manifiesto de una publicación anterior, o `undefined` si es de otro formato: la web de este build
 * no lee sus ficheros, así que no se monta. Pasa las noches de después de subir el formato.
 */
const manifiestoAnterior = (origen: Origen, fichero: string) =>
  Effect.gen(function* () {
    const contenido = yield* leerEntero(origen, fichero);
    if (Result.isFailure(decodificarManifiesto(contenido))) {
      yield* Effect.logInfo(`${fichero} es de otro formato: no se monta`);
      return undefined;
    }
    return yield* leerManifiesto(origen, fichero);
  });

/** El manifiesto de una versión que monta el build, tal como está en el origen. */
export interface ManifiestoMontado {
  readonly sello: string;
  /** `ficheros@<sello>.<huella>.json`. */
  readonly fichero: string;
  readonly contenido: string;
  /** Las capas y los lotes que lista. */
  readonly ficheros: ReadonlyArray<string>;
}

/**
 * Lo que montaría el build con el origen de ahora, antes de copiar nada: `vigente.json` y el resumen
 * de la vigente, y los manifiestos de la vigente y de las anteriores que se montan. Los ficheros
 * que listan los manifiestos se nombran por su contenido, así que con esto se sabe todo lo que
 * llevarían las capas del despliegue.
 */
export interface PlanDeCapas {
  readonly version: string;
  /** `vigente.json` tal como está en el origen. */
  readonly vigente: string;
  readonly resumen: { readonly fichero: string; readonly contenido: string };
  /** El de la vigente y después los de las anteriores, de la más reciente a la más vieja. */
  readonly manifiestos: readonly [ManifiestoMontado, ...ReadonlyArray<ManifiestoMontado>];
  /** Cada fichero que listan los manifiestos, una vez aunque lo compartan varias versiones. */
  readonly ficheros: ReadonlyArray<string>;
}

/**
 * Los pasos 1 a 3 de `montarCapas`, que no copian nada:
 *
 * 1. Lee `vigente.json` una vez. Todo lo demás es de esa versión, aunque mientras tanto se publique
 *    otra.
 * 2. Lee el resumen de la vigente, comprueba que es de esa versión, lista el origen y busca, entre
 *    los manifiestos de la versión, el que lista la capa de cada provincia, el índice de claves y los
 *    puntos de toda España de ese resumen. Tiene más de uno si se ha publicado en dos formatos.
 * 3. Lee los demás manifiestos de la vigente y los de las `ANTERIORES_EN_VERCEL` versiones
 *    anteriores, las más recientes. Una posterior a la vigente es otra publicación a medias y no se
 *    toca. Una del formato 4 no se monta: la web ya no la lee.
 *
 * La usa también el flujo de despliegue para saber si producción sirve lo que montaría un build
 * nuevo (`senalDeLosDatos` en `despliegue.ts`).
 */
export const planearCapas = Effect.fn("Vercel.planearCapas")(function* (origen: Origen) {
  const contenidoVigente = yield* origen
    .leer(FICHERO_VIGENTE)
    .pipe(Effect.retry({ schedule: Schedule.exponential("1 second"), times: REINTENTOS }));
  if (Option.isNone(contenidoVigente)) {
    return yield* new CapasIncompletas({ motivo: "no hay vigente.json" });
  }
  const vigente = decodificarVigente(contenidoVigente.value);
  if (Result.isFailure(vigente)) {
    return yield* new CapasIncompletas({
      motivo: `vigente.json no se entiende: ${vigente.failure.message}`,
    });
  }
  const { version, resumen: ficheroResumen } = vigente.success;

  const resumen = yield* leerEntero(origen, ficheroResumen);
  const leido = leerResumen(resumen, version);
  if (Result.isFailure(leido)) {
    return yield* new CapasIncompletas({
      motivo: `${ficheroResumen} no se entiende: ${leido.failure.message}`,
    });
  }
  const sello = selloDeVersion(version);
  const enElOrigen = (yield* origen.listar).toSorted().toReversed();
  const pide = [
    ...leido.success.provincias.flatMap((p) => (p.fichero === undefined ? [] : [p.fichero])),
    ...leido.success.claves,
    leido.success.puntos,
  ];
  const suyo = (yield* Effect.forEach(
    enElOrigen.filter((fichero) => selloDeManifiesto(fichero) === sello),
    (fichero) => leerManifiesto(origen, fichero),
    { concurrency: A_LA_VEZ },
  )).find((manifiesto) => {
    const listados = new Set(manifiesto.ficheros);
    return pide.every((fichero) => listados.has(fichero));
  });
  if (suyo === undefined) {
    return yield* new CapasIncompletas({
      motivo: `ningún manifiesto de ${version} lista todo lo de ${ficheroResumen}`,
    });
  }

  const sellos = new Set(enElOrigen.flatMap((fichero) => selloDeManifiesto(fichero) ?? []));
  const montadas = new Set([
    sello,
    ...[...sellos].filter((otro) => otro < sello).slice(0, ANTERIORES_EN_VERCEL),
  ]);
  const anteriores = (yield* Effect.forEach(
    enElOrigen.filter(
      (fichero) => montadas.has(selloDeManifiesto(fichero) ?? "") && fichero !== suyo.fichero,
    ),
    (fichero) =>
      Effect.map(manifiestoAnterior(origen, fichero), (m) => (m === undefined ? [] : [m])),
    { concurrency: A_LA_VEZ },
  )).flat();
  const manifiestos = [suyo, ...anteriores] as const;
  const ficheros = [...new Set(manifiestos.flatMap((m) => m.ficheros))];
  // Lo privado del cubo, las copias de la base y el archivo de páginas, nunca llega a la web,
  // aunque un manifiesto lo liste por un error (ADR 0027).
  const privados = ficheros.filter((fichero) => esPrivado(fichero));
  if (privados.length > 0) {
    return yield* new CapasIncompletas({
      motivo: `un manifiesto lista ficheros privados: ${privados.join(", ")}`,
    });
  }

  const plan: PlanDeCapas = {
    version,
    vigente: contenidoVigente.value,
    resumen: { fichero: ficheroResumen, contenido: resumen },
    manifiestos,
    ficheros,
  };
  return plan;
});

/** Lo que ha montado `montarCapas`. */
export interface CapasMontadas {
  readonly version: string;
  /** Las versiones anteriores montadas, de la más reciente a la más vieja. */
  readonly anteriores: ReadonlyArray<string>;
  /** Ficheros escritos, contando los manifiestos, el resumen, los baremos y `vigente.json`. */
  readonly ficheros: number;
  /** Baremos de exposición calculados, uno por provincia con medidas (ADR 0030). */
  readonly baremos: number;
  /** Suma de sus tamaños sin comprimir. */
  readonly bytes: number;
}

/**
 * Copia de `origen`, el cubo de R2, al almacén del contexto, la carpeta `dist/capas` del build, la
 * versión vigente y las `ANTERIORES_EN_VERCEL` anteriores. Los pasos 1 a 3 son los de
 * `planearCapas`, y después:
 *
 * 4. Lee y guarda cada fichero de esos manifiestos, una vez aunque lo compartan varias versiones.
 *    Si falta alguno o su contenido no coincide con la huella de su nombre, falla sin escribir
 *    `vigente.json`.
 * 5. Calcula con los lotes de la vigente el baremo de exposición de cada provincia y lo guarda
 *    (`montarBaremos`, ADR 0030). Es lo único que no sale tal cual de R2.
 * 6. Guarda los manifiestos y el resumen y, al final, `vigente.json`.
 *
 * Así lo montado nunca anuncia algo que no tiene.
 */
export const montarCapas = Effect.fn("Vercel.montarCapas")(function* (origen: Origen) {
  const destino = yield* AlmacenDeFicheros;
  const plan = yield* planearCapas(origen);

  const bytes = yield* Effect.forEach(
    plan.ficheros,
    (fichero) =>
      Effect.gen(function* () {
        const contenido = yield* leerEntero(origen, fichero);
        yield* destino.guardar(fichero, contenido);
        return bytesDe(contenido);
      }),
    { concurrency: A_LA_VEZ },
  );
  const baremos = yield* montarBaremos(plan.version, plan.manifiestos[0].ficheros);
  for (const manifiesto of plan.manifiestos) {
    yield* destino.guardar(manifiesto.fichero, manifiesto.contenido);
  }
  yield* destino.guardar(plan.resumen.fichero, plan.resumen.contenido);
  yield* destino.cambiarVigente(plan.vigente);

  const montadas: CapasMontadas = {
    version: plan.version,
    anteriores: plan.manifiestos.slice(1).map((m) => `sitios@${m.sello}`),
    ficheros: plan.ficheros.length + baremos.ficheros.length + plan.manifiestos.length + 2,
    baremos: baremos.ficheros.length,
    bytes: [
      ...plan.manifiestos.map((m) => m.contenido),
      plan.resumen.contenido,
      plan.vigente,
    ].reduce(
      (suma, texto) => suma + bytesDe(texto),
      bytes.reduce((suma, n) => suma + n, baremos.bytes),
    ),
  };
  return montadas;
});

// ── Lo que sirve Vercel ──────────────────────────────────────────────────────────────────────────

/** Vercel no ha contestado. */
export class VercelNoDisponible extends Schema.TaggedError<VercelNoDisponible>()(
  "VercelNoDisponible",
  { motivo: Schema.String },
) {}

/** Lo que se espera a Vercel antes de darlo por caído. */
const ESPERA = Duration.seconds(30);

/**
 * Lee un fichero que sirve Vercel por su URL pública, sin caché, porque tiene que ser lo que sirve
 * ahora. Un 404 es que no lo tiene. Otro estado, un fallo de la red o 30 s sin respuesta son que
 * Vercel no contesta.
 */
export const leerDeVercel = (http: HttpClient.HttpClient, url: string) =>
  Effect.gen(function* () {
    const respuesta = yield* http.execute(
      HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("cache-control", "no-cache")),
    );
    if (respuesta.status === 404) return Option.none<string>();
    if (respuesta.status !== 200) {
      return yield* new VercelNoDisponible({ motivo: `GET ${url}: ${respuesta.status}` });
    }
    return Option.some(yield* respuesta.text);
  }).pipe(
    Effect.timeout(ESPERA),
    Effect.catchTags({
      HttpClientError: (error) => Effect.fail(new VercelNoDisponible({ motivo: error.message })),
      TimeoutError: () => Effect.fail(new VercelNoDisponible({ motivo: "Vercel no contesta" })),
    }),
  );

import {
  indexarMunicipios,
  LimitesDeMunicipios,
  municipioDelPunto,
} from "@celda/dominio/municipio";
import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { unidadesDelGml } from "./gml.ts";
import {
  clasificar,
  cruzarConElPadron,
  ficheroDeContorno,
  ficheroDeMunicipios,
  limitesDelIgn,
  padronDelIne,
} from "./municipios.ts";
import {
  CSV_DE_PRUEBA,
  FUENTE_DE_PRUEBA,
  GML_MUNICIPIOS_DE_PRUEBA,
  GML_PROVINCIAS_DE_PRUEBA,
  gmlDe,
  rectangulo,
} from "./pruebas.ts";

const unidades = (gml: string) => Result.getOrThrow(unidadesDelGml(gml));

const LIMITES = Result.getOrThrow(
  limitesDelIgn(
    unidades(GML_MUNICIPIOS_DE_PRUEBA),
    unidades(GML_PROVINCIAS_DE_PRUEBA),
    FUENTE_DE_PRUEBA,
  ),
);

const PADRON_FUENTE = {
  atribucion: "INE",
  licencia: "CC BY 4.0",
  enlace: "https://www.ine.es/jaxiT3/Tabla.htm?t=29005",
  publicada: "2025-12-11",
};

const decodificar = Schema.decodeSync(Schema.fromJsonString(LimitesDeMunicipios));

describe("clasificación de las unidades del IGN", () => {
  it("un municipio lleva su código INE, y los demás, el código nacional", () => {
    assert.deepStrictEqual(clasificar("34090808019"), {
      tipo: "municipio",
      codigo: "08019",
      provincia: "08",
    });
    assert.deepStrictEqual(clasificar("34153153078"), {
      tipo: "compartido",
      codigo: "34153153078",
      provincia: "31",
    });
    assert.deepStrictEqual(clasificar("34205454001"), {
      tipo: "sin-provincia",
      codigo: "34205454001",
      provincia: null,
    });
  });
});

describe("límites de municipios y provincias", () => {
  it("ordena los recintos por código y deja fuera la provincia de los territorios no asociados", () => {
    assert.deepStrictEqual(
      LIMITES.territorios.map((t) => [t.codigo, t.tipo, t.provincia]),
      [
        ["08001", "municipio", "08"],
        ["08002", "municipio", "08"],
        ["34070953005", "compartido", "09"],
        ["34205454001", "sin-provincia", null],
      ],
    );
    assert.deepStrictEqual(
      LIMITES.provincias.map((p) => [p.codigo, p.nombre]),
      [
        ["08", "Barcelona"],
        ["09", "Burgos"],
      ],
    );
  });

  it("calcula el área con el límite completo y deja la etiqueta dentro", () => {
    const [a] = LIMITES.territorios;
    // Un trapecio de 0,025° por 0,02° a 41° de latitud: unos 4,67 km².
    assert.closeTo(a?.areaKm2 ?? 0, 4.67, 0.05);
    const indice = indexarMunicipios(LIMITES);
    for (const territorio of LIMITES.territorios) {
      const { municipio, provincia } = municipioDelPunto(territorio.etiqueta, indice);
      assert.strictEqual(
        municipio?.codigo ?? provincia?.codigo ?? null,
        territorio.tipo === "municipio" ? territorio.codigo : territorio.provincia,
      );
    }
  });

  it("los vecinos comparten los arcos de su límite", () => {
    const usos = new Map<number, number>();
    for (const territorio of LIMITES.territorios) {
      for (const referencia of territorio.poligonos.flat(2)) {
        const arco = referencia >= 0 ? referencia : ~referencia;
        usos.set(arco, (usos.get(arco) ?? 0) + 1);
      }
    }
    // El límite de A con B y el de B con el territorio compartido.
    assert.strictEqual([...usos.values()].filter((n) => n === 2).length, 2);
  });

  it("escribe un recinto o un arco por línea y el fichero se vuelve a leer igual", () => {
    for (const fichero of [ficheroDeMunicipios(LIMITES), ficheroDeContorno(LIMITES)]) {
      assert.deepStrictEqual(decodificar(fichero), LIMITES);
      const lineas = fichero.trim().split("\n");
      assert.strictEqual(
        lineas.length,
        LIMITES.provincias.length + LIMITES.territorios.length + LIMITES.arcos.length + 4,
      );
    }
  });

  it("el fichero de toda España lleva cada arco como texto, y el de un contorno, como lista", () => {
    const [arco = []] = LIMITES.arcos;
    const ultima = (fichero: string) =>
      fichero
        .trim()
        .split("\n")
        .at(-LIMITES.arcos.length - 1);
    assert.strictEqual(ultima(ficheroDeMunicipios(LIMITES)), `"${arco.join(" ")}",`);
    assert.strictEqual(ultima(ficheroDeContorno(LIMITES)), `${JSON.stringify(arco)},`);
  });

  it("guarda los vértices del IGN tal cual, en millonésimas, y a 2 m de tolerancia", () => {
    assert.strictEqual(LIMITES.toleranciaMetros, 2);
    assert.strictEqual(LIMITES.unidadesPorGrado, 1_000_000);
    const delIgn = new Set(
      unidades(GML_MUNICIPIOS_DE_PRUEBA).flatMap((unidad) =>
        unidad.poligonos.flatMap((anillos) =>
          anillos.flatMap((anillo) =>
            Array.from(
              { length: anillo.length / 2 },
              (_, k) => `${anillo[2 * k]} ${anillo[2 * k + 1]}`,
            ),
          ),
        ),
      ),
    );
    for (const arco of LIMITES.arcos) {
      let [x, y] = [0, 0];
      for (let k = 0; k + 1 < arco.length; k += 2) {
        x += arco[k] ?? 0;
        y += arco[k + 1] ?? 0;
        assert.isTrue(delIgn.has(`${x} ${y}`), `${x} ${y}`);
      }
    }
  });

  it("un entrante de 17 m en un límite se queda como es: a 50 m se abría hasta los extremos", () => {
    // El límite entre dos municipios va recto de sur a norte, salvo un entrante de 0,0002° (unos
    // 17 m) hacia el oeste, de 220 m de boca.
    const limites = Result.getOrThrow(
      limitesDelIgn(
        unidades(
          gmlDe([
            {
              codigoNacional: "34090808001",
              nombre: "Oeste",
              poligonos: [
                [
                  [
                    [2, 41],
                    [2.02, 41],
                    [2.02, 41.009],
                    [2.0198, 41.01],
                    [2.02, 41.011],
                    [2.02, 41.02],
                    [2, 41.02],
                    [2, 41],
                  ],
                ],
              ],
            },
            {
              codigoNacional: "34090808002",
              nombre: "Este",
              poligonos: [
                [
                  [
                    [2.02, 41],
                    [2.04, 41],
                    [2.04, 41.02],
                    [2.02, 41.02],
                    [2.02, 41.011],
                    [2.0198, 41.01],
                    [2.02, 41.009],
                    [2.02, 41],
                  ],
                ],
              ],
            },
          ]),
        ),
        unidades(GML_PROVINCIAS_DE_PRUEBA),
        FUENTE_DE_PRUEBA,
      ),
    );
    const indice = indexarMunicipios(limites);
    const municipioDe = (longitud: number, latitud: number) =>
      municipioDelPunto({ longitud, latitud }, indice).municipio?.codigo;
    // Dentro del entrante, del municipio del este.
    assert.strictEqual(municipioDe(2.0199, 41.01), "08002");
    // A 4 m al oeste del límite recto y 220 m al sur del entrante, del municipio del oeste. A
    // 50 m el límite se quedaba en sus extremos y la punta del entrante, y este punto caía al este.
    assert.strictEqual(municipioDe(2.019_95, 41.007), "08001");
    assert.strictEqual(municipioDe(2.020_05, 41.007), "08002");
  });

  it("falla si dos recintos se pisan en la fuente, y dice dónde", () => {
    const pisados = limitesDelIgn(
      unidades(
        gmlDe([
          {
            codigoNacional: "34090808001",
            nombre: "Uno",
            poligonos: [[rectangulo(2, 41, 2.02, 41.02)]],
          },
          {
            codigoNacional: "34090808002",
            nombre: "Otro",
            poligonos: [[rectangulo(2.01, 41.01, 2.03, 41.03)]],
          },
        ]),
      ),
      unidades(GML_PROVINCIAS_DE_PRUEBA),
      FUENTE_DE_PRUEBA,
    );
    assert.isTrue(Result.isFailure(pisados));
    if (Result.isFailure(pisados)) {
      assert.match(pisados.failure.motivo, /^2 cruces entre límites \(2\.0/u);
    }
  });

  it("falla si un municipio es de una provincia que no está, o si un código se repite", () => {
    const sinBurgos = limitesDelIgn(
      unidades(GML_MUNICIPIOS_DE_PRUEBA),
      unidades(GML_PROVINCIAS_DE_PRUEBA).filter((u) => u.nombre !== "Burgos"),
      FUENTE_DE_PRUEBA,
    );
    assert.isTrue(Result.isFailure(sinBurgos));
    if (Result.isFailure(sinBurgos)) assert.match(sinBurgos.failure.motivo, /provincia 09/u);

    const [primera] = unidades(GML_MUNICIPIOS_DE_PRUEBA);
    const repetida = limitesDelIgn(
      [...unidades(GML_MUNICIPIOS_DE_PRUEBA), ...(primera === undefined ? [] : [primera])],
      unidades(GML_PROVINCIAS_DE_PRUEBA),
      FUENTE_DE_PRUEBA,
    );
    assert.isTrue(Result.isFailure(repetida));
    if (Result.isFailure(repetida)) assert.match(repetida.failure.motivo, /08002 se repite/u);
  });
});

describe("padrón del INE", () => {
  it("toma el año más reciente, lee los miles con punto y descarta los municipios sin valor", () => {
    const padron = Result.getOrThrow(padronDelIne(CSV_DE_PRUEBA, PADRON_FUENTE));
    assert.strictEqual(padron.fuente.referencia, "2025-01-01");
    assert.deepStrictEqual(padron.municipios, [
      { codigo: "08001", habitantes: 1234 },
      { codigo: "08002", habitantes: 56 },
    ]);
  });

  it("falla si faltan columnas o si un valor no es un número", () => {
    const sinTotal = padronDelIne("Municipios;Sexo;Periodo\n08001 A;Total;2025\n", PADRON_FUENTE);
    assert.isTrue(Result.isFailure(sinTotal));
    const letras = padronDelIne(`${CSV_DE_PRUEBA}08001 A;Total;2026;mil\r\n`, PADRON_FUENTE);
    assert.isTrue(Result.isFailure(letras));
    if (Result.isFailure(letras)) assert.match(letras.failure.motivo, /«mil»/u);
  });

  it("se cruza con los límites por código, y falla si falta uno en cualquier lado", () => {
    const padron = Result.getOrThrow(padronDelIne(CSV_DE_PRUEBA, PADRON_FUENTE));
    assert.isTrue(Result.isSuccess(cruzarConElPadron(LIMITES, padron)));

    const cambiado = {
      ...padron,
      municipios: [
        { codigo: "08001", habitantes: 1234 },
        { codigo: "08003", habitantes: 7 },
      ],
    };
    const cruce = cruzarConElPadron(LIMITES, cambiado);
    assert.isTrue(Result.isFailure(cruce));
    if (Result.isFailure(cruce)) {
      assert.strictEqual(
        cruce.failure.motivo,
        "1 municipios sin padrón (08002) y 1 municipios del padrón sin límites (08003)",
      );
    }
  });
});

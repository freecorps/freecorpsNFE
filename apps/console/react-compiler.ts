import react from "@vitejs/plugin-react";
import type { PluginOptions } from "babel-plugin-react-compiler";

// O React Compiler memoriza componentes e hooks do console na compilação (#166): código novo
// não precisa de useMemo, useCallback nem memo à mão. Ele vale só para o código de
// apps/console/src. Os testes ficam de fora, para que um teste não mude de comportamento
// pela memorização, e o Worker (apps/console/worker.ts) não tem React. Um componente que
// quebra uma regra do React não falha o build: o compilador o deixa como está e segue com os
// outros (panicThreshold "none", o padrão). docs/desenvolvimento/frontend.md diz como listar
// o que ficou de fora.
const consoleSource = /[\\/]apps[\\/]console[\\/]src[\\/]/;
const testFile = /\.test\.tsx?$/;

export function compiledByReactCompiler(filename: string) {
  return consoleSource.test(filename) && !testFile.test(filename);
}

/** O plugin React do console, com o React Compiler; `logger` recebe os eventos do compilador. */
export function consoleReact(logger: PluginOptions["logger"] = null) {
  const compiler: PluginOptions = { target: "19", sources: compiledByReactCompiler, logger };
  return react({ babel: { plugins: [["babel-plugin-react-compiler", compiler]] } });
}

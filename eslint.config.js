import js from "@eslint/js";
import globals from "globals";

// Solo reglas de CORRECCIÓN (variables sin usar, código inalcanzable, globals
// inexistentes...), nada de estilo: el código está escrito en estilo Prettier y el
// preset `standard` que había antes marcaba 34 mil líneas de comillas y `;`, así que
// nadie lo corría y los errores reales quedaban tapados.
export default [
  {
    // `.claude/worktrees` son copias enteras del repo de otras sesiones.
    ignores: ["node_modules/**", "generated/**", "tmp/**", ".claude/**"],
  },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.node,
    },
    rules: {
      // `_` marca un parámetro que la firma exige pero no se usa: el `next` de los
      // middlewares, el `res` de un handler que delega.
      "no-unused-vars": [
        "error",
        {
          args: "after-used",
          argsIgnorePattern: "^_",
          caughtErrors: "none",
          // `({ score, ...resto }) => resto` es la forma de sacarle un campo a un objeto.
          ignoreRestSiblings: true,
        },
      ],
    },
  },
];

// Full config (TypeScript): requires `npm install`. See eslint.local.config.js for the JS-only fallback.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist", "web/app.js", ".local-data", "node_modules"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,mjs,js}"],
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.browser, ...globals.node } },
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "MemberExpression[property.name='innerHTML']", message: "Use DOM nodes / textContent, never innerHTML." },
        { selector: "MemberExpression[object.name='localStorage']", message: "No persistent browser storage." },
        { selector: "MemberExpression[object.name='sessionStorage']", message: "No persistent browser storage." },
        { selector: "MemberExpression[property.name='cookie']", message: "No cookies." },
      ],
    },
  },
);

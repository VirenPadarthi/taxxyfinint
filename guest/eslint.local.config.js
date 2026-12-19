// Dependency-free fallback used where typescript-eslint is unavailable: lints the emitted
// client bundle (web/app.js), the e2e suite and scripts with the same safety rules.
export default [
  {
    files: ["web/app.js", "test/e2e/*.mjs", "scripts/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { window: "readonly", document: "readonly", fetch: "readonly", URL: "readonly", Response: "readonly", Request: "readonly", Headers: "readonly", TextDecoder: "readonly", TextEncoder: "readonly", setTimeout: "readonly", clearTimeout: "readonly", performance: "readonly", PageTransitionEvent: "readonly", localStorage: "readonly", sessionStorage: "readonly", history: "readonly", location: "readonly", process: "readonly", console: "readonly", DOMException: "readonly", Blob: "readonly" },
    },
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
      "no-undef": "error",
      "no-empty": ["error", { allowEmptyCatch: true }],
      eqeqeq: "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-syntax": [
        "error",
        { selector: "MemberExpression[property.name='innerHTML']", message: "Use DOM nodes / textContent, never innerHTML." },
        { selector: "CallExpression[callee.object.name='localStorage']", message: "No persistent browser storage." },
        { selector: "CallExpression[callee.object.name='sessionStorage']", message: "No persistent browser storage." },
        { selector: "AssignmentExpression[left.property.name='cookie']", message: "No cookies." },
      ],
    },
  },
];

"use strict";
const browser = {
  document: "readonly",
  localStorage: "readonly",
  URL: "readonly",
  Blob: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  globalThis: "readonly",
  GRIE: "readonly",
};
module.exports = [
  {
    files: ["js/**/*.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "script", globals: { ...browser, module: "writable" } },
    rules: {
      "no-unused-vars": "error",
      "no-undef": "error",
      "prefer-const": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "no-shadow": "warn",
      complexity: ["warn", 12],
      "max-lines-per-function": ["warn", { max: 60, skipComments: true }],
    },
  },
  {
    files: ["tests/**/*.js", "tools/**/*.js", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        require: "readonly",
        module: "writable",
        __dirname: "readonly",
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        AbortSignal: "readonly",
        globalThis: "readonly",
        fetch: "readonly",
      },
    },
    rules: { "no-unused-vars": "error", "no-undef": "error", "prefer-const": "error" },
  },
];

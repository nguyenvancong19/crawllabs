import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Node packages (apps/*, packages/*). The web app has its own config in web/. */
export default tseslint.config(
  { ignores: ["web/**", "crawl-lab/**", "docs/**", "**/node_modules/**", "**/dist/**", "**/coverage/**"] },
  {
    files: ["**/*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.node },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "error",
    },
  },
);
